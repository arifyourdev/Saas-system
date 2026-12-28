"""
Runs and what was said in them. A run that is being worked on belongs to one worker for as long as its lease lasts, and
every change checks that. A worker that was slow or cut off can therefore not overwrite the work of its successor.

The transcript only grows. The state of a run follows from its last message, so a run can go on in another process.
"""

import time
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any, Literal, NamedTuple
from uuid import UUID

from psycopg.rows import DictRow
from psycopg.types.json import Jsonb

from .agent.costs import Price, Usage
from .agent.features import FEATURES, Feature
from .agent.items import Item, calls_in, message, output_of
from .agent.prompts import VERSION
from .platform.database import Connection, Database, every, one

type Status = Literal["queued", "running", "awaiting_approval", "succeeded", "failed", "cancelled"]
type Role = Literal["user", "assistant"]

FINISHED = {"succeeded", "failed", "cancelled"}


class Lease(NamedTuple):
    org_id: UUID
    run_id: UUID
    worker: str


class LeaseLost(Exception):
    """Another worker has this run now, or it is over."""


class NotFound(Exception):
    pass


class Conflict(Exception):
    """Not possible now. The text is for the person."""


class NotYet(Exception):
    """The worker has not stored yet what this is about. Worth another attempt in a moment."""


class State(NamedTuple):
    status: Status
    cost_micros: int
    error_code: str | None


class Message(NamedTuple):
    run_id: UUID
    role: Role
    content: list[Item]


@dataclass(frozen=True)
class NewRun:
    user_id: UUID
    conversation_id: UUID
    is_new: bool
    project_id: UUID | None
    feature: Feature
    text: str | None
    days: int | None
    max_cost_micros: int


@dataclass(frozen=True)
class ModelStep:
    usage: Usage
    stop_reason: str | None
    cost_micros: int
    milliseconds: int


@dataclass(frozen=True)
class ToolStep:
    name: str
    call_id: str
    outcome: str
    milliseconds: int


@dataclass
class Run:
    """What a worker needs to know, and keeps up to date while it works."""

    lease: Lease
    user_id: UUID
    feature: Feature
    project_id: UUID | None
    text: str | None
    days: int | None
    max_steps: int
    max_cost_micros: int
    cost_micros: int
    attempts: int
    # On the monotonic clock of this process.
    asked_at: float
    output: dict[str, Any] | None
    notes: list[str]
    prices: dict[str, Price]
    # The length of the conversation in tokens, up to the last answer of the model. 0 before the first.
    context_tokens: int
    messages: list[Message] = field(default_factory=list)

    @property
    def items(self) -> list[Item]:
        """The whole conversation, also from earlier runs."""
        return [item for message in self.messages for item in message.content]

    @property
    def own_messages(self) -> list[Message]:
        return [message for message in self.messages if message.run_id == self.lease.run_id]

    @property
    def answers(self) -> int:
        """How often the model answered in this run."""
        return sum(message.role == "assistant" for message in self.own_messages)


