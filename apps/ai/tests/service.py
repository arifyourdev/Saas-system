"""The whole service in one process, as the core sees it, together with what it talks to."""

import asyncio
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid4

import httpx2
from openai import AsyncOpenAI
from pydantic import SecretStr

from saas_ai.config import Settings
from saas_ai.conversations import Conversations, Preferences
from saas_ai.http.app import create_app
from saas_ai.knowledge.embeddings import Embeddings
from saas_ai.knowledge.index import Index
from saas_ai.platform.database import Database, every
from saas_ai.runs import Lease, Runs

from .fake_core import SECRET, FakeCore
from .imitation import Imitation, serve

DATABASE_URL = os.environ.get("DATABASE_URL_AI", "postgres://app_ai:local-ai@127.0.0.1:64321/saas")


@dataclass
class Service:
    """The whole service, as the core sees it, and what it talks to."""

    http: httpx2.AsyncClient
    core: FakeCore
    outside: Imitation
    database: Database
    settings: Settings
    openai: AsyncOpenAI
    asked: list[str] = field(default_factory=list)

    async def call(self, method: str, path: str, *, status: int = 200, **more: Any) -> Any:
        response = await self.http.request(method, f"/v1/orgs/{path}", **more)
        assert response.status_code == status, response.text
        return response.json() if response.content else None

    async def ask(self, org: UUID, feature: str, words: str | None = None, **more: Any) -> dict[str, Any]:
        """Starts a run. Returns its IDs."""
        user, conversation = more.pop("user", uuid4()), more.pop("conversation", None)
        run = more.pop("run", uuid4())
        body = {
            "userId": str(user),
            "conversationId": str(conversation or uuid4()),
            "isNew": conversation is None,
            "projectId": str(uuid4()) if feature not in {"chat", "search", "next_actions"} else None,
            "feature": feature,
            "input": {"text": words, "days": more.pop("days", None)},
            "maxCostMicros": more.pop("max_cost", 1_000_000),
        } | more.pop("body", {})
        self.asked.append(f"{org}/runs/{run}")
        await self.call("PUT", f"{org}/runs/{run}", json=body, **more)
        return {"org": org, "user": user, "conversation": UUID(body["conversationId"]), "run": run}

    async def read(self, ids: dict[str, Any]) -> dict[str, Any]:
        """The run as the person sees it."""
        path = f"{ids['org']}/users/{ids['user']}/conversations/{ids['conversation']}"
        conversation = await self.call("GET", path)
        [run] = [run for run in conversation["runs"] if run["id"] == str(ids["run"])]
        found: dict[str, Any] = run
        return found

    async def until(self, ids: dict[str, Any], *statuses: str, seconds: float = 15) -> dict[str, Any]:
        """Waits until the run is in one of these states, or over."""
        wanted = set(statuses) or {"succeeded", "failed", "cancelled", "awaiting_approval"}
        async with asyncio.timeout(seconds):
            while (run := await self.read(ids))["status"] not in wanted:
                await asyncio.sleep(0.05)
        return run

    async def rows(self, org: UUID, query: str, *values: Any) -> list[dict[str, Any]]:
        async with self.database.tenant(org) as connection:
            return await every(connection, query, list(values))


@asynccontextmanager
async def running(core: FakeCore, *, key: str | None = None) -> AsyncIterator[Service]:
    """Without a key, an imitation takes the place of OpenAI."""
    outside = Imitation()
    core.reset()
    core_server, core_task, core_url = await serve(core.app())
    outside_server, outside_task, outside_url = await serve(outside.app())
    settings = Settings(
        database_url_ai=SecretStr(DATABASE_URL),
        core_url=core_url,
        ai_service_secrets=(SecretStr(SECRET), SecretStr(SECRET[::-1])),
        openai_api_key=SecretStr(key or "test"),
        openai_base_url=None if key else f"{outside_url}/v1",
    )
    if not key:
        # The tests know the prices of this one by heart, whichever the product uses.
        settings = settings.model_copy(update={"ai_model": "gpt-6.2-sol"})
    database = Database(DATABASE_URL, 10)
    await database.open()
    openai = AsyncOpenAI(api_key=key or "test", base_url=settings.openai_base_url)
    app = create_app(
        database=database,
        runs=Runs(database, settings.ai_model),
        conversations=Conversations(database),
        preferences=Preferences(database),
        index=Index(database, Embeddings(openai, settings.embedding_model)),
        secrets=settings.ai_service_secrets,
    )
    # What an interrupted test session left in the queue would be done now, with the answers for other tests.
    runs = Runs(database, settings.ai_model)
    for row in await database.claim("tests", limit=1000, lease_seconds=60, per_org=1000):
        await runs.finish(Lease(row["org_id"], row["run_id"], "tests"), "cancelled")
    async with httpx2.AsyncClient(
        transport=httpx2.ASGITransport(app),
        base_url="http://ai",
        headers={"authorization": f"Bearer {SECRET}"},
    ) as http:
        yield Service(http, core, outside, database, settings, openai)
    await openai.close()
    await database.close()
    for server, task in ((core_server, core_task), (outside_server, outside_task)):
        server.should_exit = True
        await task
