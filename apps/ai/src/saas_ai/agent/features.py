"""Ways to use the assistant, and what each may take."""

from dataclasses import dataclass
from typing import Literal

type Feature = Literal[
    "chat",
    "search",
    "task_generation",
    "planning",
    "prioritization",
    "delay_analysis",
    "progress_report",
    "summary",
    "next_actions",
]
type Effort = Literal["low", "medium", "high"]


@dataclass(frozen=True)
class Rules:
    title: str
    effort: Effort
    # Calls of the model in one run. Each can hold several tool calls.
    max_steps: int
    max_output_tokens: int
    # Facts that the core counts beforehand. With them the answer is a report of a fixed form, in one call.
    facts: Literal["project_facts", "my_facts"] | None = None


FEATURES: dict[Feature, Rules] = {
    "chat": Rules("Conversation", "medium", 20, 16_000),
    "search": Rules("Question", "low", 8, 8_000),
    "task_generation": Rules("Tasks from a description", "medium", 12, 32_000),
    "planning": Rules("Project plan", "medium", 15, 32_000),
    "prioritization": Rules("Priorities", "medium", 2, 12_000, "project_facts"),
    "delay_analysis": Rules("Delays", "medium", 2, 12_000, "project_facts"),
    "progress_report": Rules("Progress report", "low", 2, 12_000, "project_facts"),
    "summary": Rules("Meeting summary", "low", 2, 16_000),
    "next_actions": Rules("What to do next", "low", 2, 8_000, "my_facts"),
}
