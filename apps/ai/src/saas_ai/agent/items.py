"""
The transcript, in the format of the Responses API: messages, thoughts, tool calls and their outputs, one after the
other. What the API wrote is kept and sent back exactly as it came. It drops thoughts whose history has changed.
"""

from collections.abc import Iterable
from typing import Any

type Item = dict[str, Any]
# Where an answer can come from: `ref` is its name in this conversation, `type` and `id` are its name in the core.
type Source = dict[str, str]


def message(*parts: str) -> Item:
    content = [{"type": "input_text", "text": part} for part in parts]
    return {"type": "message", "role": "user", "content": content}


def output_of(call_id: str, output: str, sources: list[Source] | None = None) -> Item:
    """`sources` is for us. The model reads about them in the output."""
    item: Item = {"type": "function_call_output", "call_id": call_id, "output": output}
    return item | ({"sources": sources} if sources else {})


def for_the_api(items: Iterable[Item]) -> list[Item]:
    return [{key: value for key, value in item.items() if key != "sources"} for item in items]


def calls_in(items: Iterable[Item]) -> list[Item]:
    return [item for item in items if item["type"] == "function_call"]


def texts_in(items: Iterable[Item]) -> list[str]:
    """What the model said, one text for each message. Before a tool call there can be a short remark."""
    texts = [
        "".join(part["text"] for part in item["content"] if part["type"] == "output_text")
        for item in items
        if item["type"] == "message" and item["role"] == "assistant"
    ]
    return [text for text in texts if text.strip()]


def sources_in(items: Iterable[Item]) -> dict[str, Source]:
    return {source["ref"]: source for item in items for source in item.get("sources", [])}
