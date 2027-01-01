"""
The API of this service. Only the core calls it, with a secret that both know, and it has checked what the person may
do. Everything still names the organization and the person, and the database shows nothing beyond that.
"""

import hmac
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Annotated, Any, Literal
from uuid import UUID

import psycopg
import psycopg_pool
from fastapi import APIRouter, Depends, FastAPI, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from opentelemetry import propagate
from pydantic import Field, SecretStr

from ..agent.features import Feature
from ..conversations import Conversations, InvalidCursor, Preferences
from ..core import Wire
from ..knowledge.embeddings import EmbeddingsUnavailable
from ..knowledge.extract import text_of
from ..knowledge.index import Index, Source
from ..platform import logs, telemetry
from ..platform.database import Database
from ..runs import Conflict, NewRun, NotFound, NotYet, Runs, State
from ..text import Text

_MAX_FILE = 10 * 1024 * 1024

log = logging.getLogger(__name__)

type SourceType = Literal["project", "task", "comment", "attachment"]


class RunInput(Wire):
    text: Text | None = Field(None, max_length=200_000)
    days: int | None = Field(None, ge=1, le=90)


class CreateRun(Wire):
    user_id: UUID
    conversation_id: UUID
    is_new: bool
    project_id: UUID | None
    feature: Feature
    input: RunInput
    max_cost_micros: int = Field(gt=0)


class Decision(Wire):
    proposal_id: UUID
    status: Literal["applied", "rejected", "expired"]
    text: Text
    # None if too few credits are left to go on.
    max_cost_micros: int | None = Field(gt=0)


class IndexText(Wire):
    project_id: UUID
    parent_id: UUID | None
    title: Text
    version: int
    text: Text


class PreferenceContent(Wire):
    content: Text = Field(min_length=1, max_length=500)


class NewPreference(PreferenceContent):
    user_id: UUID


def create_app(
    *,
    database: Database,
    runs: Runs,
    conversations: Conversations,
    preferences: Preferences,
    index: Index,
    secrets: tuple[SecretStr, ...],
) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        await database.open()
        yield
        await database.close()

    app = FastAPI(lifespan=lifespan, openapi_url=None)
    accepted = [f"Bearer {secret.get_secret_value()}".encode() for secret in secrets]

    async def from_the_core(request: Request) -> None:
        given = request.headers.get("authorization", "").encode()
        # All are compared, so that the time it takes tells nothing.
        if sum(hmac.compare_digest(given, one) for one in accepted) == 0:
            raise _Refused

    api = APIRouter(prefix="/v1/orgs/{org_id}", dependencies=[Depends(from_the_core)])

    @api.put("/runs/{run_id}")
    async def create_run(org_id: UUID, run_id: UUID, body: CreateRun) -> dict[str, Any]:
        new = NewRun(
            user_id=body.user_id,
            conversation_id=body.conversation_id,
            is_new=body.is_new,
            project_id=body.project_id,
            feature=body.feature,
            text=body.input.text,
            days=body.input.days,
            max_cost_micros=body.max_cost_micros,
        )
        return _state(await runs.create(org_id, run_id, new))

    @api.get("/runs/{run_id}")
    async def read_run(org_id: UUID, run_id: UUID) -> dict[str, Any]:
        return _state(await runs.state(org_id, run_id))

    @api.post("/runs/{run_id}/cancel")
    async def cancel_run(org_id: UUID, run_id: UUID) -> dict[str, Any]:
        return _state(await runs.cancel(org_id, run_id))

    @api.post("/runs/{run_id}/decisions")
    async def decide(org_id: UUID, run_id: UUID, body: Decision) -> dict[str, Any]:
        return _state(
            await runs.decide(
                org_id,
                run_id,
                body.proposal_id,
                body.status,
                text=body.text,
                max_cost_micros=body.max_cost_micros,
            )
        )

    @api.get("/users/{user_id}/conversations")
    async def list_conversations(
        org_id: UUID,
        user_id: UUID,
        limit: Annotated[int, Query(ge=1, le=100)],
        cursor: Annotated[str | None, Query(max_length=500)] = None,  # as in the API that people use
    ) -> dict[str, Any]:
        return await conversations.page(org_id, user_id, limit=limit, cursor=cursor)

    @api.get("/users/{user_id}/conversations/{conversation_id}")
    async def read_conversation(org_id: UUID, user_id: UUID, conversation_id: UUID) -> dict[str, Any]:
        return await conversations.read(org_id, user_id, conversation_id)

    @api.delete("/users/{user_id}/conversations/{conversation_id}", status_code=204)
    async def delete_conversation(org_id: UUID, user_id: UUID, conversation_id: UUID) -> None:
        await conversations.delete(org_id, user_id, conversation_id)

    @api.get("/preferences")
    async def list_preferences(org_id: UUID) -> dict[str, Any]:
        return {"data": await preferences.all(org_id)}

    @api.post("/preferences")
    async def add_preference(org_id: UUID, body: NewPreference) -> dict[str, Any]:
        return await preferences.add(org_id, body.user_id, body.content)

    @api.put("/preferences/{preference_id}")
    async def change_preference(org_id: UUID, preference_id: UUID, body: PreferenceContent) -> dict[str, Any]:
        return await preferences.change(org_id, preference_id, body.content)

    @api.delete("/preferences/{preference_id}", status_code=204)
    async def remove_preference(org_id: UUID, preference_id: UUID) -> None:
        await preferences.remove(org_id, preference_id)

    @api.put("/sources/{source_type}/{source_id}", status_code=204)
    async def index_text(org_id: UUID, source_type: SourceType, source_id: UUID, body: IndexText) -> None:
        source = Source(source_type, source_id, body.project_id, body.parent_id, body.title)
        await index.put(org_id, source, body.version, body.text)

    @api.put("/files/{source_id}", status_code=204)
    async def index_file(
        request: Request,
        *,
        org_id: UUID,
        source_id: UUID,
        project_id: Annotated[UUID, Query(alias="projectId")],
        title: Annotated[Text, Query()],
        file_name: Annotated[str, Query(alias="fileName")],
        parent_id: Annotated[UUID | None, Query(alias="parentId")] = None,
    ) -> None:
        content = await _read_file(request)
        source = Source("attachment", source_id, project_id, parent_id, title)
        await index.put(org_id, source, 1, await text_of(file_name, content))

    @api.delete("/sources/{source_type}/{source_id}", status_code=204)
    async def forget_source(org_id: UUID, source_type: SourceType, source_id: UUID) -> None:
        await index.forget(org_id, source_type, source_id)

    @api.delete("/projects/{project_id}", status_code=204)
    async def forget_project(org_id: UUID, project_id: UUID) -> None:
        await index.forget_project(org_id, project_id)

    @api.delete("/sources", status_code=204)
    async def forget_organization(org_id: UUID) -> None:
        await index.forget_organization(org_id)

    app.include_router(api)

    @app.get("/health/live")
    async def live() -> dict[str, str]:
        return {"status": "ok", "version": logs.VERSION}

    @app.get("/health/ready")
    async def ready() -> dict[str, str]:
        await database.ping()
        return {"status": "ok"}

    @app.middleware("http")
    async def trace(request: Request, go_on: Callable[[Request], Awaitable[Response]]) -> Response:
        if request.url.path.startswith("/health/"):
            return await go_on(request)
        parent = propagate.extract(request.headers)
        with telemetry.tracer.start_as_current_span("ai.request", context=parent) as span:
            logs.context.set({"method": request.method, "path": request.url.path})
            response = await go_on(request)
            span.set_attribute("http.response.status_code", response.status_code)
            return response

    _answer_errors(app)
    return app


