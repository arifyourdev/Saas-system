"""
Stands in for the API of OpenAI, so that tests cost nothing and always go the same way. It thinks nothing, but it is as
strict as the real API about what it accepts: a transcript that would be rejected there is rejected here.
"""

import asyncio
import hashlib
import json
import math
import re
from collections import Counter
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

import uvicorn
from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse

Json = dict[str, Any]


@dataclass
class Answer:
    """What the imitation says: messages and tool calls. Thoughts are added."""

    items: list[Json] = field(default_factory=list)
    # Why it is not complete, such as `max_output_tokens`.
    incomplete: str | None = None
    # Why it failed after it began, such as `server_error`.
    failure: str | None = None
    # If set, this HTTP status instead of an answer.
    status: int = 200
    error: str = "server_is_overloaded"
    headers: dict[str, str] = field(default_factory=dict)
    # Breaks the connection after this many events.
    breaks_after: int | None = None
    # Ends after this many events, as if that were all.
    ends_after: int | None = None
    # Seconds before each piece.
    slowness: float = 0


def text(words: str) -> Json:
    part = {"type": "output_text", "text": words, "annotations": [], "logprobs": []}
    return {"type": "message", "role": "assistant", "status": "completed", "content": [part]}


def refusal(words: str) -> Json:
    return text("") | {"content": [{"type": "refusal", "refusal": words}]}


def tool(name: str, call_id: str, **arguments: Any) -> Json:
    call = {"type": "function_call", "name": name, "call_id": call_id, "status": "completed"}
    return call | {"arguments": json.dumps(arguments)}


type Script = Callable[[Json], Answer | Awaitable[Answer]]


class Model:
    def __init__(self) -> None:
        self.requests: list[Json] = []
        self.script: list[Answer | Script] = []
        # Answers when the script is at its end.
        self.brain: Script | None = None
        # Thoughts that came back in another conversation than the one they were made in.
        self.dropped = 0
        self._thoughts: dict[str, str] = {}

    def will(self, *answers: Answer | Script) -> None:
        """What it says next, one after the other."""
        self.script = list(answers)
        self.requests = []
        self.dropped = 0

    def read(self, request: int = -1) -> list[Json]:
        """What came after the system prompt in one of the requests."""
        items: list[Json] = self.requests[request]["input"][1:]
        return items

    async def answer(self, request: Request) -> Response:
        body: Json = await request.json()
        self.requests.append(body)
        if problem := _problem(body):
            return _error(400, "invalid_value", problem)
        step = self.script.pop(0) if self.script else self.brain
        if step is None:
            return _error(400, "invalid_value", "The test did not say what to answer")
        if isinstance(step, Answer):
            answer = step
        else:
            given = step(body)
            answer = given if isinstance(given, Answer) else await given
        if answer.status != 200:
            return _error(answer.status, answer.error, "No", answer.headers)
        return StreamingResponse(self._events(body, answer), media_type="text/event-stream")

    async def _events(self, body: Json, answer: Answer) -> AsyncIterator[str]:
        items = body["input"]
        left_out = [
            {"type": "reasoning_removed", "id": item["id"], "reason": "prefix_mismatch"}
            for index, item in enumerate(items)
            if item["type"] == "reasoning"
            and self._thoughts.get(item["encrypted_content"]) != _digest(body, index)
        ]
        self.dropped += len(left_out)
        number = len(self._thoughts)
        secret = f"thought-{number}"
        self._thoughts[secret] = _digest(body, len(items))
        thought = {"type": "reasoning", "summary": [], "encrypted_content": secret}
        calls = any(item["type"] == "function_call" for item in answer.items)
        phase = {"phase": "commentary" if calls else "final_answer"}
        output = [
            item | {"id": f"item_{number}_{index}"} | (phase if item["type"] == "message" else {})
            for index, item in enumerate([thought, *answer.items])
        ]
        for sent, event in enumerate(_stream(body, output, answer, left_out)):
            if sent == answer.breaks_after:
                raise ConnectionResetError
            if sent == answer.ends_after:
                return
            if answer.slowness:
                await asyncio.sleep(answer.slowness)
            yield f"event: {event['type']}\ndata: {json.dumps(event | {'sequence_number': sent})}\n\n"


