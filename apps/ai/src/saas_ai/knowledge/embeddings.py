"""Turns text into vectors, with the API of OpenAI."""

import asyncio
from itertools import batched
from typing import Literal

from openai import APIError, APIStatusError, AsyncOpenAI

from ..platform import telemetry

DIMENSIONS = 1024
_BATCH = 100


class EmbeddingsUnavailable(Exception):
    def __init__(self, reason: str, retry_after: int = 30) -> None:
        super().__init__(reason)
        self.retry_after = retry_after


class Embeddings:
    def __init__(self, client: AsyncOpenAI, model: str) -> None:
        self._client = client
        self.model = model

    async def of_texts(self, texts: list[str]) -> list[list[float]]:
        vectors: list[list[float]] = []
        for batch in batched(texts, _BATCH, strict=False):
            vectors += await self._embed(list(batch), "document", seconds=30)
        return vectors

    async def of_query(self, text: str) -> list[float]:
        """Someone waits for this, so it gives up sooner."""
        [vector] = await self._embed([text], "query", seconds=5)
        return vector

    async def _embed(
        self, texts: list[str], kind: Literal["document", "query"], *, seconds: float
    ) -> list[list[float]]:
        """`seconds` is for everything. The library tries again by itself, and can be told to wait for minutes."""
        try:
            async with asyncio.timeout(seconds):
                answer = await self._client.embeddings.create(
                    model=self.model, input=texts, dimensions=DIMENSIONS, encoding_format="float"
                )
        except TimeoutError as error:
            raise EmbeddingsUnavailable("The embedding API is too slow") from error
        except APIStatusError as error:
            wait = error.response.headers.get("retry-after", "")
            reason = f"The embedding API answered {error.status_code} {error.code or ''}".strip()
            raise EmbeddingsUnavailable(reason, int(wait) if wait.isdecimal() else 30) from error
        except APIError as error:
            raise EmbeddingsUnavailable(type(error).__name__) from error
        telemetry.embedding_tokens.add(answer.usage.total_tokens, {"kind": kind})
        return [one.embedding for one in sorted(answer.data, key=lambda one: one.index)]
