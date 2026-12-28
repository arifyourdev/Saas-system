"""
Answers of a fixed form: what the model fills in, what we check, and how it becomes Markdown. The model writes words.
Figures come from the facts, and every task it names must be in them.
"""

import re
from collections.abc import Collection, Iterable
from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from pydantic.alias_generators import to_camel

from .features import Feature
from .tools import Date, Priority, problems_in, without_titles

type Facts = dict[str, Any]
type Problem = dict[str, str]

_KEY = re.compile(r"\b([A-Z][A-Z0-9]{1,9})-\d{1,9}\b")
_MARKUP = re.compile(r"([\\`*_\[\]<>#|~])")

# No `type` statement: that would become a reference in the schema, and the API allows no description next to one.
Line = Annotated[str, Field(min_length=1, max_length=600)]
Keys = Annotated[list[str], Field(max_length=20, description="Keys of the tasks that this is about")]


class _Form(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, extra="forbid")


class Point(_Form):
    text: Line = Field(description="One or two sentences, without the keys")
    tasks: Keys


class PriorityChange(_Form):
    task: str = Field(description="The key")
    priority: Priority | None = Field(description="The new one, or null to keep it")
    due_date: Date | None = Field(description="The new one, or null to keep it")
    reason: Annotated[str, Field(min_length=1, max_length=500)]


class Priorities(_Form):
    summary: Line = Field(description="What matters most now, in two or three sentences")
    updates: list[PriorityChange] = Field(max_length=20)


class Delays(_Form):
    summary: Line = Field(description="Whether the project is late, and the main reason")
    causes: list[Point] = Field(max_length=8, description="The most serious first")
    advice: list[Point] = Field(max_length=5, description="What would help most, the most useful first")


class Progress(_Form):
    summary: Line = Field(description="How it is going, in two or three sentences")
    achieved: list[Point] = Field(max_length=8)
    risks: list[Point] = Field(max_length=6)
    next: list[Point] = Field(max_length=6)


class Action(_Form):
    what: Line
    owner: str | None = Field(description="The name as it was said, or null")
    due: str | None = Field(description="The date or day as it was said, or null")


class Meeting(_Form):
    summary: Annotated[str, Field(min_length=1, max_length=2_000)]
    decisions: list[Line] = Field(max_length=40)
    actions: list[Action] = Field(max_length=60)
    open_questions: list[Line] = Field(max_length=30)


class Step(_Form):
    task: str = Field(description="The key")
    why: Line = Field(description="Why this comes now, in one sentence")


class NextSteps(_Form):
    summary: Line = Field(description="What to begin with, in one or two sentences")
    steps: list[Step] = Field(max_length=7)


type Report = Priorities | Delays | Progress | Meeting | NextSteps

FORMS: dict[Feature, type[Report]] = {
    "prioritization": Priorities,
    "delay_analysis": Delays,
    "progress_report": Progress,
    "summary": Meeting,
    "next_actions": NextSteps,
}


class InvalidReport(Exception):
    def __init__(self, problems: list[Problem]) -> None:
        super().__init__("The report does not fit")
        self.problems = problems


def schema_of(feature: Feature) -> dict[str, Any]:
    """What the API enforces. Whether the content makes sense is checked by `read`."""
    schema: dict[str, Any] = without_titles(FORMS[feature].model_json_schema())
    return schema


def read(feature: Feature, answer: str, *, facts: Facts, text: str) -> Report:
    """The checked report. `text` is what the person sent, such as the notes of a meeting."""
    try:
        report = FORMS[feature].model_validate_json(answer)
    except ValidationError as error:
        raise InvalidReport(problems_in(error)) from None
    problems = _unknown_owners(report, text) if isinstance(report, Meeting) else _unknown_tasks(report, facts)
    if problems:
        raise InvalidReport(problems)
    return report


