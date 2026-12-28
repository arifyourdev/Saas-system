"""Stands in for the core. Its own tests show that it only answers what a person may see."""

from dataclasses import dataclass, field
from typing import Any
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

Json = dict[str, Any]
SECRET = "test-secret-that-is-long-enough-for-both"


def task(key: str, title: str, **more: Any) -> Json:
    return {"key": key, "title": title, "status": "To do", "priority": "none"} | more


FACTS: Json = {
    "today": "2026-12-28",
    "project": {"key": "WEB", "name": "Website"},
    "counts": {"open": 3, "overdue": 1},
    "lastDays": {"days": 7, "created": 4, "done": 2, "createdInPeriodBefore": 1, "doneInPeriodBefore": 5},
    "done": [{"key": "WEB-1", "title": "Set up", "doneOn": "2026-12-22"}],
    "openTasks": [
        task("WEB-2", "Checkout *fails*", dueDate="2026-12-20", daysLate=8, blockedBy=["API-7"]),
        task("WEB-3", "Write the help", priority="high"),
        task("WEB-4", "New logo", priority="low"),
    ],
}
PROJECT = {"key": "WEB", "name": "Website", "status": "active", "openTasks": 3}


@dataclass
class FakeCore:
    tools: dict[str, tuple[int, Any]] = field(default_factory=dict)
    calls: list[tuple[str, Json]] = field(default_factory=list)
    reports: dict[str, list[Json]] = field(default_factory=dict)
    # Answers to requests for a token, before it works again.
    refusals: list[int] = field(default_factory=list)
    renewals: int = 0
    # Seconds that a token is good for.
    lasts: int = 300
    # The same call always gets the same proposal.
    proposals: dict[str, str] = field(default_factory=dict)

    def reset(self) -> None:
        self.calls = []
        self.refusals = []
        self.renewals = 0
        self.lasts = 300
        self.tools = {
            "list_projects": (200, {"projects": [PROJECT], "more": False}),
            "get_project": (200, {"project": PROJECT, "milestones": [], "people": []}),
            "search_tasks": (200, {"tasks": FACTS["openTasks"], "found": 3}),
            "project_facts": (200, FACTS),
            "my_facts": (200, {"yourOpenTasks": FACTS["openTasks"], "importantTasksWithoutAssignee": []}),
            "search_knowledge/scope": (200, {"projectIds": []}),
            "search_knowledge/sources": (200, {"sources": []}),
        }

    def called(self, name: str) -> list[Json]:
        return [arguments for tool, arguments in self.calls if tool == name]

    def answer(self, _: str, name: str, arguments: Json) -> tuple[int, Any]:
        """What a tool answers in a run."""
        if name in self.tools:
            status, body = self.tools[name]
            return body(arguments) if callable(body) else (status, body)
        if name.startswith("propose_"):
            return 200, {"proposalId": self.proposals.setdefault(arguments["callId"], str(uuid4()))}
        return 403, {"title": "Not allowed"}

    def app(self) -> FastAPI:
        app = FastAPI()

        @app.post("/internal/ai/orgs/{org}/runs/{run}/token")
        async def token(request: Request, org: str, run: str) -> Any:
            assert request.headers["authorization"] == f"Bearer {SECRET}"
            if self.refusals:
                return JSONResponse({}, self.refusals.pop(0))
            self.renewals += 1
            return {
                "token": f"token-of-{run}",
                "expiresInSeconds": self.lasts,
                "today": "2026-12-28",
                "weekday": "Monday",
                "timezone": "Europe/Berlin",
                "organization": "Acme",
                "person": "Ada Lovelace",
            }

        @app.put("/internal/ai/orgs/{org}/runs/{run}/state")
        async def state(request: Request, org: str, run: str) -> Any:
            assert request.headers["authorization"] == f"Bearer {SECRET}"
            self.reports.setdefault(run, []).append(await request.json())
            return {}

        @app.post("/internal/ai/tools/{name:path}")
        async def tool(request: Request, name: str) -> Any:
            before, _, run = request.headers["authorization"].partition("Bearer token-of-")
            assert run
            assert not before
            arguments = await request.json()
            self.calls.append((name, arguments))
            status, body = self.answer(run, name, arguments)
            return JSONResponse(body, status)

        return app
