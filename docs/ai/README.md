# The assistant

Milestone 10. People can ask the assistant about their work, have it write reports, and let it suggest tasks, plans and
priorities. It sees what the person who asks can see. It changes nothing by itself: a person accepts, edits or rejects.

## Try it

**Without a key**, with fixed rules in place of the model. It costs nothing, and every answer says that it is a demo:

```bash
pnpm setup:env             # adds AI_URL, AI_SERVICE_SECRETS and OPENAI_API_KEY, still empty, to your .env
# In .env, set AI_URL=http://localhost:8000
docker compose --env-file .env -f infra/compose/compose.yaml -f infra/compose/compose.demo.yaml \
  --profile app --profile ai up -d --build --wait
```

If another program already uses port 8000, choose a free one in both lines, for example `AI_PORT=8010` and
`AI_URL=http://localhost:8010`.

**With the real model**, put an [OpenAI key](https://platform.openai.com/api-keys) into `.env` as `OPENAI_API_KEY`, and leave out
`-f infra/compose/compose.demo.yaml`. Every question costs money, with the default model a fraction of a cent. Set a monthly limit for the key at
OpenAI as well, so that a mistake cannot become expensive.

After the demo, or after choosing another `EMBEDDING_MODEL`, everything has to be read again, because vectors of different
models cannot be compared. This starts it within five minutes. Until then, search goes by words alone:

```bash
docker compose --env-file .env -f infra/compose/compose.yaml exec postgres \
  psql -U postgres -d saas -c 'delete from core.ai_indexing'
```

Open <http://localhost:3100> and choose **Assistant** in an organization. A Free plan has 50 credits a month, which is
at most 50 cents of model cost.

While you work on the core or the web app with `pnpm dev:...`, start only the AI service in a container. It then has to
reach the core on your computer:

```bash
AI_CORE_URL=http://host.docker.internal:3000 docker compose --env-file .env -f infra/compose/compose.yaml \
  -f infra/compose/compose.demo.yaml --profile ai up -d --build --wait ai ai-worker ai-demo
```

## What it does

| Feature | Where | Form | Most credits |
|---|---|---|---|
| Conversation | Assistant | Looks things up in several steps, can suggest changes | 50 |
| Question | Assistant, or "Ask the assistant" next to the task search | Searches, then answers with sources | 25 |
| Tasks from a description | Project, menu Assistant | Suggests tasks | 100 |
| Project plan | Project, menu Assistant | Suggests milestones and tasks in an order | 150 |
| Priorities | Project, menu Assistant | Figures from the database, one answer, suggests updates | 40 |
| Delays | Project, menu Assistant | Figures from the database, one answer | 40 |
| Progress report | Project, menu Assistant | Figures from the database, one answer | 40 |
| Meeting summary | Project, menu Assistant | One answer from pasted notes or a transcript file | 50 |
| What to do next | First page of an organization | Your open tasks, one answer | 25 |

One credit is one cent of model cost, begun cents count. These are limits. The default model should need less than a cent for most
requests, so they count as one credit each. With GPT-6.2 Sol, the
[estimate for an average request](../architecture/03-ai-architecture.md#37-model-cost-and-retention) is 5 cents.

## Folders

```text
apps/ai/                         The AI service, in Python
├── src/saas_ai/
│   ├── api.py, worker.py        The two processes
│   ├── http/                    What the core can call
│   ├── agent/                   The loop, the model, tools, prompts, reports, prices
│   ├── knowledge/               Cutting texts, vectors, search, reading files
│   ├── runs.py, conversations.py   What is stored
│   ├── core.py                  The only way to projects and tasks
│   └── platform/                Database, logs, traces, circuit breaker
├── tests/                       With an imitation of the model, as strict as the real one
│   └── evaluation/              Fixed questions for the real model
├── test.sh                      Style, types and tests, with Docker alone
└── evaluate.sh                  Asks the real model those questions
apps/core/src/modules/ai-gateway/   Rights, credits, tools, suggestions, keeping the search index up to date
apps/web/src/features/assistant/    The pages
packages/contracts/src/assistant.ts
db/migrations/20261228001900_assistant.sql, 20261228002000_openai.sql
infra/compose/compose.demo.yaml     Rules in place of the model
```

## Endpoints

All start with `/v1/orgs/{orgId}/ai`. The [API description](../api/openapi.json) has every field.

| Endpoint | Permission | Does |
|---|---|---|
| `GET /` | `ai.use` | Whether the assistant can be used, and the credits left |
| `POST /runs` | `ai.use` | Asks for something. Returns the conversation in which the answer will appear |
| `POST /runs/{id}/cancel` | `ai.use` | Stops a request |
| `GET /conversations`, `GET`, `DELETE /conversations/{id}` | `ai.use` | Your own conversations, nobody else's |
| `GET /proposals/{id}` | `ai.use` | Suggested changes |
| `POST /proposals/{id}/accept` | `ai.use`, and the right to each change | Makes the changes, or those you kept and edited |
| `POST /proposals/{id}/reject` | `ai.use` | Turns them down |
| `GET /usage` | `ai.manage` | Credits by person and purpose |
| `GET`, `POST /preferences`, `PUT`, `DELETE /preferences/{id}` | Read: `ai.use`. Write: `ai.manage` | Notes that the assistant reads before every answer |
| `PATCH /v1/orgs/{orgId}/ai` | `ai.manage` | Turns the assistant on or off, sets a limit for each person |

## The way of a request

```mermaid
sequenceDiagram
  participant P as Person
  participant C as Core API
  participant A as AI service
  participant W as AI worker
  participant M as Model
  P->>C: "Add the tasks for paying by invoice"
  C->>C: Rights, credits set aside
  C->>A: Start run 17, 50 cents at most
  C-->>P: 202, the conversation
  W->>C: A token for run 17
  loop Until there is an answer
    W->>M: The conversation so far
    M-->>W: Use search_tasks, then propose_tasks
    W->>C: The tool, with the token
    C->>C: May this person do that?
    C-->>W: Tasks, or "suggestion saved"
  end
  W->>C: Run 17 waits for a person
  P->>C: Accepts two of three
  C->>C: Creates two tasks as this person
  C->>A: This was created
  W->>M: Go on
  M-->>W: "WEB-43 and WEB-44 are ready"
```

## The search index

Search by meaning needs a copy of the texts, cut into pieces with a vector for each. The worker keeps it up to date: when a
project, task, comment or file changes, and once from the start for organizations that are new to it. Text files, Markdown,
CSV, PDF and Word documents up to 10 MB are read.

A search has two halves, by meaning and by words, whose results are combined. It looks only into projects that the person can open. The
core then says once more what of the result may be shown, because the copy can be a little behind.
[ADR 0011](../adr/0011-vector-search.md) has the measured times.

## Decisions worth knowing

**The model is asked for words, never for arithmetic.** How many tasks are late, how fast the project goes and when a milestone will be
done is counted by the database. Reports show these figures from us. A report that names a task which was not in the figures is sent back once, then
fails.

**The core starts each run and makes each change.** [ADR 0020](../adr/0020-core-starts-runs-and-makes-changes.md) compares
the alternatives, and says where this differs from the plan of Milestone 1.

**Credits are set aside before a request begins.** As many as it may use at most, or what is left. So two requests cannot spend the same
credit, and no request costs more than the organization has. The price is that a small plan answers one request after the other: the
second one is told to wait. While a suggestion waits for a person, only what was used stays reserved.
The app shows what was really spent, so a number never jumps up and down again while a request runs.

**What goes wrong on our side is free.** If the model is down, takes too long, or gives an answer that our checks refuse, no credits count.
We still pay for it, and the database keeps the real cost.

**The conversation is stored exactly as it was sent.** The model ties its thoughts to the exact text before them. We only ever add to a
conversation. After a new version of the instructions, the API leaves out old thoughts, and the log says so.

**The instructions are the same for everyone.** Names, dates and notes of an organization go into the first message. So the long part is read
from the model's cache at a twentieth of the price.

**Sources are marks in the text of the model.** Every passage that a search finds has a name, and the model writes that name behind what it takes
from it. We turn known names into numbers and remove all others. So a source in an answer was really found, and the person may open it. Whether it
says what the answer says is for the reader to see: the beginning of the passage is shown.

**A request that a safety filter stops is not sent again,** because OpenAI asks for that. It ends with a message that says so.

**No framework for agents.** The loop is about 500 lines, half of it for failures: a worker that dies, a person who loses access, a limit that is
reached. This is the part that a framework would hide.

**The search by meaning compares everything.** An approximate index is 50 times faster and misses up to 29% of the best results. For an answer
that takes seconds, 0.2 seconds are a fair price for finding the right text.

**Links in answers cannot be clicked.** A text that someone planted in a comment could make the model write a link that carries data away.
Sources are numbered and lead to pages of the product.

**Conversations are private,** also from owners and administrators. They see who used how many credits and for what kind of request, not what was asked.

## When something fails

| What happens | What we do |
|---|---|
| The model is overloaded or out of reach | Try again after 5 and 15 seconds, then end the run as `unavailable`. After 5 failures in a row, a worker pauses for 30 seconds |
| A worker dies | Its runs are free after a minute. Another worker goes on from the last stored message |
| A deployment stops a worker | It finishes what takes less than 20 seconds and gives the rest back |
| The same tool call arrives twice | It finds the suggestion that exists |
| An answer does not have the right form | One more attempt, with what was wrong. Then `invalid_answer` |
| A run takes more than 10 minutes, or its steps or credits are used up | It ends as `timed_out` or `limit_reached` |
| The person loses access, or the assistant is turned off | The next tool call is refused, and the run ends within 5 minutes |
| Nobody decides about a suggestion | A reminder after 2 minutes, unless the page is open. After 7 days it expires |
| A message between the two services is lost | The core asks after quiet runs every 5 minutes |
| The embeddings are out of reach | Search by words still works. Changed texts are indexed later |

## Configuration

| Variable | Used by | Default | Meaning |
|---|---|---|---|
| `AI_URL` | Core | Empty | Turns the assistant on. Without it the product says that it has none |
| `AI_SERVICE_SECRETS` | Core, AI service | Made by `setup:env` | At least 32 characters. Two with a comma while one replaces the other |
| `OPENAI_API_KEY` | AI service | Empty | The model and the vectors |
| `AI_MODEL` | AI service | `gpt-6-luna` | Needs a row in `ai.model_prices`. `gpt-6.2-sol` costs twenty times as much, see [ADR 0021](../adr/0021-openai.md) |
| `EMBEDDING_MODEL` | AI service | `text-embedding-3-large` | Must be able to give 1024 numbers. After a change, everything is read again, see above |
| `AI_CORE_URL` | Compose | `http://api:3000` | Where the AI service finds the core. The service itself calls it `CORE_URL` |
| `AI_WORKER_CONCURRENCY` | AI service | `8` | Runs at once in one worker |
| `AI_RUNS_PER_ORGANIZATION` | AI service | `3` | Runs at once of one organization |

To replace the shared secret: put the new one first and the old one second on both sides, restart both, then remove the old one.

**In production, `/internal` must not be reachable from outside.** The core refuses requests that came through a proxy, and Nginx on
[a server](../delivery/README.md#nginx) has no way to it. The load balancer of Milestone 14 must not have one either.

What OpenAI sees: every project text, comment and readable file of organizations that use the assistant, for the vectors. And each question with the
texts that belong to the answer. It does not train on them and [keeps them for up to 30 days](../architecture/03-ai-architecture.md#37-model-cost-and-retention).
This belongs in the privacy notice, and the settings page of the assistant says so. Turning the assistant off for an organization stops it and empties
its index. **It is on for new organizations**: with a key set, their texts are sent from the first task on.
To make it a choice instead, change the default of `core.organizations.ai_enabled` to `false` in a migration.

## Tests

| File | Proves |
|---|---|
| [test_runs.py](../../apps/ai/tests/test_runs.py) | Whole runs with worker and database: tools, suggestions, crashes, limits, costs, privacy |
| [test_index.py](../../apps/ai/tests/test_index.py) | Search finds by words and by meaning, and only in the given projects and organization |
| [test_agent_parts.py](../../apps/ai/tests/test_agent_parts.py), [test_text.py](../../apps/ai/tests/test_text.py) | Prices, checks of reports, sources, cutting texts, reading files |
| [assistant.test.ts](../../apps/core/test/integration/assistant.test.ts) | Credits, tokens, rights, figures, making changes, the index follows |
| [097_assistant.sql](../../db/tests/097_assistant.sql) | Rights and constraints in the database |
| [assistant.spec.ts](../../apps/web/e2e/assistant.spec.ts) | The pages in a real browser, against both services |
| [evaluation](../../apps/ai/tests/evaluation/cases.py) | Whether the real model answers well. Costs money, so it only runs when someone starts it |

```bash
pnpm test:ai               # the AI service, with Docker alone
pnpm test:integration
```

We broke the code on purpose in 72 places, 48 of them in the AI service and 24 in the core: rights, limits, prices, recovery, sources,
the check of reports. Eight were not noticed at first and now have tests. All 72 are noticed.

### Is the model good enough?

18 questions about a made-up organization whose right answers we know. Six are about security: orders hidden in a comment and in a
transcript, another organization, things it may not do, judging people, secrets. These have to pass every time. The others must
not fall more than 5 points below the last saved result.

```bash
pnpm evaluate:ai --dry-run            # free: rules answer, which shows that the evaluation itself works
pnpm evaluate:ai --repeat 3 --limit 2 # with the key from .env. Stops when 2 dollars are spent
```

Run it after every change of the instructions, the tools or the model, and add `--save` to keep good results for the next
comparison. **Not all of them have been asked yet, and the default model none.** GPT-6.2 Sol was asked three as a trial: each took 3 to 9
seconds and cost one cent. Every kind of request was also tried once with it through the whole product: 3 to 10 seconds, one credit each. That
shows that it works, not how often it is right.

## Common mistakes

| Mistake | Result |
|---|---|
| Changing or shortening a stored conversation | The model loses its thoughts, and a tool call without an answer makes the whole conversation unusable |
| Putting the date or a name into `system.md` | The instructions are no longer in the cache, and every request costs more |
| Checking rights in the AI service or in a prompt | Text can talk a model into anything. The core checks each call |
| Letting a tool change something directly | Nobody agreed to it. Tools read or suggest |
| Starting the Python tests while an AI worker uses the same database | It takes the runs of the tests. Stop it, or use `pnpm test:ai` |
| Installing the Python packages on this Windows computer | Its policy blocks some of them. Use the containers |
| Choosing another model without a price in `ai.model_prices` | Runs fail at the start. Add the row first |
| Reading "the assistant said so" as proof | It can be wrong. Sources and task keys lead to the original |

## Known limits

- The headings in reports are English. The text between them follows the language of the request.
- Search by words knows English word forms only. Search by meaning works in many languages.
- Scanned documents without text are not read, and of long files only about the first 600,000 characters.
- An organization with more than about 100,000 pieces of text needs another look at the search.
- Answers appear every 1.5 to 2 seconds in portions, not letter by letter.
- A conversation ends at about 150,000 tokens. Then a new one has to begin.
- Nobody opened a conversation for a year: it is deleted.
- Hardly measured yet: the quality of answers, and what they cost with real projects.

## Checklist

- [x] Independent service in Python with FastAPI, with its own worker and database role
- [x] Requirements to tasks, plans, priorities, delays, reports, summaries, search, next steps
- [x] Tools with the rights of the person, and nothing that deletes, invites, pays or exports
- [x] A person accepts every change
- [x] Steps, tokens and cost of each run are stored; credits per plan and per person; a warning at 80%
- [x] Retries, time limits, circuit breaker, recovery after a crash
- [x] Reports and suggestions are checked before anyone sees them
- [x] Tenant isolation in the database, in the search and in every tool
- [x] Pages for conversations, suggestions, usage and settings, usable by keyboard and on a phone
- [x] The migration was rolled back and applied again
- [ ] Evaluation with the real model (three rounds cost about 5 cents with the default model, about one dollar with GPT-6.2 Sol)
- [x] Milestone 10 approved, 2026-12-28
