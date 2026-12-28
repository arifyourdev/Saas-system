"""Asks the model. Turns the answers and errors of the API into the few cases that a run has to tell apart."""

import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Literal, cast

from openai import APIConnectionError, APIError, APIStatusError, AsyncOpenAI
from openai.types.responses import Response

from .costs import Usage
from .features import Effort
from .items import Item, calls_in, texts_in
from .prompts import SYSTEM
from .tools import DEFINITIONS

type Ending = Literal["completed", "cut_off", "refused", "failed"]

# The same for everyone, so it is nearly always in the cache.
_SYSTEM = {
    "type": "message",
    "role": "developer",
    "content": [
        {"type": "input_text", "text": SYSTEM, "prompt_cache_breakpoint": {"mode": "explicit"}},
    ],
}
# A safety filter stopped the request. The provider asks not to send it again.
_REFUSALS = {"invalid_prompt", "bio_policy", "misalignment_policy_violation", "content_filter"}

log = logging.getLogger(__name__)


class ModelUnavailable(Exception):
    """
    Overloaded or out of reach. `written` is the number of characters that came before the answer broke off, or None
    if it did not begin.
    """

    def __init__(self, reason: str, *, retry_after: float | None = None, written: int | None = None) -> None:
        super().__init__(reason)
        self.retry_after = retry_after
        self.written = written


class ConversationTooLong(Exception):
    pass


@dataclass(frozen=True)
class Reply:
    ending: Ending
    items: list[Item] = field(default_factory=list)
    # None if a filter stopped the request before the model saw it.
    usage: Usage | None = None

    @property
    def is_usable(self) -> bool:
        """Something was said or asked for, to the end."""
        return self.ending == "completed" and bool(calls_in(self.items) or texts_in(self.items))


@dataclass(frozen=True)
class Question:
    items: list[Item]
    # Tells the provider which requests come from the same person, without telling who it is.
    person: str
    effort: Effort
    max_tokens: int
    # With a schema the answer is a report in this form.
    schema: dict[str, Any] | None = None
    without_tools: bool = False
    on_text: Callable[[str], None] = field(default=lambda _: None)


class Model:
    def __init__(self, client: AsyncOpenAI, name: str) -> None:
        self._client = client
        self.name = name

    async def ask(self, question: Question) -> Reply:
        more: dict[str, Any] = {}
        if question.schema:
            form = {"type": "json_schema", "name": "report", "strict": True, "schema": question.schema}
            more["text"] = {"format": form}
        if question.without_tools:
            # They stay in the request all the same. Taking them out would change what is in the cache.
            more["tool_choice"] = "none"
        written: int | None = None
        try:
            async with await self._client.responses.create(
                model=self.name,
                input=cast("Any", [_SYSTEM, *question.items]),
                tools=cast("Any", DEFINITIONS),
                reasoning={"effort": question.effort},
                max_output_tokens=question.max_tokens,
                safety_identifier=question.person,
                # The conversation is stored in our database and nowhere else.
                store=False,
                stream=True,
                **more,
            ) as events:
                async for event in events:
                    written = written or 0
                    match event.type:
                        case "response.output_item.added" if event.item.type == "message" and written:
                            question.on_text("\n\n")
                        case "response.output_text.delta":
                            written += len(event.delta)
                            question.on_text(event.delta)
                        case "response.function_call_arguments.delta":
                            written += len(event.delta)
                        case "response.completed" | "response.incomplete":
                            return self._reply(event.response)
                        case "response.failed":
                            error = event.response.error
                            return _failed(error.code if error else None, written)
                        case "error":
                            return _failed(event.code, written)
        except APIStatusError as error:
            return _rejected(error)
        except APIConnectionError as error:
            raise ModelUnavailable(type(error).__name__, written=written) from error
        except APIError as error:
            return _failed(error.code, written)
        raise ModelUnavailable("The answer has no end", written=written)

    def _reply(self, response: Response) -> Reply:
        if response.input_transformations:
            # Expected once in a conversation from before a new version of the prompt. Otherwise something changes the
            # history, which costs money and quality.
            log.warning("The API left out thoughts", extra={"count": len(response.input_transformations)})
        items = [item.to_dict(mode="json") for item in response.output]
        return Reply(_ending_of(response, items), items, usage_of(response, self.name))


def usage_of(response: Response, model: str) -> Usage:
    """`model` is the name that we asked for and have a price for. The API answers with a more exact one."""
    usage = response.usage
    if usage is None:
        log.error("An answer came without the number of its tokens")
        return Usage(model)
    read, write = usage.input_tokens_details.cached_tokens, usage.input_tokens_details.cache_write_tokens
    # The API counts both of them as input as well.
    return Usage(model, usage.input_tokens - read - write, usage.output_tokens, read, write)


def _ending_of(response: Response, items: list[Item]) -> Ending:
    reason = response.incomplete_details.reason if response.incomplete_details else None
    if reason == "max_output_tokens":
        return "cut_off"
    parts = [part["type"] for item in items if item["type"] == "message" for part in item["content"]]
    if reason in _REFUSALS or "refusal" in parts:
        return "refused"
    return "failed" if reason else "completed"


def _failed(code: str | None, written: int | None) -> Reply:
    """The request was accepted, and then something went wrong."""
    if code in _REFUSALS:
        return Reply("refused")
    raise ModelUnavailable(code or "The answer failed", written=written)


def _rejected(error: APIStatusError) -> Reply:
    kind = error.code or error.type or f"status {error.status_code}"
    about = {"kind": kind, "request_id": error.request_id}
    if kind == "context_length_exceeded":
        raise ConversationTooLong from error
    if kind in _REFUSALS:
        log.warning("The model provider refuses the request", extra=about)
        return Reply("refused")
    if error.status_code in {401, 403} or _is_about_money(error):
        # Nothing the person can do about it, and nothing that another attempt changes soon.
        log.error("The model provider refuses our key", extra=about)
        raise ModelUnavailable(kind) from error
    if error.status_code in {408, 409, 429} or error.status_code >= 500:
        header = error.response.headers.get("retry-after", "")
        raise ModelUnavailable(kind, retry_after=float(header) if header.isdecimal() else None) from error
    log.error("The model provider rejects the request", extra=about)
    raise error


def _is_about_money(error: APIStatusError) -> bool:
    limits = ("balance_exhausted", "spend_limit_exceeded", "usage_limit_exceeded")
    return error.type == "insufficient_quota" or (error.code or "").endswith(limits)
