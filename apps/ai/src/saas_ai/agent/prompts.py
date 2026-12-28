"""
What the model is told. The system prompt is the same for everyone and every feature, so that it is read from the cache
and can stand through a whole conversation. Whatever differs goes into the messages.
"""

import hashlib
import json
from importlib.resources import files
from typing import Any

from .answers import mark
from .features import Feature
from .items import Item, message
from .tools import DEFINITIONS

SYSTEM = (
    files(__package__)
    .joinpath("system.md")
    .read_text(encoding="utf-8")
    # The marks contain characters that no editor shows.
    .replace("{mark}", mark("turn0file1"))
    .replace("{mark of two}", mark("turn0file1", "turn2file0"))
)

VERSION = hashlib.sha256((SYSTEM + json.dumps(DEFINITIONS)).encode()).hexdigest()[:12]


def first_message(
    feature: Feature,
    context: dict[str, Any],
    *,
    facts: dict[str, Any] | None,
    text: str | None,
) -> Item:
    """The message that begins a run, in parts: what the product says, then what the person wrote."""
    parts = [f"<context>\n{_json(context)}\n</context>"]
    if facts is not None:
        parts.append(wrap_facts(facts))
    parts.append(f"<task>{feature}</task>")
    if text:
        parts.append(text)
    return message(*parts)


def wrap_facts(facts: dict[str, Any]) -> str:
    return f"<facts>\n{_json(facts)}\n</facts>"


def unwrap_facts(first: Item) -> dict[str, Any]:
    """The facts in the message that began the run. They stay there, so they are not stored a second time."""
    for part in first["content"]:
        text = part["text"]
        if text.startswith("<facts>\n"):
            facts: dict[str, Any] = json.loads(text.removeprefix("<facts>\n").removesuffix("\n</facts>"))
            return facts
    return {}


def _json(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def repair(problems: list[dict[str, str]]) -> Item:
    listed = "\n".join(f"- {one['path']}: {one['message']}" for one in problems)
    return message(f"The product could not use this:\n{listed}\nCorrect it and answer again.")