# What the API knows about each kind of item. It refuses anything else.
_FIELDS = {
    "message": {"type", "role", "content", "id", "status", "phase"},
    "reasoning": {"type", "id", "summary", "encrypted_content", "content", "status"},
    "function_call": {"type", "id", "call_id", "name", "arguments", "status"},
    "function_call_output": {"type", "call_id", "output"},
}


def _problem(body: Json) -> str | None:
    items = body["input"]
    if body.get("store") is not False or body.get("stream") is not True or not body["safety_identifier"]:
        return "Not how we mean to ask"
    for index, item in enumerate(items):
        if unknown := item.keys() - _FIELDS.get(item["type"], set()):
            return f"Unknown parameter: 'input[{index}].{min(unknown)}'"
        if item["type"] == "message":
            kinds = {"output_text", "refusal"} if item["role"] == "assistant" else {"input_text"}
            if not item["content"] or {part["type"] for part in item["content"]} - kinds:
                return f"Invalid value: 'input[{index}].content'"
        after = items[index + 1] if index + 1 < len(items) else {"type": "nothing"}
        if item["type"] == "reasoning" and (
            after["type"] not in {"function_call", "message"} or after.get("role") == "user"
        ):
            return (
                f"Item '{item['id']}' of type 'reasoning' was provided without its required following item."
            )
    asked = Counter(item["call_id"] for item in items if item["type"] == "function_call")
    answered = Counter(item["call_id"] for item in items if item["type"] == "function_call_output")
    if asked != answered:
        return f"No tool output found for function call, or the other way round: {asked} {answered}"
    if len(json.dumps(body).split('"prompt_cache_breakpoint"')) - 1 > 4:
        return "At most 4 breakpoints"
    if form := body.get("text", {}).get("format"):
        return problem_of_form(form["schema"]) if form["strict"] else "Not strict"
    return None


def problem_of_form(schema: Any) -> str | None:
    """The strict form of a schema names every field as required, and allows no others."""
    if isinstance(schema, list):
        return next(filter(None, map(problem_of_form, schema)), None)
    if not isinstance(schema, dict):
        return None
    if "$ref" in schema and len(schema) > 1:
        return f"Invalid schema for response_format 'report': $ref cannot have keywords {list(schema)}"
    if "properties" in schema and (
        schema.get("additionalProperties") is not False
        or set(schema.get("required", [])) != set(schema["properties"])
    ):
        return f"Invalid schema for response_format 'report': {sorted(schema['properties'])}"
    return problem_of_form(list(schema.values()))