class Runs:
    def __init__(self, database: Database, model: str) -> None:
        self._database = database
        self._model = model

    # For the core

    async def create(self, org_id: UUID, run_id: UUID, new: NewRun) -> State:
        """Creating the same run again has no effect."""
        async with self._database.tenant(org_id) as connection:
            if there := await one(connection, "select * from ai.runs where id = %s", [run_id]):
                return _state(there)
            if new.is_new:
                await connection.execute(
                    """insert into ai.conversations (org_id, id, user_id, project_id, title)
                    values (%s, %s, %s, %s, %s) on conflict do nothing""",
                    [org_id, new.conversation_id, new.user_id, new.project_id, _title(new)],
                )
            # Also puts it at the top of the list, and lets two requests for one conversation take turns.
            conversation = await one(
                connection,
                """update ai.conversations set title = title
                where id = %s and user_id = %s and deleted_at is null returning id""",
                [new.conversation_id, new.user_id],
            )
            if not conversation:
                raise NotFound
            await _check_free(connection, new.conversation_id)
            created = await one(
                connection,
                """insert into ai.runs (org_id, id, conversation_id, user_id, feature, project_id, model,
                    prompt_version, max_steps, max_cost_micros, input)
                values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) on conflict do nothing returning *""",
                [
                    *(org_id, run_id, new.conversation_id, new.user_id, new.feature, new.project_id),
                    *(self._model, VERSION, FEATURES[new.feature].max_steps, new.max_cost_micros),
                    Jsonb({"text": new.text, "days": new.days}),
                ],
            )
            return _state(created) if created else await _read_state(connection, run_id)

    async def state(self, org_id: UUID, run_id: UUID) -> State:
        async with self._database.tenant(org_id) as connection:
            return await _read_state(connection, run_id)

    async def cancel(self, org_id: UUID, run_id: UUID) -> State:
        """At once if nobody works on it. Otherwise the worker sees the request within seconds."""
        async with self._database.tenant(org_id) as connection:
            run = await _lock(connection, run_id)
            if run["status"] == "running":
                await connection.execute(
                    "update ai.runs set cancel_requested_at = now() where id = %s", [run_id]
                )
            elif run["status"] not in FINISHED:
                await _end(connection, run, "cancelled")
            return await _read_state(connection, run_id)

    async def decide(
        self,
        org_id: UUID,
        run_id: UUID,
        proposal_id: UUID,
        status: str,
        *,
        text: str,
        max_cost_micros: int | None,
    ) -> State:
        """
        Someone decided about suggested changes. Once all are decided, the run goes on or ends. `max_cost_micros`
        is what it may cost in total, or None if too little is left to go on.
        """
        async with self._database.tenant(org_id) as connection:
            run = await _lock(connection, run_id)
            waiting = run["waiting_for"]
            if run["status"] in FINISHED:
                return _state(run)
            if run["status"] != "awaiting_approval" or str(proposal_id) not in waiting["proposals"]:
                raise NotYet
            waiting["decisions"].setdefault(str(proposal_id), {"status": status, "text": text})
            if waiting["decisions"].keys() < waiting["proposals"].keys():
                await connection.execute(
                    "update ai.runs set waiting_for = %s where id = %s", [Jsonb(waiting), run_id]
                )
                return _state(run)

            await _append(connection, run, "user", _decided(waiting))
            outcomes = {decision["status"] for decision in waiting["decisions"].values()}
            if run["feature"] == "chat" and "applied" in outcomes and max_cost_micros:
                await connection.execute(
                    """update ai.runs set status = 'queued', attempts = 0, waiting_for = null,
                        approval_expires_at = null, max_cost_micros = %s where id = %s""",
                    [max_cost_micros, run_id],
                )
            else:
                # Nothing is left to say. What was changed is shown with the suggestions.
                await _end(connection, run, "cancelled" if outcomes == {"expired"} else "succeeded")
            return await _read_state(connection, run_id)

    # For the worker

    async def load(self, lease: Lease) -> Run:
        async with self._leased(lease) as (connection, row):
            conversation_id = row["conversation_id"]
            messages = await every(
                connection,
                "select run_id, role, content from ai.messages where conversation_id = %s order by seq",
                [conversation_id],
            )
            last = await one(
                connection,
                """select input_tokens + output_tokens + cache_read_tokens + cache_write_tokens as tokens
                from ai.run_steps s join ai.runs r on r.org_id = s.org_id and r.id = s.run_id
                where r.conversation_id = %s and s.kind = 'model' and s.stop_reason = 'completed'
                order by s.created_at desc, s.seq desc limit 1""",
                [conversation_id],
            )
            notes = await every(connection, "select content from ai.preferences order by created_at, id", [])
            prices = await every(
                connection,
                """select distinct on (model) * from ai.model_prices where effective_from <= current_date
                order by model, effective_from desc""",
                [],
            )
            return Run(
                lease=lease,
                user_id=row["user_id"],
                feature=row["feature"],
                project_id=row["project_id"],
                text=row["input"].get("text"),
                days=row["input"].get("days"),
                max_steps=row["max_steps"],
                max_cost_micros=row["max_cost_micros"],
                cost_micros=row["cost_micros"],
                attempts=row["attempts"],
                asked_at=time.monotonic() - float(row["age"]),
                output=row["output"],
                notes=[note["content"] for note in notes],
                prices={price["model"]: price_of(price) for price in prices},
                context_tokens=last["tokens"] if last else 0,
                messages=[Message(**message) for message in messages],
            )

    async def keep(self, lease: Lease, seconds: int) -> bool:
        """Prolongs the lease. Returns whether someone asked to cancel the run."""
        async with self._leased(lease) as (connection, row):
            await connection.execute(
                "update ai.runs set lease_expires_at = now() + make_interval(secs => %s) where id = %s",
                [seconds, lease.run_id],
            )
            return row["cancel_requested_at"] is not None

    async def record(
        self,
        run: Run,
        *,
        steps: Sequence[ModelStep | ToolStep],
        message: tuple[Role, list[Item]] | None = None,
    ) -> None:
        """What was done and what came out of it, together or not at all."""
        async with self._leased(run.lease) as (connection, row):
            cost = await _add_steps(connection, run.lease, steps)
            # Something was achieved, so attempts are counted from the start again.
            await connection.execute(
                """update ai.runs set cost_micros = cost_micros + %s, draft = '',
                    attempts = case when %s then 1 else attempts end where id = %s""",
                [cost, message is not None, run.lease.run_id],
            )
            stored = await _append(connection, row, *message) if message else None
        run.cost_micros += cost
        if stored:
            run.messages.append(stored)

    async def show_draft(self, lease: Lease, text: str) -> None:
        async with self._leased(lease) as (connection, _):
            await connection.execute("update ai.runs set draft = %s where id = %s", [text, lease.run_id])

    async def wait(
        self,
        run: Run,
        *,
        steps: list[ToolStep],
        results: list[Item],
        proposals: dict[str, str | None],
        output: dict[str, Any] | None,
    ) -> None:
        """
        Until a person decides. `proposals` names the tool call that each one answers. `results` are the answers to the
        other calls of that turn, because the model gets them all at once.
        """
        waiting = {"results": results, "proposals": proposals, "decisions": {}}
        async with self._leased(run.lease) as (connection, _):
            await _add_steps(connection, run.lease, steps)
            await connection.execute(
                """update ai.runs set status = 'awaiting_approval', waiting_for = %s, output = %s, draft = '',
                    approval_expires_at = now() + interval '7 days', lease_owner = null, lease_expires_at = null
                where id = %s""",
                [Jsonb(waiting), Jsonb(output) if output else None, run.lease.run_id],
            )

    async def finish(
        self, lease: Lease, status: Status, *, error: str | None = None, output: dict[str, Any] | None = None
    ) -> State:
        async with self._leased(lease) as (connection, row):
            await _end(connection, row, status, error=error, output=output)
            return await _read_state(connection, lease.run_id)

    async def put_back(self, lease: Lease, *, seconds: float = 0, counts: bool = True) -> None:
        """Back to the queue, to go on later. `counts` is whether this was a failed attempt."""
        async with self._leased(lease) as (connection, _):
            await connection.execute(
                """update ai.runs set status = 'queued', lease_owner = null, lease_expires_at = null, draft = '',
                    not_before = now() + make_interval(secs => %s), attempts = attempts - %s where id = %s""",
                [seconds, 0 if counts else 1, lease.run_id],
            )

    @asynccontextmanager
    async def _leased(self, lease: Lease) -> AsyncIterator[tuple[Connection, DictRow]]:
        async with self._database.tenant(lease.org_id) as connection:
            row = await one(
                connection,
                """select *, extract(epoch from now() - created_at) as age from ai.runs
                where id = %s and status = 'running' and lease_owner = %s for update""",
                [lease.run_id, lease.worker],
            )
            if not row:
                raise LeaseLost
            yield connection, row


