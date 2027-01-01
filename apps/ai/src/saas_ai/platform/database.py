"""Access to the ai schema. Row-level security shows one organization at a time, and nothing without one."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any
from uuid import UUID

from psycopg import AsyncConnection
from psycopg.rows import DictRow, dict_row
from psycopg_pool import AsyncConnectionPool

type Connection = AsyncConnection[DictRow]


class Database:
    def __init__(self, url: str, size: int) -> None:
        self._pool: AsyncConnectionPool[Connection] = AsyncConnectionPool(
            url,
            kwargs={
                "row_factory": dict_row,
                "autocommit": True,
                # PgBouncer can give each transaction another connection, so nothing may be prepared on one.
                "prepare_threshold": None,
                # A computer that disappears does not close its connections. Without these limits, whoever waits for
                # an answer would do so for a quarter of an hour.
                "keepalives_idle": 10,
                "keepalives_interval": 3,
                "keepalives_count": 3,
                "tcp_user_timeout": 20_000,
            },
            min_size=1,
            max_size=size,
            timeout=5,
            open=False,
        )

    async def open(self) -> None:
        # Not waiting: with the database down the process still starts, and says that it is not ready.
        await self._pool.open(wait=False)

    async def close(self) -> None:
        await self._pool.close()

    @asynccontextmanager
    async def tenant(self, org_id: UUID) -> AsyncIterator[Connection]:
        """One transaction that sees only this organization."""
        async with self._pool.connection() as connection, connection.transaction():
            await connection.execute("select set_config('app.org_id', %s, true)", [str(org_id)])
            yield connection

    async def claim(self, worker: str, *, limit: int, lease_seconds: int, per_org: int) -> list[DictRow]:
        """The only query across organizations. A database function decides what it returns."""
        async with self._pool.connection() as connection, connection.transaction():
            cursor = await connection.execute(
                "select org_id, run_id from app.claim_ai_runs(%s, %s, make_interval(secs => %s), %s)",
                [worker, limit, lease_seconds, per_org],
            )
            return await cursor.fetchall()

    async def ping(self) -> None:
        async with self._pool.connection(timeout=2) as connection:
            await connection.execute("select 1")


async def one(connection: Connection, query: str, values: list[Any]) -> DictRow | None:
    return await (await connection.execute(query, values)).fetchone()


async def every(connection: Connection, query: str, values: list[Any]) -> list[DictRow]:
    return await (await connection.execute(query, values)).fetchall()
