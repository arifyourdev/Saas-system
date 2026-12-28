"""
The search index: pieces of text with their vectors. It is a copy of what the core has, and can be a little behind.
Therefore it only finds candidates. What may be shown is asked of the core again, each time.
"""

import logging
from collections import Counter
from dataclasses import dataclass
from uuid import UUID

from ..platform.database import Database, every
from .chunking import pieces_of
from .embeddings import Embeddings, EmbeddingsUnavailable

log = logging.getLogger(__name__)

_CANDIDATES = 40
_RESULTS = 12
_PER_SOURCE = 3
_VECTOR = "%s::text::extensions.halfvec(1024)"


@dataclass(frozen=True)
class Source:
    type: str
    id: UUID
    project_id: UUID
    # The task that a comment or file belongs to.
    parent_id: UUID | None
    title: str


@dataclass(frozen=True)
class Passage:
    type: str
    id: UUID
    text: str


class Index:
    def __init__(self, database: Database, embeddings: Embeddings) -> None:
        self._database = database
        self._embeddings = embeddings

    async def put(self, org_id: UUID, source: Source, version: int, text: str) -> None:
        """Replaces what was there for this source."""
        pieces = pieces_of(source.title, text)
        model = self._embeddings.model
        async with self._database.tenant(org_id) as connection:
            before = await every(
                connection,
                """select content, project_id, parent_id, embedding::text as vector from ai.chunks
                where source_type = %s and source_id = %s and embedding_model = %s order by seq""",
                [source.type, source.id, model],
            )
        # Many events change nothing that can be searched, such as a new status.
        there = [(row["content"], row["project_id"], row["parent_id"]) for row in before]
        if there == [(piece, source.project_id, source.parent_id) for piece in pieces]:
            return
        # Vectors cost money and time, so they are kept for pieces that stay the same.
        vectors: dict[str, str] = {row["content"]: row["vector"] for row in before}
        missing = list(dict.fromkeys(piece for piece in pieces if piece not in vectors))
        for piece, vector in zip(missing, await self._embeddings.of_texts(missing), strict=True):
            vectors[piece] = str(vector)

        async with self._database.tenant(org_id) as connection:
            # Two writers of one source take turns. The core sends it again if the older text came last.
            await connection.execute(
                "select pg_advisory_xact_lock(hashtextextended(%s, 0))", [str(source.id)]
            )
            await connection.execute(
                "delete from ai.chunks where source_type = %s and source_id = %s", [source.type, source.id]
            )
            await connection.cursor().executemany(
                f"""insert into ai.chunks (org_id, project_id, parent_id, source_type, source_id, source_version,
                    seq, content, embedding_model, embedding)
                values (%s, %s, %s, %s, %s, %s, %s, %s, %s, {_VECTOR})""",  # noqa: S608 - a constant
                [
                    [
                        *(org_id, source.project_id, source.parent_id, source.type, source.id, version),
                        *(seq, piece, model, vectors[piece]),
                    ]
                    for seq, piece in enumerate(pieces, 1)
                ],
            )

    async def forget(self, org_id: UUID, source_type: str, source_id: UUID) -> None:
        """With everything that belongs to it, such as the comments on a task."""
        async with self._database.tenant(org_id) as connection:
            await connection.execute(
                "delete from ai.chunks where (source_type = %s and source_id = %s) or parent_id = %s",
                [source_type, source_id, source_id],
            )

    async def forget_project(self, org_id: UUID, project_id: UUID) -> None:
        async with self._database.tenant(org_id) as connection:
            await connection.execute("delete from ai.chunks where project_id = %s", [project_id])

    async def forget_organization(self, org_id: UUID) -> None:
        async with self._database.tenant(org_id) as connection:
            await connection.execute("delete from ai.chunks where org_id = %s", [org_id])

    async def search(self, org_id: UUID, project_ids: list[UUID], query: str) -> list[Passage]:
        """
        By meaning and by words, because each finds what the other misses: "customers cannot pay" and "error 0x80".
        A passage that both find comes first (reciprocal rank fusion).
        """
        if not project_ids:
            return []
        try:
            vector: str | None = str(await self._embeddings.of_query(query))
        except EmbeddingsUnavailable as error:
            # Words alone still find a lot.
            log.warning("Searching without vectors", extra={"reason": str(error)})
            vector = None
        async with self._database.tenant(org_id) as connection:
            rows = await every(
                connection,
                f"""
                with near as (
                  select id, embedding operator(extensions.<=>) {_VECTOR} as distance from ai.chunks
                  where %s and project_id = any(%s) and embedding_model = %s
                  order by distance limit {_CANDIDATES}
                ), named as (
                  select c.id, ts_rank(c.search, words) as rank from ai.chunks c,
                    -- Any of the words. Asking for all of them would find nothing for most questions.
                    cast(replace(plainto_tsquery('english', %s)::text, '&', '|') as tsquery) as words
                  where c.project_id = any(%s) and c.search @@ words
                  order by rank desc, c.id limit {_CANDIDATES}
                ), ranked as (
                  select id, row_number() over (order by distance, id) as place from near
                  union all
                  select id, row_number() over (order by rank desc, id) from named
                )
                select c.source_type, c.source_id, c.content
                from (select id, sum(1.0 / (60 + place)) as score from ranked group by id) best
                join ai.chunks c on c.id = best.id
                order by best.score desc, c.id""",  # noqa: S608 - constants
                [vector, vector is not None, project_ids, self._embeddings.model, query, project_ids],
            )
        # One long file could otherwise fill the whole answer.
        seen: Counter[UUID] = Counter()
        passages: list[Passage] = []
        for row in rows:
            seen[row["source_id"]] += 1
            if seen[row["source_id"]] <= _PER_SOURCE:
                passages.append(Passage(row["source_type"], row["source_id"], row["content"]))
        return passages[:_RESULTS]