async def _check_free(connection: Connection, conversation_id: UUID) -> None:
    before = await one(
        connection,
        """select status, error_code from ai.runs where conversation_id = %s
        order by created_at desc, id desc limit 1""",
        [conversation_id],
    )
    if not before:
        return
    if before["status"] == "awaiting_approval":
        raise Conflict("Accept or reject the suggestions first")
    if before["status"] not in FINISHED:
        raise Conflict("Wait until the last answer is finished")
    if before["error_code"] == "conversation_full":
        raise Conflict("This conversation is too long to go on. Start a new one")


async def _lock(connection: Connection, run_id: UUID) -> DictRow:
    row = await one(connection, "select * from ai.runs where id = %s for update", [run_id])
    if not row:
        raise NotFound
    return row


async def _read_state(connection: Connection, run_id: UUID) -> State:
    row = await one(connection, "select * from ai.runs where id = %s", [run_id])
    if not row:
        raise NotFound
    return _state(row)


def _state(row: DictRow) -> State:
    return State(row["status"], row["cost_micros"], row["error_code"])


async def _append(connection: Connection, run: DictRow, role: Role, content: list[Item]) -> Message:
    """
    Returns it as it was stored. The database sorts the keys in objects, and the model must see the same text each
    time.
    """
    row = await one(
        connection,
        """insert into ai.messages (org_id, conversation_id, seq, run_id, role, content)
        select %s, %s, coalesce(max(seq), 0) + 1, %s, %s, %s from ai.messages where conversation_id = %s
        returning run_id, role, content""",
        [run["org_id"], run["conversation_id"], run["id"], role, Jsonb(content), run["conversation_id"]],
    )
    assert row  # noqa: S101 - an insert without a condition returns a row
    return Message(**row)


