"""What people see of their conversations, and the notes that the assistant reads for a whole organization."""

import base64
import binascii
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from psycopg.rows import DictRow

from .platform.database import Database, every, one
from .runs import Conflict, NotFound

MAX_PREFERENCES = 20
_FIELDS = "id, title, project_id, created_at, updated_at"


class InvalidCursor(Exception):
    pass


class Conversations:
    def __init__(self, database: Database) -> None:
        self._database = database

    async def page(self, org_id: UUID, user_id: UUID, *, limit: int, cursor: str | None) -> dict[str, Any]:
        """The last used first."""
        before = _read_cursor(cursor) if cursor else (datetime.max.replace(tzinfo=UTC), user_id)
        async with self._database.tenant(org_id) as connection:
            rows = await every(
                connection,
                f"""select {_FIELDS} from ai.conversations
                where user_id = %s and deleted_at is null and (updated_at, id) < (%s, %s)
                order by updated_at desc, id desc limit %s""",  # noqa: S608 - a constant
                [user_id, *before, limit + 1],
            )
        page = rows[:limit]
        more = len(rows) > limit
        return {"data": [_describe(row) for row in page], "nextCursor": _cursor(page[-1]) if more else None}

    async def read(self, org_id: UUID, user_id: UUID, conversation_id: UUID) -> dict[str, Any]:
        async with self._database.tenant(org_id) as connection:
            conversation = await one(
                connection,
                f"""select {_FIELDS} from ai.conversations
                where id = %s and user_id = %s and deleted_at is null""",  # noqa: S608 - a constant
                [conversation_id, user_id],
            )
            if not conversation:
                raise NotFound
            runs = await every(
                connection,
                """select r.*, (
                    select coalesce(jsonb_agg(jsonb_build_object('tool', s.tool_name,
                      'outcome', coalesce(s.tool_outcome, 'ok')) order by s.seq), '[]')
                    from ai.run_steps s where s.org_id = r.org_id and s.run_id = r.id) as steps
                from ai.runs r where r.conversation_id = %s order by r.created_at, r.id""",
                [conversation_id],
            )
        return _describe(conversation) | {"runs": [_describe_run(run) for run in runs]}

    async def delete(self, org_id: UUID, user_id: UUID, conversation_id: UUID) -> None:
        """Out of sight at once. The maintenance of the database removes it some weeks later."""
        async with self._database.tenant(org_id) as connection:
            deleted = await one(
                connection,
                """update ai.conversations set deleted_at = now()
                where id = %s and user_id = %s and deleted_at is null returning id""",
                [conversation_id, user_id],
            )
            if not deleted:
                raise NotFound


class Preferences:
    def __init__(self, database: Database) -> None:
        self._database = database

    async def all(self, org_id: UUID) -> list[dict[str, Any]]:
        async with self._database.tenant(org_id) as connection:
            rows = await every(
                connection, "select id, content, created_at from ai.preferences order by created_at, id", []
            )
        return [_preference(row) for row in rows]

    async def add(self, org_id: UUID, user_id: UUID, content: str) -> dict[str, Any]:
        # Every one of them is read before every answer.
        if len(await self.all(org_id)) >= MAX_PREFERENCES:
            raise Conflict(f"There can be {MAX_PREFERENCES} notes at most")
        return await self._write(
            org_id,
            """insert into ai.preferences (org_id, created_by, content) values (%s, %s, %s)
            returning id, content, created_at""",
            [org_id, user_id, content],
        )

    async def change(self, org_id: UUID, preference_id: UUID, content: str) -> dict[str, Any]:
        return await self._write(
            org_id,
            "update ai.preferences set content = %s where id = %s returning id, content, created_at",
            [content, preference_id],
        )

    async def remove(self, org_id: UUID, preference_id: UUID) -> None:
        query = "delete from ai.preferences where id = %s returning id, content, created_at"
        await self._write(org_id, query, [preference_id])

    async def _write(self, org_id: UUID, query: str, values: list[Any]) -> dict[str, Any]:
        async with self._database.tenant(org_id) as connection:
            row = await one(connection, query, values)
        if not row:
            raise NotFound
        return _preference(row)


def _describe(row: DictRow) -> dict[str, Any]:
    return {
        "id": row["id"],
        "title": row["title"],
        "projectId": row["project_id"],
        "createdAt": _time(row["created_at"]),
        "updatedAt": _time(row["updated_at"]),
    }


def _describe_run(row: DictRow) -> dict[str, Any]:
    return {
        "id": row["id"],
        "feature": row["feature"],
        "status": row["status"],
        "projectId": row["project_id"],
        "question": row["input"].get("text") or "",
        "steps": row["steps"],
        "draft": row["draft"],
        "answer": row["output"],
        "errorCode": row["error_code"],
        "costMicros": row["cost_micros"],
        "createdAt": _time(row["created_at"]),
        "finishedAt": _time(row["finished_at"]) if row["finished_at"] else None,
    }


def _preference(row: DictRow) -> dict[str, Any]:
    return {"id": row["id"], "content": row["content"], "createdAt": _time(row["created_at"])}


def _time(value: datetime) -> str:
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _cursor(row: DictRow) -> str:
    return base64.urlsafe_b64encode(f"{_time(row['updated_at'])} {row['id']}".encode()).decode()


def _read_cursor(cursor: str) -> tuple[datetime, UUID]:
    try:
        when, name = base64.urlsafe_b64decode(cursor).decode().split(" ")
        return datetime.fromisoformat(when), UUID(name)
    except (binascii.Error, ValueError) as error:
        raise InvalidCursor from error