def _stream(body: Json, output: list[Json], answer: Answer, left_out: list[Json]) -> list[Json]:
    response = {
        "id": "resp_1",
        "object": "response",
        "created_at": 0,
        "model": body["model"],
        "status": "in_progress",
        "output": [],
        "error": None,
        "incomplete_details": None,
        "usage": None,
        "input_transformations": left_out,
    }
    events: list[Json] = [{"type": "response.created", "response": response}]
    for index, item in enumerate(output):
        begun = item | {"message": {"content": []}, "function_call": {"arguments": ""}}.get(item["type"], {})
        about = {"output_index": index, "item_id": item["id"]}
        events.append({"type": "response.output_item.added", "output_index": index, "item": begun})
        if item["type"] == "message":
            for part, content in enumerate(item["content"]):
                kind = "response.output_text.delta" if "text" in content else "response.refusal.delta"
                words = re.findall(r"\s*\S+\s*", content.get("text") or content.get("refusal", ""))
                where = about | {"content_index": part, "logprobs": []}
                events += [{"type": kind, **where, "delta": word} for word in words]
        if item["type"] == "function_call":
            written = item["arguments"]
            pieces = [written[start : start + 40] for start in range(0, len(written), 40)]
            kind = "response.function_call_arguments.delta"
            events += [{"type": kind, **about, "delta": piece} for piece in pieces]
        events.append({"type": "response.output_item.done", "output_index": index, "item": item})
    size = len(json.dumps(body))
    cached, new = size // 5, size // 20
    spent = max(20, sum(len(json.dumps(item)) for item in output) // 4)
    response |= {
        "status": "incomplete" if answer.incomplete else "completed",
        "output": output,
        "incomplete_details": {"reason": answer.incomplete} if answer.incomplete else None,
        "usage": {
            "input_tokens": 50 + cached + new,
            "input_tokens_details": {"cached_tokens": cached, "cache_write_tokens": new},
            "output_tokens": spent,
            "output_tokens_details": {"reasoning_tokens": 0},
            "total_tokens": 50 + cached + new + spent,
        },
    }
    if answer.failure:
        response |= {"status": "failed", "usage": None}
        response["error"] = {"code": answer.failure, "message": "No"}
    return [*events, {"type": f"response.{response['status']}", "response": response}]


def _digest(body: Json, length: int) -> str:
    """Exactly what the model saw before. Even another order of keys would be another text."""
    seen = [body["safety_identifier"], body["tools"], body["input"][:length]]
    return hashlib.sha256(json.dumps(seen).encode()).hexdigest()


def _error(status: int, code: str, message: str, headers: dict[str, str] | None = None) -> JSONResponse:
    kind = "invalid_request_error" if status < 429 else "server_error"
    content = {"error": {"type": kind, "code": code, "message": message, "param": None}}
    return JSONResponse(content, status, headers)


# Words that mean the same here, so that a test can search by meaning.
_MEANINGS = [{"pay", "payment", "payments", "checkout", "purchase"}, {"car", "vehicle", "automobile"}]


class Embeddings:
    def __init__(self) -> None:
        self.texts: list[str] = []
        # Statuses to answer with before it works again.
        self.failures: list[int] = []
        # With each of them, how long to wait.
        self.retry_after = "0"

    async def answer(self, request: Request) -> Response:
        if self.failures:
            headers = {"retry-after": self.retry_after}
            return _error(self.failures.pop(0), "rate_limit_exceeded", "No", headers)
        body: Json = await request.json()
        if not all(body["input"]) or body["dimensions"] != 1024 or body["encoding_format"] != "float":
            return _error(400, "invalid_value", "Not how we mean to ask")
        self.texts += body["input"]
        data = [
            {"object": "embedding", "index": index, "embedding": vector_of(one)}
            for index, one in enumerate(body["input"])
        ]
        tokens = sum(len(one) // 4 for one in body["input"])
        usage = {"prompt_tokens": tokens, "total_tokens": tokens}
        # In another order, so that one sees whether the index is used.
        return JSONResponse({"object": "list", "data": data[::-1], "model": body["model"], "usage": usage})


def vector_of(words: str) -> list[float]:
    vector = [0.0] * 1024
    for word in re.findall(r"\w+", words.lower()):
        [name, *_] = [min(same) for same in _MEANINGS if word in same] or [word]
        vector[int.from_bytes(hashlib.sha256(name.encode()).digest()[:4]) % 1024] += 1
    length = math.hypot(*vector) or 1
    return [round(value / length, 6) for value in vector]


@dataclass
class Imitation:
    model: Model = field(default_factory=Model)
    embeddings: Embeddings = field(default_factory=Embeddings)

    def app(self) -> FastAPI:
        app = FastAPI()
        app.add_api_route("/v1/responses", self.model.answer, methods=["POST"], response_model=None)
        app.add_api_route("/v1/embeddings", self.embeddings.answer, methods=["POST"], response_model=None)
        return app


async def serve(app: FastAPI) -> tuple[uvicorn.Server, asyncio.Task[None], str]:
    """On a free port."""
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_config=None))
    task = asyncio.create_task(server.serve())
    while not server.started:
        await asyncio.sleep(0.01)
    port = server.servers[0].sockets[0].getsockname()[1]
    return server, task, f"http://127.0.0.1:{port}"
