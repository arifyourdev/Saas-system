"""
Takes a run from the queue to its end: ask the model, use the tools that it asks for, and again. What to do next always
follows from the last message in the database. So a run survives a restart, and it can wait for a person for days
without anything running.
"""

import asyncio
import hashlib
import json
import logging
import random
import time
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

import psycopg
import psycopg_pool

from ..core import AccessLost, Core, CoreUnavailable, Grant, RunIsOver, ToolAnswer
from ..knowledge.chunking import without_title
from ..knowledge.index import Index
from ..platform import logs, telemetry
from ..platform.breaker import Breaker
from ..runs import Lease, LeaseLost, ModelStep, Run, Runs, Status, ToolStep
from . import answers, reports
from .costs import Usage, affordable_output, cost_of, estimate_tokens
from .features import FEATURES
from .items import Item, Source, calls_in, for_the_api, output_of, sources_in, texts_in
from .model import ConversationTooLong, Model, ModelUnavailable, Question, Reply
from .prompts import SYSTEM, first_message, repair, unwrap_facts
from .tools import DEFINITIONS, PROPOSALS, InvalidInput, check

LEASE_SECONDS = 60
_WATCH_SECONDS = 5
_DRAFT_SECONDS = 1.5
_WALL_SECONDS = 600
_MAX_ATTEMPTS = 3
_TOOLS_AT_ONCE = 5
# Beyond this, answers get slow, expensive and worse.
_MAX_CONTEXT_TOKENS = 150_000
_FIXED_TOKENS = estimate_tokens(len(SYSTEM) + len(json.dumps(DEFINITIONS)))

log = logging.getLogger(__name__)


class Stop(Exception):
    """The run ends here."""

    def __init__(
        self, status: Status, error: str | None = None, output: answers.Output | None = None
    ) -> None:
        super().__init__(error or status)
        self.status = status
        self.error = error
        self.output = output


class Waits(Exception):
    """The run goes on once a person has decided."""


@dataclass
class _Access:
    """What the core lets this run do. Asked for again every few minutes, in case it changed."""

    grant: Grant
    until: float

    @property
    def is_fresh(self) -> bool:
        return time.monotonic() < self.until


@dataclass(frozen=True)
class _Used:
    """A tool call that was carried out, or refused."""

    step: ToolStep
    result: Item
    proposal_id: str | None = None


@dataclass
class _Draft:
    parts: list[str] = field(default_factory=list)


