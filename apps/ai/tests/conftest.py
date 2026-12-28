"""
Tests use a real PostgreSQL behind a real PgBouncer, with the role that the service has. Each one makes up its own
organization, so they do not get in each other's way.
"""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from uuid import UUID, uuid4

import pytest

from saas_ai.worker import serve as serve_worker

from .fake_core import FakeCore
from .service import Service, running


@pytest.fixture(scope="session")
async def service() -> AsyncIterator[Service]:
    async with running(FakeCore()) as service:
        yield service


@pytest.fixture(autouse=True)
async def _clean(service: Service) -> AsyncIterator[None]:
    service.core.reset()
    service.outside.embeddings.texts = []
    service.outside.embeddings.failures = []
    service.outside.embeddings.retry_after = "0"
    yield
    # Otherwise the worker of the next test would find them.
    for run in service.asked:
        await service.http.post(f"/v1/orgs/{run}/cancel")
    service.asked = []


@pytest.fixture
async def worker(service: Service) -> AsyncIterator[Callable[[], Awaitable[None]]]:
    """A running worker. Calling it stops the worker in the way that a deployment does."""
    stop = asyncio.Event()
    task = asyncio.create_task(serve_worker(service.settings, stop))

    async def stop_it() -> None:
        stop.set()
        await task

    yield stop_it
    if not stop.is_set():
        await stop_it()


@pytest.fixture
def org() -> UUID:
    return uuid4()
