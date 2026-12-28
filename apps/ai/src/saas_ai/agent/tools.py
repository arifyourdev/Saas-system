"""The tools that the model is told about. The core decides about every call; this only describes and checks form."""

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from pydantic.alias_generators import to_camel

type Priority = Literal["none", "low", "medium", "high", "urgent"]
type Date = Annotated[str, Field(pattern=r"^\d{4}-\d{2}-\d{2}$", description="YYYY-MM-DD")]


class _Input(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, extra="forbid")


class ListProjects(_Input):
    """List the projects that the person can open: key, name, status, dates, lead and number of open tasks."""

    words: str | None = Field(None, description="Part of a name or key. Leave out for all projects")


class GetProject(_Input):
    """
    Read one project: its description, statuses, milestones with their IDs, the people in it with their
    IDs, and what the person may do there.
    """

    project: str = Field(description="The key, such as WEB")


class SearchTasks(_Input):
    """
    Find tasks by what is known about them: state, person, priority, dates, or words in the title and
    description. Best for lists and for counting. `found` is the number of all matches, also of those
    beyond the limit.
    """

    project: str | None = Field(None, description="The key of a project. Leave out to look in all of them")
    words: str | None = Field(None, description="Words that must all appear in the title or description")
    state: Literal["open", "closed", "any"] = "open"
    assignee: str | None = Field(None, description="`me`, `none`, a name or an ID")
    priority: Priority | None = None
    due_from: Date | None = None
    due_to: Date | None = None
    blocked: bool | None = Field(None, description="Whether it waits for another open task")
    limit: int = Field(20, ge=1, le=50)


class GetTask(_Input):
    """
    Read one task: its description, subtasks, what it waits for, what it holds up, its latest comments
    and the names of its files.
    """

    task: str = Field(description="The key, such as WEB-42")


class SearchKnowledge(_Input):
    """
    Search the text of projects, tasks, comments and files by meaning. Best for questions about what was
    written, decided or explained. Returns passages. Base what you say on them, and cite them.
    """

    query: str = Field(min_length=1, max_length=500, description="What to look for, in a few specific words")
    project: str | None = Field(None, description="The key of a project. Leave out to look in all of them")


class NewTask(_Input):
    ref: str = Field(pattern=r"^[\w-]{1,40}$", description="A short name that you choose, such as `api`")
    title: str = Field(
        min_length=1, max_length=300, description="Begins with a verb. Clear without the description"
    )
    description: str = Field("", description="What is needed and how to see that it is done. Markdown")
    priority: Priority = "none"
    estimate: float | None = Field(None, description="Only if the project uses estimates")
    start_date: Date | None = None
    due_date: Date | None = None
    assignee_id: str | None = Field(None, description="The ID of a person from get_project")
    milestone: str | None = Field(
        None, description="The ref of a new milestone, or the ID of an existing one"
    )
    parent: str | None = Field(
        None, description="Makes it a subtask: the ref of a new task or the key of an existing one"
    )
    after: list[str] = Field(
        default_factory=list, description="Refs or keys of tasks that must be finished before this one begins"
    )


class NewMilestone(_Input):
    ref: str = Field(pattern=r"^[\w-]{1,40}$", description="A short name that you choose, such as `beta`")
    name: str = Field(min_length=1, max_length=120)
    description: str = ""
    due_date: Date | None = None


class ProposeTasks(_Input):
    """
    Suggest new tasks for a project. Nothing is created: the person sees the list, can edit it, and
    accepts or rejects it. Put everything that belongs together into one call.
    """

    project: str = Field(description="The key, such as WEB")
    summary: str = Field(min_length=1, max_length=1000, description="One or two sentences on what this adds")
    tasks: list[NewTask] = Field(min_length=1, max_length=100)


class ProposePlan(_Input):
    """
    Suggest milestones with the tasks that lead to them. Nothing is created: the person sees the plan,
    can edit it, and accepts or rejects it. Put the whole plan into one call.
    """

    project: str = Field(description="The key, such as WEB")
    summary: str = Field(min_length=1, max_length=1000, description="One or two sentences on the approach")
    milestones: list[NewMilestone] = Field(max_length=30)
    tasks: list[NewTask] = Field(min_length=1, max_length=100)


class TaskUpdate(_Input):
    task: str = Field(description="The key, such as WEB-42")
    priority: Priority | None = None
    start_date: Date | None = None
    due_date: Date | None = None
    assignee_id: str | None = Field(None, description="The ID of a person from get_project")
    estimate: float | None = None
    reason: str = Field(max_length=500, description="Why, in one sentence")


class ProposeUpdates(_Input):
    """
    Suggest changes to existing tasks: priority, dates, assignee or estimate. Give only what should
    change. Nothing is changed until the person accepts it.
    """

    project: str = Field(description="The key, such as WEB")
    summary: str = Field(
        min_length=1, max_length=1000, description="One or two sentences on what this achieves"
    )
    updates: list[TaskUpdate] = Field(min_length=1, max_length=100)


TOOLS: dict[str, type[_Input]] = {
    "get_project": GetProject,
    "get_task": GetTask,
    "list_projects": ListProjects,
    "propose_plan": ProposePlan,
    "propose_tasks": ProposeTasks,
    "propose_updates": ProposeUpdates,
    "search_knowledge": SearchKnowledge,
    "search_tasks": SearchTasks,
}
PROPOSALS = frozenset({"propose_plan", "propose_tasks", "propose_updates"})


def _definition(name: str, model: type[_Input]) -> dict[str, Any]:
    schema = model.model_json_schema()
    description = " ".join(str(schema.pop("description")).split())
    return {
        "type": "function",
        "name": name,
        "description": description,
        "parameters": without_titles(schema),
        # The strict form knows no optional fields, so every call would name all of them. `check` is strict instead.
        "strict": False,
    }


def without_titles(schema: Any) -> Any:
    """Pydantic names every field a second time, which would only cost tokens."""
    if isinstance(schema, list):
        return [without_titles(one) for one in schema]
    if not isinstance(schema, dict):
        return schema
    return {
        key: without_titles(value)
        for key, value in schema.items()
        if not (key == "title" and isinstance(value, str))
    }


# Always all of them and in the same order. A list that changed within a conversation would cost the cache and the
# thoughts of the model so far.
DEFINITIONS: list[dict[str, Any]] = [_definition(name, TOOLS[name]) for name in sorted(TOOLS)]


class InvalidInput(Exception):
    def __init__(self, problems: list[dict[str, str]]) -> None:
        super().__init__("The input does not have the form that the tool asks for")
        self.problems = problems


def check(name: str, arguments: str) -> dict[str, Any]:
    """The input as the core expects it, complete with defaults. `arguments` should be JSON, but nobody checked."""
    model = TOOLS.get(name)
    if model is None:
        raise InvalidInput([{"path": "", "message": f"There is no tool {name}"}])
    try:
        return model.model_validate_json(arguments).model_dump(by_alias=True)
    except ValidationError as error:
        raise InvalidInput(problems_in(error)) from None


def problems_in(error: ValidationError) -> list[dict[str, str]]:
    return [
        {"path": ".".join(str(part) for part in one["loc"]), "message": one["msg"]}
        for one in error.errors(include_url=False, include_input=False, include_context=False)[:20]
    ]
