"""The search index, in a real database."""

import asyncio
from uuid import UUID, uuid4

import pytest

from saas_ai.knowledge.embeddings import Embeddings
from saas_ai.knowledge.index import Index, Passage, Source

from .imitation import vector_of
from .service import Service


@pytest.fixture
def index(service: Service) -> Index:
    return Index(service.database, Embeddings(service.openai, service.settings.embedding_model))


async def put(service: Service, org: UUID, project: UUID, words: str, **more: object) -> UUID:
    source = more.pop("source", None) or uuid4()
    body = {
        "projectId": str(project),
        "parentId": None,
        "title": "WEB-1 Title",
        "version": 1,
        "text": words,
    } | more
    await service.call("PUT", f"{org}/sources/comment/{source}", json=body, status=204)
    return UUID(str(source))


async def ids(index: Index, org: UUID, projects: list[UUID], query: str) -> list[UUID]:
    return list(dict.fromkeys(found.id for found in await index.search(org, projects, query)))


async def test_finds_by_words_and_by_meaning(service: Service, index: Index, org: UUID) -> None:
    project = uuid4()
    paying = await put(service, org, project, "Customers cannot finish the checkout")
    code = await put(service, org, project, "The log shows ERR_4711 at night")
    await put(service, org, project, "The logo gets a new color")
    assert (await ids(index, org, [project], "payment"))[0] == paying
    assert (await ids(index, org, [project], "what does err_4711 mean"))[0] == code


async def test_every_text_gets_its_own_vector(service: Service) -> None:
    embeddings = Embeddings(service.openai, "any")
    assert await embeddings.of_texts(["red", "blue"]) == [vector_of("red"), vector_of("blue")]


async def test_finds_by_words_while_the_vectors_are_out_of_reach(
    service: Service, index: Index, org: UUID
) -> None:
    project = uuid4()
    paying = await put(service, org, project, "Customers cannot finish the checkout")
    service.outside.embeddings.failures = [503, 503, 503]
    assert await ids(index, org, [project], "the checkout is broken") == [paying]
    service.outside.embeddings.failures = [503, 503, 503]
    assert await ids(index, org, [project], "payment") == []


async def test_nobody_waits_as_long_as_the_vectors_ask_for(service: Service, index: Index, org: UUID) -> None:
    project = uuid4()
    paying = await put(service, org, project, "Customers cannot finish the checkout")
    service.outside.embeddings.failures = [429]
    service.outside.embeddings.retry_after = "60"
    async with asyncio.timeout(8):
        assert await ids(index, org, [project], "the checkout is broken") == [paying]


async def test_vectors_of_different_models_are_never_compared(
    service: Service, index: Index, org: UUID
) -> None:
    project = uuid4()
    paying = await put(service, org, project, "Customers cannot finish the checkout")
    after_the_change = Index(service.database, Embeddings(service.openai, "another-model"))
    assert await ids(after_the_change, org, [project], "payment") == []
    assert await ids(after_the_change, org, [project], "the checkout is broken") == [paying]

    # Reading the same text again replaces the old vectors.
    source = Source("comment", paying, project, None, "WEB-1 Title")
    await after_the_change.put(org, source, 1, "Customers cannot finish the checkout")
    assert await ids(after_the_change, org, [project], "payment") == [paying]
    assert await ids(index, org, [project], "payment") == []


async def test_only_in_the_given_projects_and_organization(service: Service, index: Index, org: UUID) -> None:
    mine, hidden, other = uuid4(), uuid4(), uuid4()
    seen = await put(service, org, mine, "The secret word is heron")
    await put(service, org, hidden, "The secret word is heron")
    await put(service, other, mine, "The secret word is heron")
    assert await ids(index, org, [mine], "heron") == [seen]
    assert await index.search(org, [], "heron") == []
    # Even with the ID of a project of another organization.
    assert await ids(index, uuid4(), [mine, hidden], "heron") == []


async def test_a_new_text_replaces_the_old_one(service: Service, index: Index, org: UUID) -> None:
    project = uuid4()
    long = "\n\n".join(f"Paragraph {number} " + "word " * 250 for number in range(6))
    source = await put(service, org, project, long + "\n\nThe end is blue")
    first = len(service.outside.embeddings.texts)
    await put(service, org, project, long + "\n\nThe end is green", source=source, version=2)
    # Only the piece that changed was sent to be embedded.
    assert len(service.outside.embeddings.texts) == first + 1
    await put(service, org, project, long + "\n\nThe end is green", source=source, version=3)
    assert len(service.outside.embeddings.texts) == first + 1
    found = await index.search(org, [project], "end blue green")
    assert found[0].text.endswith("green")
    assert not any(passage.text.endswith("blue") for passage in found)
    # One source does not fill the whole answer.
    assert len(found) == 3


async def test_a_moved_task_is_found_in_its_new_project(service: Service, index: Index, org: UUID) -> None:
    before, after = uuid4(), uuid4()
    source = await put(service, org, before, "heron")
    texts = len(service.outside.embeddings.texts)
    await put(service, org, after, "heron", source=source)
    assert len(service.outside.embeddings.texts) == texts
    assert await ids(index, org, [before], "heron") == []
    assert await ids(index, org, [after], "heron") == [source]


async def test_files(service: Service, index: Index, org: UUID) -> None:
    project, file, broken = uuid4(), uuid4(), uuid4()
    about = {"projectId": str(project), "title": "notes.txt in WEB-1", "parentId": str(uuid4())}
    await service.call(
        "PUT", f"{org}/files/{file}", params=about | {"fileName": "notes.txt"}, content=b"heron", status=204
    )
    params = about | {"title": "plan.pdf in WEB-1", "fileName": "plan.pdf"}
    await service.call("PUT", f"{org}/files/{broken}", params=params, content=b"no pdf", status=204)
    [first, *_] = await index.search(org, [project], "heron")
    assert first == Passage("attachment", file, "notes.txt in WEB-1\n\nheron")
    # What cannot be read is still found by its name.
    assert (await ids(index, org, [project], "plan pdf"))[0] == broken
    large = b"x" * (10 * 1024 * 1024 + 1)
    await service.call("PUT", f"{org}/files/{file}", params=params, content=large, status=413)


async def test_forgets_with_everything_that_belongs_to_it(service: Service, index: Index, org: UUID) -> None:
    one, two, task = uuid4(), uuid4(), uuid4()
    await put(service, org, one, "heron", parentId=str(task))
    kept = await put(service, org, one, "heron")
    other = await put(service, org, two, "heron")
    await service.call("DELETE", f"{org}/sources/task/{task}", status=204)
    assert set(await ids(index, org, [one, two], "heron")) == {kept, other}
    await service.call("DELETE", f"{org}/projects/{one}", status=204)
    assert await ids(index, org, [one, two], "heron") == [other]
    await service.call("DELETE", f"{org}/sources", status=204)
    assert await ids(index, org, [one, two], "heron") == []


async def test_tells_the_core_to_come_back_later(service: Service, org: UUID) -> None:
    service.outside.embeddings.failures = [429, 429, 429]
    service.outside.embeddings.retry_after = "1"
    body = {"projectId": str(uuid4()), "parentId": None, "title": "T", "version": 1, "text": "x"}
    response = await service.http.put(f"/v1/orgs/{org}/sources/task/{uuid4()}", json=body)
    assert response.status_code == 503
    assert response.headers["retry-after"] == "1"