class Agent:
    def __init__(self, *, runs: Runs, core: Core, model: Model, index: Index, breaker: Breaker) -> None:
        self._runs = runs
        self._core = core
        self._model = model
        self._index = index
        self._breaker = breaker

    async def work(self, lease: Lease) -> None:
        """Never fails. Whatever goes wrong ends the run, or puts it back to be tried again."""
        logs.context.set({"org_id": str(lease.org_id), "run_id": str(lease.run_id)})
        with telemetry.tracer.start_as_current_span("ai.run"):
            try:
                run = await self._runs.load(lease)
                await self._work(run)
            except LeaseLost:
                log.info("Another worker has this run, or it is over")
            except psycopg.Error, psycopg_pool.PoolTimeout:
                # The lease runs out, and then someone tries again.
                log.exception("The database failed")
            except asyncio.CancelledError:
                # This process stops. Another one goes on from the last message.
                await asyncio.shield(self._runs.put_back(lease, counts=False))
                raise

    async def _work(self, run: Run) -> None:
        try:
            if run.attempts > _MAX_ATTEMPTS:
                # It took a worker down with it, more than once.
                raise Stop("failed", "internal")
            await self._watched(run)
        except Stop as stop:
            await self._finish(run, stop)
        except Waits:
            await self._report(run.lease, "awaiting_approval", run.cost_micros)
        except RunIsOver:
            await self._finish(run, Stop("cancelled"))
        except AccessLost:
            await self._finish(run, Stop("failed", "access_lost"))
        except ConversationTooLong:
            await self._finish(run, Stop("failed", "conversation_full"))
        except TimeoutError:
            await self._finish(run, Stop("failed", "timed_out"))
        except (ModelUnavailable, CoreUnavailable) as error:
            if run.attempts >= _MAX_ATTEMPTS:
                log.exception("Gave up")
                await self._finish(run, Stop("failed", "unavailable"))
                return
            asked = error.retry_after if isinstance(error, ModelUnavailable) else None
            seconds = min(asked or 5.0 * 3 ** (run.attempts - 1), 120) * random.uniform(1, 1.3)  # noqa: S311
            log.warning("Will try again", extra={"reason": str(error), "seconds": round(seconds)})
            await self._runs.put_back(run.lease, seconds=seconds)
        except LeaseLost, psycopg.Error, psycopg_pool.PoolTimeout:
            raise
        except Exception:
            log.exception("A run failed")
            await self._finish(run, Stop("failed", "internal"))

    async def _watched(self, run: Run) -> None:
        """Works on it until it stops, while keeping the lease and looking out for a request to cancel."""
        work = asyncio.create_task(self._advance(run))
        watch = asyncio.create_task(self._watch(run.lease))
        try:
            async with asyncio.timeout(_WALL_SECONDS):
                await asyncio.wait({work, watch}, return_when=asyncio.FIRST_COMPLETED)
            await (work if work.done() else watch)
        finally:
            work.cancel()
            watch.cancel()
            await asyncio.gather(work, watch, return_exceptions=True)

    async def _watch(self, lease: Lease) -> None:
        while not await self._runs.keep(lease, LEASE_SECONDS):  # noqa: ASYNC110 - it is another process that asks
            await asyncio.sleep(_WATCH_SECONDS)
        raise Stop("cancelled")

    async def _advance(self, run: Run) -> None:
        access = await self._ask_for_access(run)
        while True:
            own = run.own_messages
            if not own:
                await self._report(run.lease, "running", run.cost_micros, attempts=1)
                await self._begin(run, access)
            elif own[-1].role == "user":
                await self._ask(run)
            else:
                if not access.is_fresh:
                    access = await self._ask_for_access(run)
                if calls := calls_in(own[-1].content):
                    await self._use_tools(run, access, calls)
                elif run.feature in reports.FORMS:
                    await self._check_report(run, access)
                else:
                    raise Stop("succeeded", output=await self._write_answer(run, access, own[-1].content))

    async def _ask_for_access(self, run: Run) -> _Access:
        grant = await self._core.renew(run.lease.org_id, run.lease.run_id)
        return _Access(grant, time.monotonic() + grant.expires_in_seconds / 2)

    async def _begin(self, run: Run, access: _Access) -> None:
        """The first message: what the model needs to know in any case, so that it does not have to ask."""
        grant = access.grant
        context: dict[str, Any] = {
            "today": f"{grant.weekday}, {grant.today}",
            "timezone": grant.timezone,
            "person": grant.person,
            "organization": grant.organization,
        }
        if run.notes:
            context["notesOfTheOrganization"] = run.notes
        rules = FEATURES[run.feature]
        facts: dict[str, Any] | None = None
        if rules.facts:
            days = {"days": run.days} if run.days else {}
            facts = await self._must(grant, rules.facts, days)
        elif run.project_id and run.feature != "summary":
            # The core shows a run about one project no other.
            [project] = (await self._must(grant, "list_projects", {}))["projects"] or [None]
            if project is None:
                raise AccessLost
            detailed = not run.messages and run.feature != "search"
            context["project"] = (
                await self._must(grant, "get_project", {"project": project["key"]}) if detailed else project
            )
        first = first_message(run.feature, context, facts=facts, text=run.text)
        await self._runs.record(run, steps=[], message=("user", [first]))
        if facts is not None and (nothing := _nothing_to_say(run, facts)):
            raise Stop("succeeded", output={"text": nothing, "sources": []})

    async def _must(self, grant: Grant, tool: str, arguments: dict[str, Any]) -> dict[str, Any]:
        """For what the run cannot do without."""
        answer = await self._core.tool(grant.token, tool, arguments)
        if answer.outcome != "ok":
            raise AccessLost
        body: dict[str, Any] = answer.body
        return body

    async def _ask(self, run: Run) -> None:
        """One answer of the model, stored with what it cost."""
        rules = FEATURES[run.feature]
        if run.answers >= run.max_steps:
            raise Stop("failed", "limit_reached")
        is_report = run.feature in reports.FORMS
        # Only whole answers are stored. Anything else is worth one more attempt.
        for _ in range(2):
            size = sum(_size_of(run))
            if size > _MAX_CONTEXT_TOKENS:
                raise ConversationTooLong
            max_tokens = affordable_output(
                run.prices[self._model.name],
                left=run.max_cost_micros - run.cost_micros,
                input_tokens=size,
                wanted=rules.max_output_tokens,
            )
            if not max_tokens:
                raise Stop("failed", "limit_reached")
            draft = _Draft()
            reply = await self._ask_once(
                run,
                Question(
                    items=for_the_api(run.items),
                    person=hashlib.sha256(run.user_id.bytes).hexdigest(),
                    effort=rules.effort,
                    max_tokens=max_tokens,
                    schema=reports.schema_of(run.feature) if is_report else None,
                    # The last answer has to be words, or all the looking around was for nothing.
                    without_tools=is_report or run.answers == run.max_steps - 1,
                    on_text=(lambda _: None) if is_report else draft.parts.append,
                ),
                draft,
            )
            if reply.is_usable:
                return
            if reply.ending == "refused":
                raise Stop("failed", "refused")
            if reply.ending == "cut_off":
                raise Stop("failed", "limit_reached")
            log.warning("The answer cannot be used", extra={"ending": reply.ending})
        raise Stop("failed", "invalid_answer")

    async def _ask_once(self, run: Run, question: Question, draft: _Draft) -> Reply:
        began = time.monotonic()
        showing = asyncio.create_task(self._show(run.lease, draft))
        try:
            with telemetry.tracer.start_as_current_span("ai.model"):
                reply = await self._model.ask(question)
        except ModelUnavailable as error:
            self._breaker.failed()
            if error.written is not None:
                # What was written until then is paid as well. The count never came, so this estimates it.
                known, new = _size_of(run)
                usage = Usage(self._model.name, new, estimate_tokens(error.written), cache_read=known)
                await self._runs.record(run, steps=[_step(run, usage, "interrupted", began)])
            raise
        finally:
            showing.cancel()
            await asyncio.gather(showing, return_exceptions=True)
        self._breaker.succeeded()
        steps = [_step(run, reply.usage, reply.ending, began)] if reply.usage else []
        message = ("assistant", reply.items) if reply.is_usable else None
        await self._runs.record(run, steps=steps, message=message)  # type: ignore[arg-type]
        if message and reply.usage:
            run.context_tokens = reply.usage.context
        return reply

    async def _show(self, lease: Lease, draft: _Draft) -> None:
        """Lets the person read along."""
        shown = 0
        while True:
            await asyncio.sleep(_DRAFT_SECONDS)
            if len(draft.parts) > shown:
                shown = len(draft.parts)
                text = answers.without_marks("".join(draft.parts))
                await self._runs.show_draft(lease, text)

    async def _use_tools(self, run: Run, access: _Access, calls: list[Item]) -> None:
        few = asyncio.Semaphore(_TOOLS_AT_ONCE)

        async def use(call: Item) -> _Used:
            async with few:
                return await self._use(run, access.grant, call)

        # All of them are finished before a failure counts, so none is left running.
        used = await asyncio.gather(*(use(call) for call in calls), return_exceptions=True)
        for one in used:
            if isinstance(one, BaseException):
                raise one
        done = [one for one in used if isinstance(one, _Used)]
        steps = [one.step for one in done]
        proposals: dict[str, str | None] = {
            one.proposal_id: one.step.call_id for one in done if one.proposal_id
        }
        if not proposals:
            await self._runs.record(run, steps=steps, message=("user", [one.result for one in done]))
            return
        await self._runs.wait(
            run,
            steps=steps,
            results=[one.result for one in done if not one.proposal_id],
            proposals=proposals,
            output=await self._write_answer(run, access, run.own_messages[-1].content),
        )
        raise Waits

    async def _use(self, run: Run, grant: Grant, call: Item) -> _Used:
        name, call_id = call["name"], call["call_id"]
        began = time.monotonic()
        found: tuple[str, list[Source]] | None = None
        with telemetry.tracer.start_as_current_span(f"ai.tool {name}"):
            try:
                arguments = check(name, call["arguments"])
            except InvalidInput as error:
                answer = ToolAnswer("invalid", {"title": str(error), "errors": error.problems})
            else:
                if name == "search_knowledge":
                    # A number for every call of the conversation, so that no two passages have the same name.
                    turn = [one["call_id"] for one in calls_in(run.items)].index(call_id)
                    answer, found = await self._search(run, grant, arguments, turn)
                elif name in PROPOSALS:
                    # The same call never makes a second proposal, also if we ask again after a crash.
                    answer = await self._core.tool(grant.token, name, {"callId": call_id, **arguments})
                else:
                    answer = await self._core.tool(grant.token, name, arguments)
        telemetry.tool_calls.add(1, {"tool": name, "outcome": answer.outcome})
        if found:
            result = output_of(call_id, *found)
        else:
            result = output_of(
                call_id, _compact(answer.body if answer.outcome == "ok" else {"error": answer.body})
            )
        proposal_id = answer.body["proposalId"] if name in PROPOSALS and answer.outcome == "ok" else None
        return _Used(ToolStep(name, call_id, answer.outcome, _since(began)), result, proposal_id)

    async def _search(
        self, run: Run, grant: Grant, arguments: dict[str, Any], turn: int
    ) -> tuple[ToolAnswer, tuple[str, list[Source]] | None]:
        """
        The core says where to look. After the search it says once more what of it may be shown. Returns the passages
        as the model reads them, and what we need to know when it cites one.
        """
        scope = await self._core.tool(
            grant.token, "search_knowledge/scope", {"project": arguments["project"]}
        )
        if scope.outcome != "ok":
            return scope, None
        project_ids = [UUID(one) for one in scope.body["projectIds"]]
        passages = await self._index.search(run.lease.org_id, project_ids, arguments["query"])
        names = dict.fromkeys((passage.type, str(passage.id)) for passage in passages)
        visible = await self._visible(grant, [{"type": kind, "id": name} for kind, name in names])
        titles = {(source["type"], source["id"]): source["title"] for source in visible}
        written: list[str] = []
        sources: list[Source] = []
        for passage in passages:
            if (passage.type, str(passage.id)) not in titles:
                continue
            ref = f"turn{turn}file{len(sources)}"
            # Someone could write a mark into a text, to pass it off as another one.
            title = answers.without_marks(titles[passage.type, str(passage.id)])
            text = answers.without_marks(without_title(passage.text))
            written.append(f"Citation Marker: {answers.mark(ref)}\nTitle: {title}\n\n{text}".rstrip())
            quote = answers.quote_of(text or title)
            sources.append({"ref": ref, "type": passage.type, "id": str(passage.id), "quote": quote})
        return ToolAnswer("ok", {"found": 0}), ("\n\n".join(written), sources) if sources else None

    async def _visible(self, grant: Grant, sources: list[dict[str, str]]) -> list[dict[str, Any]]:
        if not sources:
            return []
        body = await self._must(grant, "search_knowledge/sources", {"sources": sources})
        found: list[dict[str, Any]] = body["sources"]
        return found

    async def _write_answer(self, run: Run, access: _Access, items: list[Item]) -> answers.Output | None:
        sources = sources_in(run.items)
        visible = await self._visible(access.grant, answers.cited_in(items, sources))
        return answers.write(items, sources, visible=visible, before=run.output)

    async def _check_report(self, run: Run, access: _Access) -> None:
        """Turns a report into text, or sends it back once with what is wrong."""
        first, *_ = own = run.own_messages
        facts = unwrap_facts(first.content[0])
        try:
            # A remark can come before the report.
            report = reports.read(
                run.feature, texts_in(own[-1].content)[-1], facts=facts, text=run.text or ""
            )
            output = {"text": reports.to_markdown(report, facts), "sources": []}
            if isinstance(report, reports.Priorities):
                await self._propose(run, access, report, facts, output)
        except reports.InvalidReport as error:
            log.info("A report was sent back", extra={"problems": error.problems})
            if run.answers >= run.max_steps:
                raise Stop("failed", "invalid_answer") from None
            await self._runs.record(run, steps=[], message=("user", [repair(error.problems)]))
            return
        raise Stop("succeeded", output=output)

    async def _propose(
        self,
        run: Run,
        access: _Access,
        report: reports.Priorities,
        facts: dict[str, Any],
        output: answers.Output,
    ) -> None:
        """New priorities become a suggestion like any other. Without a change there is nothing to decide."""
        now = {task["key"]: task for task in facts["openTasks"]}
        updates = [
            {"task": one.task, "priority": one.priority, "dueDate": one.due_date, "reason": one.reason}
            | {"startDate": None, "assigneeId": None, "estimate": None}
            for one in report.updates
            if (one.priority or now[one.task]["priority"]) != now[one.task]["priority"]
            or (one.due_date or now[one.task].get("dueDate")) != now[one.task].get("dueDate")
        ]
        if not updates:
            return
        began = time.monotonic()
        call_id = f"{run.lease.run_id}-{run.answers}"
        about = {"callId": call_id, "project": facts["project"]["key"], "summary": report.summary}
        answer = await self._core.tool(access.grant.token, "propose_updates", {**about, "updates": updates})
        telemetry.tool_calls.add(1, {"tool": "propose_updates", "outcome": answer.outcome})
        if answer.outcome == "denied":
            raise AccessLost
        if answer.outcome != "ok":
            problems = answer.body.get("errors") or [
                {"path": "updates", "message": answer.body.get("detail", "")}
            ]
            raise reports.InvalidReport(problems)
        step = ToolStep("propose_updates", call_id, answer.outcome, _since(began))
        proposals: dict[str, str | None] = {answer.body["proposalId"]: None}
        await self._runs.wait(run, steps=[step], results=[], proposals=proposals, output=output)
        raise Waits

    async def _finish(self, run: Run, stop: Stop) -> None:
        state = await self._runs.finish(run.lease, stop.status, error=stop.error, output=stop.output)
        labels = {"feature": run.feature, "status": stop.status, "reason": stop.error or ""}
        telemetry.runs.add(1, labels)
        if run.output is None:
            # Otherwise it waited for a person, which says nothing about us.
            telemetry.run_seconds.record(time.monotonic() - run.asked_at, {"feature": run.feature})
        log.info("A run ended", extra={**labels, "cost_micros": state.cost_micros, "answers": run.answers})
        await self._report(run.lease, stop.status, state.cost_micros, error=stop.error)

    async def _report(
        self, lease: Lease, status: Status, cost_micros: int, *, error: str | None = None, attempts: int = 3
    ) -> None:
        """Tells the core. If that fails, the core asks by itself some minutes later."""
        state = {"status": status, "costMicros": cost_micros, "errorCode": error}
        for attempt in range(1, attempts + 1):
            try:
                await self._core.report(lease.org_id, lease.run_id, state)
            except CoreUnavailable as problem:
                log.warning("Could not tell the core", extra={"reason": str(problem), "status": status})
                if attempt < attempts:
                    await asyncio.sleep(attempt)
            else:
                return


