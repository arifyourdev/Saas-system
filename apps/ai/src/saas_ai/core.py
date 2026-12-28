"""The core API: the only way to projects and tasks, and the one that says what a run may do."""

from dataclasses import dataclass
from typing import Any, Literal
from uuid import UUID

import httpx2
from opentelemetry import propagate
from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

type ToolOutcome = Literal["ok", "denied", "invalid", "error"]


class Wire(BaseModel):
    """Written in camelCase on the way between our services."""

    model_config = ConfigDict(alias_generator=to_camel, validate_by_name=True, validate_by_alias=True)


class Grant(Wire):
    """What the core says when a run begins or goes on."""

    token: str
    expires_in_seconds: int
    today: str
    weekday: str
    timezone: str
    organization: str
    person: str


class AccessLost(Exception):
    """The person can no longer do this, or the run is not known there."""


class RunIsOver(Exception):
    """Someone cancelled it, or the core gave it up."""


class CoreUnavailable(Exception):
    """No useful answer. Worth another attempt later."""


@dataclass(frozen=True)
class ToolAnswer:
    outcome: ToolOutcome
    body: Any


class Core:
    def __init__(self, url: str, secret: str, client: httpx2.AsyncClient) -> None:
        self._url = f"{url}/internal/ai"
        self._secret = secret
        self._client = client

    async def renew(self, org_id: UUID, run_id: UUID) -> Grant:
        response = await self._call("POST", f"orgs/{org_id}/runs/{run_id}/token", self._secret, {})
        if response.status_code == httpx2.codes.CONFLICT:
            raise RunIsOver
        if response.status_code in {httpx2.codes.FORBIDDEN, httpx2.codes.NOT_FOUND}:
            raise AccessLost
        if response.status_code != httpx2.codes.OK:
            raise CoreUnavailable(f"The core answered {response.status_code} for a token")
        return Grant.model_validate(response.json())

    async def report(self, org_id: UUID, run_id: UUID, state: dict[str, Any]) -> None:
        response = await self._call("PUT", f"orgs/{org_id}/runs/{run_id}/state", self._secret, state)
        if response.status_code not in {httpx2.codes.OK, httpx2.codes.NOT_FOUND}:
            raise CoreUnavailable(f"The core answered {response.status_code} for a report")

    async def tool(self, token: str, path: str, arguments: dict[str, Any]) -> ToolAnswer:
        """Runs one tool with the rights of the person. A refusal is an answer that the model can read."""
        response = await self._call("POST", f"tools/{path}", token, arguments)
        status = response.status_code
        if status == httpx2.codes.OK:
            return ToolAnswer("ok", response.json())
        if status == httpx2.codes.UNAUTHORIZED:
            raise AccessLost
        if status >= httpx2.codes.INTERNAL_SERVER_ERROR or status == httpx2.codes.TOO_MANY_REQUESTS:
            raise CoreUnavailable(f"The core answered {status} for {path}")
        problem = response.json()
        outcome: ToolOutcome = "denied" if status == httpx2.codes.FORBIDDEN else "invalid"
        # Only what helps to do better. The rest of the format is for programs.
        body = {key: problem[key] for key in ("title", "detail", "errors") if problem.get(key)}
        return ToolAnswer(outcome, body)

    async def _call(self, method: str, path: str, token: str, body: dict[str, Any]) -> httpx2.Response:
        headers = {"authorization": f"Bearer {token}"}
        propagate.inject(headers)
        try:
            return await self._client.request(
                method, f"{self._url}/{path}", json=body, headers=headers, timeout=15
            )
        except httpx2.HTTPError as error:
            raise CoreUnavailable(f"The core could not be reached: {type(error).__name__}") from error
