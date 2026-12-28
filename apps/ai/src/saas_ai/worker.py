"""Starts the worker, which does what the assistant is asked for: python -m saas_ai.worker"""

import asyncio
import logging
import os
import signal
import socket
from pathlib import Path

import httpx2
import psycopg
import psycopg_pool
from openai import AsyncOpenAI

from .agent.loop import LEASE_SECONDS, Agent
from .agent.model import Model
from .config import Settings, load_settings
from .core import Core
from .knowledge.embeddings import Embeddings
from .knowledge.index import Index
from .platform.breaker import Breaker
from .platform.database import Database
from .platform.logs import set_up_logs
from .platform.telemetry import set_up_telemetry
from .runs import Lease, Runs

_POLL_SECONDS = 0.5
_GRACE_SECONDS = 20
# Written in every turn. The health check of the container looks at its age.
ALIVE = Path("/tmp/worker-alive")  # noqa: S108 - no secret, and the container has no other users

log = logging.getLogger(__name__)


class Worker:
    def __init__(self, database: Database, agent: Agent, breaker: Breaker, settings: Settings) -> None:
        self._database = database
        self._agent = agent
        self._breaker = breaker
        self._at_once = settings.ai_worker_concurrency
        self._per_org = settings.ai_runs_per_organization
        self._name = f"{socket.gethostname()}-{os.getpid()}"
        self._tasks: set[asyncio.Task[None]] = set()

    async def run(self, stop: asyncio.Event) -> None:
        stopping = asyncio.create_task(stop.wait())
        while not stop.is_set():
            ALIVE.touch()  # noqa: ASYNC240 - in memory
            await self._take()
            await asyncio.wait({stopping}, timeout=_POLL_SECONDS)
        log.info("Stopping", extra={"runs": len(self._tasks)})
        if self._tasks:
            # What is nearly done is finished. The rest goes back to the queue.
            _, late = await asyncio.wait(self._tasks, timeout=_GRACE_SECONDS)
            for task in late:
                task.cancel()
            await asyncio.gather(*late, return_exceptions=True)

    async def _take(self) -> None:
        free = self._at_once - len(self._tasks)
        # With the model out of reach, runs keep their place in the queue and lose no attempt.
        if free <= 0 or self._breaker.is_open:
            return
        try:
            claimed = await self._database.claim(
                self._name, limit=free, lease_seconds=LEASE_SECONDS, per_org=self._per_org
            )
        except (psycopg.Error, psycopg_pool.PoolTimeout) as error:
            log.warning("Cannot look for work", extra={"reason": type(error).__name__})
            return
        for row in claimed:
            lease = Lease(row["org_id"], row["run_id"], self._name)
            task = asyncio.create_task(self._agent.work(lease))
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)


async def serve(settings: Settings, stop: asyncio.Event) -> None:
    database = Database(settings.database_url_ai.get_secret_value(), settings.database_pool_size)
    client = httpx2.AsyncClient()
    openai = AsyncOpenAI(
        api_key=settings.openai_api_key.get_secret_value(), base_url=settings.openai_base_url
    )
    breaker = Breaker()
    agent = Agent(
        runs=Runs(database, settings.ai_model),
        core=Core(settings.core_url, settings.ai_service_secrets[0].get_secret_value(), client),
        model=Model(openai, settings.ai_model),
        index=Index(database, Embeddings(openai, settings.embedding_model)),
        breaker=breaker,
    )
    await database.open()
    try:
        await Worker(database, agent, breaker, settings).run(stop)
    finally:
        await client.aclose()
        await openai.close()
        await database.close()


async def _serve_until_told() -> None:
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for name in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(name, stop.set)
    await serve(load_settings(), stop)


def main() -> None:
    settings = load_settings()
    set_up_logs("ai-worker", settings.log_level)
    set_up_telemetry("ai-worker", settings.otel_exporter_otlp_endpoint)
    asyncio.run(_serve_until_told())


if __name__ == "__main__":
    main()
