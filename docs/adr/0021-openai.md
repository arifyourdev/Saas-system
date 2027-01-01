# ADR 0021: OpenAI for the model and the vectors

Status: accepted, 2026-12-28. Replaces the providers chosen in [ADR 0010](0010-ai-service.md) and [ADR 0011](0011-vector-search.md). Their other decisions stand

## 1. Context

Milestone 1 set Claude as the default model (decision D4), and Voyage for vectors because Anthropic offers none. Milestone 10 was built with both. Before its approval, the product owner decided to use OpenAI.

## 2. Problem

Which models and which interface of OpenAI fit an agent that runs for many steps, waits days for approval and must cite its sources?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| **OpenAI for both, through the Responses API** | One company, one key, one bill |
| OpenAI for the model, Voyage for vectors | No clear gain, and customers' texts go to two companies |
| Both providers side by side, chosen by a setting | Transcripts, citations and tool calls differ, so every change would need two versions and two evaluations. Nobody needs it yet |
| Chat Completions in place of Responses | An older format that many other providers copy. The model loses its thoughts between two tool calls |
| Conversations stored at OpenAI | Less to send. But the transcript would live outside our database, its access rules and its deletion |

| Model | Price per million tokens, input and output | Assessment |
|---|---|---|
| GPT-6.3 Astra | $8 and $40 | The strongest, at four times the price |
| GPT-6.2 Sol | $2 and $10 | Made for work with tools, at half the price of the earlier choice. Milestone 10 was built and tried with it |
| GPT-6.1 Terra | $1 and $5 | Worth comparing in the evaluation once there is real use |
| **GPT-6 Luna** | $0.10 and $0.50 | A twentieth of the price of Sol. OpenAI recommends it for focused tasks in large numbers |

## 4. Selected solution

`gpt-6-luna` through the Responses API with `store: false`, and `text-embedding-3-large` cut to 1,024 numbers, which fits the present index. The official Python library makes the calls.

A conversation is stored in the format of the API, item by item, and sent back unchanged. `agent/items.py`, `agent/model.py` and `agent/answers.py` know this format. The loop, the credits, the tools and the core do not.

## 5. Reasons for selection

The API drops the model's thoughts when anything before them has changed. Keeping its own items is the simplest way to change nothing.

## 6. Advantages

- A fraction of the price for each token, and one company less that reads customers' texts
- The API enforces the form of reports, including the length of lists and texts
- A tool call that is not valid JSON goes back to the model with an explanation. Before, the whole answer was thrown away

## 7. Disadvantages

- Nobody has measured yet whether Luna plans and explains as well as Sol. The evaluation has to show that before customers rely on it
- The API returns no quotes. The model writes a mark behind a statement, and we show the beginning of the passage that it names
- If a safety filter stops a request, the run ends. No other model is asked instead
- When an answer breaks off, nobody tells us how many tokens it took. We estimate them, rather too high than too low
- Vectors of the two providers cannot be compared, so every text is read again

## 8. Scalability implications

As in ADR 0010. The limits of the OpenAI account are reached before ours, and rise with what was spent there.

## 9. Security implications

- OpenAI does not train on data from the API. It keeps requests for up to 30 days to look for misuse, unless it has approved Zero Data Retention for the account
- Every request carries a hash of the user's ID. If somebody misuses the assistant, OpenAI can block that person and not the whole product
- Texts that the search finds are cleaned of citation marks, so nobody can pass off a comment as another source

## 10. Future migration strategy

Another provider means new versions of those three files and of `knowledge/embeddings.py`, a new evaluation, and a conversion of stored conversations or a new start for them. Prices are rows in `ai.model_prices`. Another OpenAI model needs only `AI_MODEL` and its price. Conversations go on with it: OpenAI leaves out the thoughts of the former model and keeps what was said.