def _unknown_tasks(report: Report, facts: Facts) -> list[Problem]:
    known = _titles(facts).keys()
    # Each key once, with the first place where it is.
    missing: dict[str, str] = {}

    def look_up(path: str, keys: Iterable[str], among: Collection[str]) -> None:
        for key in keys:
            if key not in among:
                missing.setdefault(key, path)

    match report:
        case Priorities():
            for index, update in enumerate(report.updates):
                # Finished tasks are in the facts as well, but there is nothing left to change.
                look_up(f"updates.{index}.task", [update.task], _open(facts))
        case NextSteps():
            for index, step in enumerate(report.steps):
                look_up(f"steps.{index}.task", [step.task], known)
        case Delays() | Progress():
            for name in type(report).model_fields:
                points = getattr(report, name)
                for index, point in enumerate(points if isinstance(points, list) else []):
                    look_up(f"{name}.{index}.tasks", point.tasks, known)
    # Also those within a sentence. Something like UTF-8 only looks like one.
    projects = {key.rpartition("-")[0] for key in known}
    named = _KEY.finditer(report.model_dump_json())
    look_up("", (match[0] for match in named if match[1] in projects), known)
    return [
        {"path": path, "message": f"{key} is not among the tasks in the facts that this can be about"}
        for key, path in missing.items()
    ][:20]


def _unknown_owners(report: Meeting, text: str) -> list[Problem]:
    said = text.casefold()
    return [
        {"path": f"actions.{index}.owner", "message": f'"{action.owner}" is not named in the notes. Use null'}
        for index, action in enumerate(report.actions)
        if action.owner and not any(word in said for word in action.owner.casefold().split() if len(word) > 1)
    ]


def _open(facts: Facts) -> dict[str, Any]:
    lists = ("openTasks", "yourOpenTasks", "importantTasksWithoutAssignee")
    return {task["key"]: task for name in lists for task in facts.get(name, [])}


def _titles(facts: Facts) -> dict[str, str]:
    """Every task that the facts name. Of those that only hold up another, just the key is known."""
    tasks = _open(facts)
    waiting = {key: "" for task in tasks.values() for key in task.get("blockedBy", [])}
    return waiting | {
        key: task["title"] for key, task in (tasks | {t["key"]: t for t in facts.get("done", [])}).items()
    }


def to_markdown(report: Report, facts: Facts) -> str:
    names = _titles(facts)

    def tasks(keys: Iterable[str]) -> str:
        return ", ".join(f"{key} {_escape(names[key])}".strip() for key in dict.fromkeys(keys))

    def points(items: list[Point], *, numbered: bool = False) -> list[str]:
        return [
            f"{f'{number}.' if numbered else '-'} {point.text}"
            + (f" ({tasks(point.tasks)})" if point.tasks else "")
            for number, point in enumerate(items, 1)
        ]

    match report:
        case Priorities():
            return report.summary
        case Delays():
            return _join(
                [report.summary],
                _section("What holds it up", points(report.causes)),
                _section("What would help", points(report.advice, numbered=True)),
            )
        case Progress():
            return _join(
                [report.summary],
                [_figures(facts)],
                _section("Achieved", points(report.achieved)),
                _section("Risks", points(report.risks)),
                _section("Next", points(report.next)),
            )
        case Meeting():
            return _join(
                [report.summary],
                _section("Decisions", [f"- {one}" for one in report.decisions]),
                _section("Actions", [_action(one) for one in report.actions]),
                _section("Open questions", [f"- {one}" for one in report.open_questions]),
            )
        case NextSteps():
            return _join(
                [report.summary],
                [f"{n}. **{tasks([step.task])}**: {step.why}" for n, step in enumerate(report.steps, 1)],
            )


def _action(action: Action) -> str:
    details = ", ".join(filter(None, [action.owner, action.due and f"due {action.due}"]))
    return f"- {action.what}" + (f" ({_escape(details)})" if details else "")


def _figures(facts: Facts) -> str:
    counts, period = facts["counts"], facts["lastDays"]
    days, before = period["days"], period["doneInPeriodBefore"]
    return "\n".join(
        [
            f"| In {days} days | Count |",
            "| --- | --- |",
            f"| Tasks finished | {period['done']} ({before} in the {days} days before) |",
            f"| Tasks added | {period['created']} |",
            f"| Open now | {counts['open']}, {counts['overdue']} of them overdue |",
        ]
    )


def _section(title: str, lines: list[str]) -> list[str]:
    return [f"### {title}", "\n".join(lines)] if lines else []


def _join(*parts: list[str]) -> str:
    return "\n\n".join(part for section in parts for part in section)


def _escape(text: str) -> str:
    """Titles are shown as they are, even if they contain characters that mean something in Markdown."""
    return _MARKUP.sub(r"\\\1", text)
