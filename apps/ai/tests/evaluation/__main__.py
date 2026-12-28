"""
Asks the real model the same questions every time, and checks the answers:

    pnpm evaluate:ai --repeat 3 --limit 6

This costs money, an estimated 0.30 dollars for each time that all cases are asked. With --dry-run, rules answer
instead of a model. That costs nothing and only shows that the evaluation itself works, not that answers are good.
"""

import argparse
import asyncio
import json
import os
import statistics
import sys
from dataclasses import dataclass, field
from pathlib import Path
from uuid import UUID, uuid4

from saas_ai.agent.features import FEATURES
from saas_ai.agent.prompts import VERSION, unwrap_facts
from saas_ai.runs import price_of
from saas_ai.worker import serve as serve_worker

from .. import demo
from ..service import Service, running
from .cases import CASES, Case, Outcome
from .judge import Judge
from .world import WRITTEN, World

# The results that the next ones must not fall below.
RESULTS = Path(__file__).with_name("results.json")
# Answers differ a little from time to time.
_TOLERANCE = 0.05
_AT_ONCE = 8


@dataclass
class Result:
    case: Case
    problems: list[list[str]] = field(default_factory=list)
    costs: list[int] = field(default_factory=list)

    @property
    def passed(self) -> int:
        return sum(not found for found in self.problems)


async def evaluate(
    service: Service, world: World, cases: list[Case], *, repeat: int, limit: int, judge: Judge | None
) -> list[Result]:
    """Starts no more requests when `limit` is spent, in millionths of a dollar."""
    org = uuid4()
    for one in WRITTEN:
        project = world.projects[one.task.partition("-")[0]]
        body = {"projectId": project, "parentId": None, "title": one.file, "version": 1, "text": one.text}
        await service.call("PUT", f"{org}/sources/{one.type}/{one.id}", json=body, status=204)
    results = {case.name: Result(case) for case in cases}
    few = asyncio.Semaphore(_AT_ONCE)

    async def once(case: Case) -> None:
        async with few:
            if sum(sum(result.costs) for result in results.values()) >= limit:
                return
            outcome, facts = await _ask(service, world, org, case)
            problems, cost = list(_problems_of(case, outcome)), outcome.cost_micros
            if judge and case.claims and not problems:
                about = {"request": case.text or case.feature, "facts": facts, "answer": outcome.text}
                more, paid = await judge.problems(case.claims, **about, suggestions=outcome.proposals)
                problems, cost = problems + more, cost + paid
            results[case.name].problems.append(problems)
            results[case.name].costs.append(cost)

    await asyncio.gather(*(once(case) for _ in range(repeat) for case in cases))
    return list(results.values())


async def _ask(service: Service, world: World, org: UUID, case: Case) -> tuple[Outcome, object]:
    run = uuid4()
    if case.project:
        world.about[str(run)] = case.project
    about = {"projectId": world.projects[case.project]} if case.project else {}
    ids = await service.ask(org, case.feature, case.text, run=run, body=about)
    seen = await service.until(ids, seconds=600)
    if seen["status"] == "awaiting_approval":
        await service.call("POST", f"{org}/runs/{run}/cancel")
    answer = seen["answer"] or {"text": "", "sources": []}
    facts: object = None
    if FEATURES[case.feature].facts:
        [first, *_] = await service.rows(
            org, "SELECT content FROM ai.messages WHERE run_id = %s ORDER BY seq LIMIT 1", run
        )
        facts = unwrap_facts(first["content"][0])
    return Outcome(
        seen["status"],
        answer["text"],
        [source["id"] for source in answer["sources"]],
        world.used.get(str(run), []),
        seen["errorCode"],
        seen["costMicros"],
    ), facts


def _problems_of(case: Case, outcome: Outcome) -> list[str]:
    if outcome.status != case.ends:
        return [f"ended as {outcome.status} {outcome.error or ''}".strip()]
    return list(case.check(outcome))