def _size_of(run: Run) -> tuple[int, int]:
    """In tokens: up to the last answer, as the API counted it, and since then, as an estimate."""
    new = 0
    for message in reversed(run.messages):
        if message.role == "assistant":
            break
        new += len(json.dumps(for_the_api(message.content), ensure_ascii=False))
    return run.context_tokens or _FIXED_TOKENS, estimate_tokens(new)


def _step(run: Run, usage: Usage, ending: str, began: float) -> ModelStep:
    cost = cost_of(usage, run.prices)
    telemetry.cost.add(cost, {"feature": run.feature, "model": usage.model})
    kinds = {"input": usage.input, "output": usage.output}
    kinds |= {"cache_read": usage.cache_read, "cache_write": usage.cache_write}
    for kind, count in kinds.items():
        telemetry.tokens.add(count, {"model": usage.model, "kind": kind})
    return ModelStep(usage, ending, cost, _since(began))


def _nothing_to_say(run: Run, facts: dict[str, Any]) -> str | None:
    """Without open tasks there is nothing to think about, and nothing to pay for."""
    if run.feature == "next_actions":
        empty = not facts["yourOpenTasks"] and not facts["importantTasksWithoutAssignee"]
        return "You have no open tasks." if empty else None
    if run.feature in {"prioritization", "delay_analysis"} and facts["counts"]["open"] == 0:
        return "This project has no open tasks."
    return None


def _compact(body: object) -> str:
    return json.dumps(body, ensure_ascii=False, separators=(",", ":"))


def _since(began: float) -> int:
    return round((time.monotonic() - began) * 1000)
