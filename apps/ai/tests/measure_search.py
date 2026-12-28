"""
How long a search takes in organizations of different sizes: the real query, with made-up texts and vectors that form
clusters as those of real texts do. Start it against a database for tests, never against one with data of people:

    DATABASE_URL_AI=... python -m tests.measure_search 1000 10000 50000
"""

import asyncio
import os
import random
import statistics
import sys
import time
from typing import Any, cast
from uuid import UUID, uuid4

from saas_ai.knowledge.embeddings import DIMENSIONS, Embeddings
from saas_ai.knowledge.index import Index
from saas_ai.platform.database import Database

MODEL = "measured"
_TOPICS = 200
_PROJECTS = 20
_QUERIES = 25
_WORDS = [
    f"{a}{b}{c}" for a in "bdfgklmnprst" for b in ("a", "e", "io", "u") for c in ("lt", "nder", "p", "rm")
]

type Vector = list[float]


class Made:
    """In place of the embedding model: a question is near the texts of one topic."""

    model = MODEL

    def __init__(self) -> None:
        self.topics = [_vector() for _ in range(_TOPICS)]

    async def of_query(self, _: str) -> Vector:
        topic = random.choice(self.topics)  # noqa: S311 - nothing here is secret
        return [one + 0.8 * other for one, other in zip(topic, _vector(), strict=True)]


def _vector() -> Vector:
    return [round(random.gauss(0, 1), 3) for _ in range(DIMENSIONS)]


def _text(length: int) -> str:
    # A few words are in most texts, and most words are in few.
    return " ".join(_WORDS[int(len(_WORDS) * random.random() ** 3)] for _ in range(length))  # noqa: S311


async def fill(database: Database, org_id: UUID, projects: list[UUID], size: int, made: Made) -> None:
    noise, texts = [_vector() for _ in range(1_000)], [_text(140) for _ in range(2_000)]
    # In portions, because the database stops whatever takes longer than a few seconds.
    for first in range(1, size + 1, 5_000):
        last = min(first + 4_999, size)
        async with database.tenant(org_id) as connection:
            await connection.execute(
                """insert into ai.chunks (org_id, project_id, source_type, source_id, source_version, seq, content,
                embedding_model, embedding)
            select %s, projects.id, 'task', gen_random_uuid(), 1, 1, texts.content || ' ' || n, %s,
                topics.v operator(extensions.+) noise.v
            from generate_series(%s::int, %s::int) n
            join unnest(%s::uuid[]) with ordinality projects(id, at) on projects.at = 1 + n %% %s
            join unnest(%s::text[]) with ordinality texts(content, at) on texts.at = 1 + n %% 2000
            join unnest(%s::text[]::extensions.halfvec[]) with ordinality topics(v, at) on topics.at = 1 + n %% %s
            join unnest(%s::text[]::extensions.halfvec[]) with ordinality noise(v, at)
                on noise.at = 1 + (n / %s + n) %% 1000""",
                [
                    *(org_id, MODEL, first, last, projects, len(projects), texts),
                    *([str(v) for v in made.topics], _TOPICS, [str(v) for v in noise], _TOPICS),
                ],
            )


async def main(sizes: list[int]) -> None:
    random.seed(1)
    database = Database(os.environ["DATABASE_URL_AI"], 2)
    await database.open()
    made = Made()
    index = Index(database, cast("Embeddings", made))
    print("| Pieces | Median | Slowest of 25 |\n| --- | --- | --- |")
    for size in sizes:
        org_id, projects = uuid4(), [uuid4() for _ in range(_PROJECTS)]
        try:
            await fill(database, org_id, projects, size, made)
            times: list[float] = []
            for _ in range(_QUERIES + 3):
                query: Any = _text(8)
                began = time.perf_counter()
                await index.search(org_id, projects, query)
                times.append((time.perf_counter() - began) * 1000)
            # The first few only fill the memory of the database.
            print(
                f"| {size:,} | {statistics.median(times[3:]):.0f} ms | {max(times[3:]):.0f} ms |", flush=True
            )
        finally:
            if "--keep" in sys.argv:
                print(f"Kept: {org_id}")
            else:
                await index.forget_organization(org_id)
    await database.close()


if __name__ == "__main__":
    asyncio.run(main([int(one) for one in sys.argv[1:] if one.isdigit()] or [1_000, 10_000, 50_000]))