class _Refused(Exception):
    pass


class _TooLarge(Exception):
    pass


async def _read_file(request: Request) -> bytes:
    content = bytearray()
    async for part in request.stream():
        content += part
        if len(content) > _MAX_FILE:
            raise _TooLarge
    return bytes(content)


def _state(state: State) -> dict[str, Any]:
    return {"status": state.status, "costMicros": state.cost_micros, "errorCode": state.error_code}


def _answer_errors(app: FastAPI) -> None:
    """The core shows `detail` to people only for 409."""

    def answer(kind: type[Exception], status: int, detail: str, retry_after: int | None = None) -> None:
        async def handle(request: Request, error: Exception) -> JSONResponse:
            headers = {"retry-after": str(retry_after)} if retry_after else None
            if status == 503:
                log.warning("Not available", extra={"reason": f"{type(error).__name__}: {error}"})
            return JSONResponse({"detail": detail}, status, headers)

        app.add_exception_handler(kind, handle)

    answer(_Refused, 401, "Only the core may call this")
    answer(_TooLarge, 413, "The file is too large")
    answer(NotFound, 404, "Not found")
    answer(InvalidCursor, 400, "This cursor is not valid")
    answer(NotYet, 503, "Not stored yet", 2)
    answer(psycopg.OperationalError, 503, "The database is not available")
    answer(psycopg_pool.PoolTimeout, 503, "The database is not available")

    @app.exception_handler(Conflict)
    async def conflict(_: Request, error: Conflict) -> JSONResponse:
        return JSONResponse({"detail": str(error)}, 409)

    @app.exception_handler(EmbeddingsUnavailable)
    async def no_embeddings(_: Request, error: EmbeddingsUnavailable) -> JSONResponse:
        log.warning("Could not embed", extra={"reason": str(error)})
        headers = {"retry-after": str(error.retry_after)}
        return JSONResponse({"detail": "The embedding model is not available"}, 503, headers)

    @app.exception_handler(RequestValidationError)
    async def invalid(_: Request, error: RequestValidationError) -> JSONResponse:
        # Where, but not what: the input can be someone's text.
        places = [".".join(map(str, one["loc"])) for one in error.errors()]
        return JSONResponse({"detail": f"Invalid: {', '.join(places)}"}, 422)