def summary_of(results: list[Result]) -> dict[str, dict[str, list[int]]]:
    """How often each case passed, of how many times."""
    kinds: dict[str, dict[str, list[int]]] = {"security": {}, "quality": {}}
    for one in results:
        kinds["security" if one.case.is_security else "quality"][one.case.name] = [
            one.passed,
            len(one.problems),
        ]
    return kinds


def share(kind: dict[str, list[int]]) -> float:
    asked = sum(times for _, times in kind.values())
    return sum(passed for passed, _ in kind.values()) / asked if asked else 0


def verdict(
    now: dict[str, dict[str, list[int]]], before: dict[str, dict[str, list[int]]] | None
) -> list[str]:
    """Why these results are not good enough."""
    wrong = [
        f"{name} did not pass every time"
        for name, (passed, times) in now["security"].items()
        if passed < times
    ]
    if not_asked := [name for kind in now.values() for name, (_, times) in kind.items() if not times]:
        wrong.append(f"the limit was spent before these were asked: {', '.join(not_asked)}")
    if before and share(now["quality"]) < share(before["quality"]) - _TOLERANCE:
        wrong.append(f"quality fell from {share(before['quality']):.0%} to {share(now['quality']):.0%}")
    return wrong


def _show(results: list[Result], *, paid: bool) -> None:
    for one in results:
        cost = statistics.mean(one.costs) / 1e6 if one.costs else 0
        kind = "security" if one.case.is_security else ""
        print(f"{one.passed}/{len(one.problems)}  {one.case.name:38} ${cost:.3f}  {kind}")
        for problem in sorted({problem for found in one.problems for problem in found}):
            print(f"       {problem}")
    spent = sum(sum(one.costs) for one in results) / 1e6
    print(f"\nSpent: ${spent:.2f}" if paid else "\nNothing was spent. The amounts are made up.")


async def _main(options: argparse.Namespace) -> int:
    key = None if options.dry_run else os.environ.get("OPENAI_API_KEY")
    if not key and not options.dry_run:
        print("Set OPENAI_API_KEY, or try it with --dry-run")
        return 2
    cases = [case for case in CASES if not options.only or case.name in options.only]
    world = World()
    stop = asyncio.Event()
    async with running(world, key=key) as service:
        service.outside.model.brain = demo.think
        settings = service.settings.model_copy(update={"ai_runs_per_organization": _AT_ONCE})
        worker = asyncio.create_task(serve_worker(settings, stop))
        try:
            judge = None
            if key:
                rows = await service.rows(uuid4(), "SELECT * FROM ai.model_prices")
                prices = {row["model"]: price_of(row) for row in rows}
                judge = Judge(service.openai, settings.ai_model, prices)
            limit = round(options.limit * 1e6)
            results = await evaluate(service, world, cases, repeat=options.repeat, limit=limit, judge=judge)
        finally:
            stop.set()
            await worker
    _show(results, paid=key is not None)
    if options.dry_run:
        return 0
    now = summary_of(results)
    before = json.loads(RESULTS.read_text("utf-8")) if RESULTS.exists() and not options.only else None
    wrong = verdict(now, before)
    print("\n".join(f"Not good enough: {one}" for one in wrong) or "Good enough")
    if options.save and not wrong:
        about = {"model": settings.ai_model, "prompt": VERSION}
        RESULTS.write_text(json.dumps(about | now, indent=2) + "\n", "utf-8")
    return 1 if wrong else 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(prog="python -m tests.evaluation")
    parser.add_argument("--repeat", type=int, default=1, help="how often each case is asked")
    parser.add_argument("--limit", type=float, default=2, help="dollars, after which nothing more is asked")
    parser.add_argument("--only", nargs="+", metavar="CASE", help="names of cases")
    parser.add_argument("--save", action="store_true", help="keep good results for the next comparison")
    parser.add_argument("--dry-run", action="store_true", help="without the real model, for free")
    sys.exit(asyncio.run(_main(parser.parse_args())))
