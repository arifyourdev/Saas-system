"""The final answer: the words of the model, with a number behind each statement that rests on a source."""

import re
from collections.abc import Iterable, Mapping
from typing import Any

from .items import Item, Source, texts_in

# The model writes a mark behind what it takes from a source, in the form that OpenAI recommends: three characters
# that no text contains, with the names of the sources between them.
_START, _STOP, _NEXT = "\ue200", "\ue201", "\ue202"
_REF = re.compile(rf"{_NEXT}([^{_START}{_STOP}{_NEXT}]+)")
_MARKS = re.compile(rf"(?:\s*{_START}[^{_START}{_STOP}]*{_STOP})+")
_REST = re.compile(rf"{_START}[^{_STOP}]*$|[{_START}{_STOP}{_NEXT}]")
_MAX_QUOTE = 300

type Output = dict[str, Any]


def mark(*refs: str) -> str:
    return f"{_START}cite{''.join(_NEXT + ref for ref in refs)}{_STOP}"


def without_marks(text: str) -> str:
    """Also without one that is only half written, or that someone put into a text to make up a source."""
    return _REST.sub("", _MARKS.sub("", text))


def quote_of(text: str) -> str:
    text = re.sub(r"\s+", " ", text).strip()
    return text if len(text) <= _MAX_QUOTE else f"{text[: _MAX_QUOTE - 1].rstrip()}…"


def cited_in(items: Iterable[Item], sources: Mapping[str, Source]) -> list[dict[str, str]]:
    """The sources that these words rest on, the first first."""
    refs = [ref for text in texts_in(items) for marks in _MARKS.findall(text) for ref in _REF.findall(marks)]
    names = dict.fromkeys(_name_of(sources[ref]) for ref in refs if ref in sources)
    return [{"type": kind, "id": name} for kind, name in names]


def write(
    items: Iterable[Item],
    sources: Mapping[str, Source],
    *,
    visible: list[dict[str, Any]],
    before: Output | None = None,
) -> Output | None:
    """
    `sources` are all that the conversation found. `visible` are those that the person may open right now, as the
    core describes them. A statement that rests on another one stays without a number. `before` is what the run
    answered earlier, which this goes on from.
    """
    before = before or {"text": "", "sources": []}
    known = {_name_of(source): source for source in visible}
    cited: dict[tuple[str, str], Output] = {}

    def number(marks: re.Match[str]) -> str:
        names: dict[tuple[str, str], None] = {}
        for ref in _REF.findall(marks[0]):
            if (source := sources.get(ref)) and (name := _name_of(source)) in known:
                cited.setdefault(name, known[name] | {"quote": source["quote"]})
                names[name] = None
        order = list(cited)
        numbers = "".join(f"[{len(before['sources']) + order.index(name) + 1}]" for name in names)
        return f" {numbers}" if numbers else ""

    texts = [without_marks(_MARKS.sub(number, text)).strip() for text in texts_in(items)]
    text = "\n\n".join(filter(None, [before["text"], *texts]))
    return {"text": text, "sources": before["sources"] + list(cited.values())} if text else None


def _name_of(source: Mapping[str, Any]) -> tuple[str, str]:
    return source["type"], source["id"]
