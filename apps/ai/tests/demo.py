"""
A model without any thought, for the browser tests and for trying the assistant without a key: it follows fixed rules,
and says so in every answer. Start it with: python -m tests.demo
"""

import json
import re
from datetime import date, timedelta

import uvicorn

from saas_ai.agent.answers import mark

from .imitation import Answer, Imitation, Json, text, tool

LABEL = "Demo answer, written by rules and not by a model."


def think(body: Json) -> Answer:
    items = body["input"]
    task, context, facts, words = _asked(items)
    if items[-1]["type"] == "function_call_output":
        return _slowly(_after_the_tools(items[-1]["output"]))
    if facts:
        return Answer([text(json.dumps(_report(task, facts)))])
    if re.search(r"\btake your time\b", words, re.I):
        # For whoever wants to stop it.
        return _slowly(Answer([text(f"{LABEL} {'This goes on and on. ' * 200}")]), 0.1)
    if task == "summary":
        return Answer([text(json.dumps(_meeting(words)))])
    project = context.get("project", {})
    key = project.get("project", project).get("key")
    call_id = f"call_{len(json.dumps(items))}"
    if task == "planning":
        return Answer([_plan(call_id, key, words, context["today"])])
    if key and (task == "task_generation" or re.search(r"\b(add|create|plan|suggest)\b", words, re.I)):
        tasks = [{"ref": f"task{n}", "title": line[:200]} for n, line in enumerate(_lines(words), 1)]
        summary = f"{LABEL} {len(tasks)} new tasks from your text."
        return Answer([tool("propose_tasks", call_id, project=key, summary=summary, tasks=tasks)])
    if re.search(r"\b(overdue|late)\b", words, re.I):
        today = context["today"].split(", ")[1]
        return Answer([text("I look for overdue tasks."), tool("search_tasks", call_id, dueTo=today)])
    return Answer([tool("search_knowledge", call_id, query=words[:300])])


def _asked(items: list[Json]) -> tuple[str, Json, Json, str]:
    """The last thing that a person asked for: the feature, the context, the facts and the words."""
    for item in reversed(items):
        parts = [part["text"] for part in item["content"]] if item.get("role") == "user" else []
        for index, part in enumerate(parts):
            if found := re.fullmatch(r"<task>(\w+)</task>", part):
                context, facts = (_within(name, parts[:index]) for name in ("context", "facts"))
                return found[1], context, facts, "\n".join(parts[index + 1 :])
    raise ValueError("Nothing was asked")


def _within(name: str, parts: list[str]) -> Json:
    for part in reversed(parts):
        if part.startswith(f"<{name}>"):
            value: Json = json.loads(part.removeprefix(f"<{name}>\n").removesuffix(f"\n</{name}>"))
            return value
    return {}


def _lines(words: str) -> list[str]:
    parts = [part.strip(" -*\t.") for part in re.split(r"[\n;]+|(?<=[.!?])\s+", words)]
    return [part[0].upper() + part[1:] for part in parts if part][:20] or ["Look into it"]


def _plan(call_id: str, key: str, words: str, today: str) -> Json:
    first = date.fromisoformat(today.split(", ")[1])
    lines = _lines(words)
    milestones = [
        {"ref": "first", "name": "First version", "dueDate": str(first + timedelta(14))},
        {"ref": "launch", "name": "Launch", "dueDate": str(first + timedelta(28))},
    ]
    tasks = [
        {"ref": f"task{n}", "title": line[:200], "milestone": "first"} for n, line in enumerate(lines, 1)
    ]
    after = [task["ref"] for task in tasks]
    tasks += [
        {"ref": "test", "title": "Test everything together", "milestone": "launch", "after": after},
        {"ref": "launch-it", "title": "Launch", "milestone": "launch", "after": ["test"]},
    ]
    summary = f"{LABEL} Two milestones, two weeks each."
    return tool("propose_plan", call_id, project=key, summary=summary, milestones=milestones, tasks=tasks)


def _report(task: str, facts: Json) -> Json:
    tasks = (
        facts.get("openTasks") or facts.get("yourOpenTasks") or facts.get("importantTasksWithoutAssignee", [])
    )
    late = [one for one in tasks if one.get("daysLate")]
    first = (late or tasks)[:3]

    def points(items: list[Json], words: str) -> list[Json]:
        return [{"text": words, "tasks": [one["key"]]} for one in items]

    if task == "prioritization":
        updates = [
            {
                "task": one["key"],
                "priority": "urgent",
                "dueDate": None,
                "reason": f"{one['daysLate']} days late",
            }
            for one in late
            if one["priority"] != "urgent"
        ][:5]
        return {"summary": f"{LABEL} What is late comes first.", "updates": updates}
    if task == "delay_analysis":
        causes = points(late[:5], "This is late.")
        advice = points(late[:1], "Finish this first.")
        return {"summary": f"{LABEL} {len(late)} tasks are late.", "causes": causes, "advice": advice}
    if task == "progress_report":
        return {
            "summary": f"{LABEL} Here is what happened.",
            "achieved": points(facts["done"][:3], "This was finished."),
            "risks": points(late[:3], "This is late."),
            "next": points(first, "This comes next."),
        }
    steps = [{"task": one["key"], "why": "It is late." if one in late else "It is open."} for one in first]
    return {"summary": f"{LABEL} Begin at the top.", "steps": steps}


def _meeting(words: str) -> Json:
    lines = [line.strip() for line in words.splitlines() if line.strip()]
    actions = [
        {
            "what": found["what"].strip()[0].upper() + found["what"].strip()[1:],
            "owner": found["who"],
            "due": found["due"],
        }
        for line in lines
        if (found := re.search(r"(?P<who>[A-Z]\w+) will (?P<what>.+?)(?: by (?P<due>[\w -]+))?\.?$", line))
    ]
    return {
        "summary": f"{LABEL} The notes have {len(lines)} lines.",
        "decisions": [line for line in lines if re.search(r"\b(decided|agreed)\b", line, re.I)],
        "actions": actions,
        "openQuestions": [line for line in lines if line.endswith("?")],
    }


def _after_the_tools(output: str) -> Answer:
    if found := re.match(rf"Citation Marker: {mark('')[:-1]}(\w+).*\nTitle: (.*)(?:\n\n(.*))?", output):
        ref, title, words = found.groups()
        return Answer([text(f"{LABEL} I found this: “{(words or title)[:200]}”{mark(ref)}")])
    try:
        answer = json.loads(output)
    except ValueError:
        # Someone decided about a suggestion.
        return Answer([text(f"{LABEL} {output}")])
    if "error" in answer:
        return Answer([text(f"{LABEL} That did not work: {json.dumps(answer['error'])}")])
    tasks = answer.get("tasks", [])
    if not tasks:
        return Answer([text(f"{LABEL} I found nothing about it.")])
    listed = "\n".join(f"- {one['key']} {one['title']}" for one in tasks)
    return Answer([text(f"{LABEL} I found {answer['found']}:\n\n{listed}")])


def _slowly(answer: Answer, seconds: float = 0.03) -> Answer:
    """So that one can watch it being written."""
    answer.slowness = seconds
    return answer


def main() -> None:
    imitation = Imitation()
    imitation.model.brain = think
    uvicorn.run(imitation.app(), host="0.0.0.0", port=9000, access_log=False)  # noqa: S104 - in a container


if __name__ == "__main__":
    main()