async def _add_steps(connection: Connection, lease: Lease, steps: Sequence[ModelStep | ToolStep]) -> int:
    """Returns what they cost together."""
    if not steps:
        return 0
    last = await one(connection, "select max(seq) as seq from ai.run_steps where run_id = %s", [lease.run_id])
    first = ((last and last["seq"]) or 0) + 1
    for seq, step in enumerate(steps, first):
        if isinstance(step, ModelStep):
            usage = step.usage
            await connection.execute(
                """insert into ai.run_steps (org_id, run_id, seq, kind, model, stop_reason, input_tokens,
                    output_tokens, cache_read_tokens, cache_write_tokens, cost_micros, duration_ms)
                values (%s, %s, %s, 'model', %s, %s, %s, %s, %s, %s, %s, %s)""",
                [
                    *(
                        lease.org_id,
                        lease.run_id,
                        seq,
                        usage.model,
                        step.stop_reason,
                        usage.input,
                        usage.output,
                    ),
                    *(usage.cache_read, usage.cache_write, step.cost_micros, step.milliseconds),
                ],
            )
        else:
            await connection.execute(
                """insert into ai.run_steps (org_id, run_id, seq, kind, tool_name, tool_use_id, tool_outcome,
                    duration_ms)
                values (%s, %s, %s, 'tool', %s, %s, %s, %s)""",
                [lease.org_id, lease.run_id, seq, step.name, step.call_id, step.outcome, step.milliseconds],
            )
    return sum(step.cost_micros for step in steps if isinstance(step, ModelStep))


async def _end(
    connection: Connection,
    run: DictRow,
    status: Status,
    *,
    error: str | None = None,
    output: dict[str, Any] | None = None,
) -> None:
    last = await one(
        connection,
        "select role, content from ai.messages where conversation_id = %s order by seq desc limit 1",
        [run["conversation_id"]],
    )
    # The model rejects a conversation in which a tool call has no answer.
    if last and last["role"] == "assistant" and (calls := calls_in(last["content"])):
        note = "This request ended before the tool was used."
        await _append(connection, run, "user", [output_of(call["call_id"], note) for call in calls])
    await connection.execute(
        """update ai.runs set status = %s, error_code = %s, output = coalesce(%s, output), draft = '',
            waiting_for = null, approval_expires_at = null, lease_owner = null, lease_expires_at = null,
            finished_at = now() where id = %s""",
        [status, error, Jsonb(output) if output else None, run["id"]],
    )


def _decided(waiting: dict[str, Any]) -> list[Item]:
    """What the model reads about the decisions. A suggestion that no tool call made is answered in plain text."""
    items: list[Item] = list(waiting["results"])
    for proposal_id, call_id in waiting["proposals"].items():
        text = waiting["decisions"][proposal_id]["text"]
        items.append(output_of(call_id, text) if call_id else message(text))
    return items


def price_of(row: DictRow) -> Price:
    return Price(
        row["input_micros_per_mtok"],
        row["output_micros_per_mtok"],
        row["cache_read_micros_per_mtok"],
        row["cache_write_micros_per_mtok"],
    )


def _title(new: NewRun) -> str:
    if not new.text or new.feature not in {"chat", "search"}:
        return FEATURES[new.feature].title
    line = " ".join(new.text.split())
    return line if len(line) <= 80 else f"{line[:79].rstrip()}…"
