# research-loop

GPT-Researcher (Apache-2.0, pinned `0.15.1`) behind one endpoint that writes **one
section** of a larger report. Free-form engine, slice 1A. The caller,
`apps/api/src/free-form/section.ts`, extracts every number from the section,
re-reads each cited page and grades it: a number the check cannot place is
flagged ("check this", with a plain reason), never dropped.

## Endpoints

- `GET /healthz`: `{ ok, keys: { exa, llm, embedding }, models, retriever }`. `keys` says
  whether each key is set, never its value.
- `POST /section`: body
  `{ brief, section_title, section_spec: { covers, tables_wanted[], must_include[] }, report_title, region?, period?, currency?, max_words?, include_pages? }`.
  Reply:
  `{ markdown, sources: [{url, title}], model, tokens_in, tokens_out, elapsed_ms, usage: [{model, tokens_in, tokens_out}], model_usd, search_calls, search_usd, calls, pages? }`.
  `pages` (only with `include_pages: true`) is every page text the loop read,
  as Exa returned it, for the caller's re-read. `model_usd` is what the model
  calls cost as OpenRouter charged them (see "Model host" below), `null` when a
  call came back without a cost; the caller then prices the tokens itself.

This service has no authentication of its own. Never expose it publicly: run it on a private network or behind an
identity-checking proxy.

## Environment (names only)

| Name                           | Needed | What                                                                                     |
| ------------------------------ | ------ | ---------------------------------------------------------------------------------------- |
| `EXA_API_KEY`                  | yes    | Exa search (GPT-Researcher's `exa` retriever).                                           |
| `OPENAI_API_KEY`               | yes    | Key for the model host, OpenRouter.                                                      |
| `OPENROUTER_API_KEY`           | yes    | Embeddings (`bge-m3` on OpenRouter); the same key.                                       |
| `OPENAI_BASE_URL`              | no     | Default `https://openrouter.ai/api/v1`.                                                  |
| `FAST_LLM`                     | no     | Default `openai:deepseek/deepseek-v4-flash-0731`.                                        |
| `SMART_LLM`                    | no     | Default `openai:deepseek/deepseek-v4-pro-0813` (writes the section).                     |
| `STRATEGIC_LLM`                | no     | Default `openai:deepseek/deepseek-v4-pro-0813` (plans the searches).                     |
| `EMBEDDING`                    | no     | Default `openrouter:baai/bge-m3` (see below).                                            |
| `LLM_KWARGS`                   | no     | Default: streamed usage on, plus OpenRouter's reasoning and routing options (see below). |
| `RETRIEVER`                    | no     | Default `exa`.                                                                           |
| `MAX_ITERATIONS`               | no     | Default `3` (search queries planned per section, plus one initial search).               |
| `MAX_SEARCH_RESULTS_PER_QUERY` | no     | Default `5`.                                                                             |
| `SMART_TOKEN_LIMIT`            | no     | Default `8000`: the writer's `max_tokens`.                                               |
| `STRATEGIC_TOKEN_LIMIT`        | no     | Default `1000`: the planner's `max_tokens`.                                              |
| `EXA_TEXT_CHARS`               | no     | Default `20000`: page text asked of Exa per result.                                      |
| `SECTION_TIMEOUT_S`            | no     | Default `900`; `280` on Cloud Run, under the service's 300 s request timeout.            |
| `PORT`                         | no     | Default `8080` (Docker).                                                                 |

`openai:` is GPT-Researcher's provider prefix; with `OPENAI_BASE_URL` set, it
talks to any OpenAI-compatible host (`llm_provider/generic/base.py`). Every
other GPT-Researcher setting (`config/variables/default.py`) can be set the same
way; the environment wins over its defaults.

### Model host

The model calls go to OpenRouter, not to one model host directly. Many hosts
serve DeepSeek V4 Pro and Flash; OpenRouter puts them behind one key and one
endpoint and moves a call to another host when one fails. Calling Together
directly, a staging run died when Together answered 429 ("too many requests")
to every one of GPT-Researcher's 10 retries for three minutes, so the section
ran out its time limit; minutes later Together answered again.

Every chat call (the planner's and the writer's) sends the same extra request
body, `loop.OPENROUTER_BODY`, through `LLM_KWARGS`:

- `reasoning: {"enabled": false}`: thinking off (see below).
- `provider: {"data_collection": "deny", "allow_fallbacks": true, "sort": "throughput"}`:
  only hosts that do not keep prompts; another host when one fails; hosts
  tried fastest-output first. The writer's reply runs to about 3,400 tokens, so
  tokens per second sets how long a section takes; `"latency"` would rank hosts
  by time to the first token instead. Sorting turns off OpenRouter's default
  price-weighted choice, so a call can land on a dearer host; its cost is still
  reported as charged.

**Cost.** OpenRouter returns what each call was charged in its `usage.cost`
(in OpenRouter credits, which are US dollars), on every reply and on the last
chunk of a streamed one; no request parameter is needed. langchain-openai keeps
that for a whole reply but drops it from a stream, so
`loop.patch_stream_cost()` copies it onto the streamed message. Each entry in
`calls` carries its `usd`, and `model_usd` is their sum.

### Embedding choice

GPT-Researcher embeds the page chunks it keeps as context (its default is
OpenAI's `text-embedding-3-small`). Here it is `BAAI/bge-m3`, an open model
(MIT, 8k-token context, multilingual), through OpenRouter's OpenAI-compatible
embeddings endpoint, GPT-Researcher's `openrouter` embedding provider
(`memory/embeddings.py`), at $0.01 per million tokens. Together's only listed
embedding model, `BAAI/bge-base-en-v1.5`, is not serverless: the first recorded
run failed on it ("Unable to access non-serverless model"). Embedding tokens
are not metered by this service; at that price a section's embeddings cost well
under a cent.

## What we changed around GPT-Researcher

- **Exa retriever**: GPT-Researcher 0.15.1's `ExaSearch.search` passes
  `use_autoprompt` to `exa_py`, which 2.x rejects, and asks for no page text.
  `loop.patch_exa_retriever()` replaces that one method: Exa search with page
  text (`raw_content`, which GPT-Researcher then uses without scraping), the
  same excluded domains as `apps/api/src/probe0/exa.ts`, and Exa's own
  `costDollars` logged per request.
- **Writing prompt**: `report_type="custom_report"` with our section prompt
  (`loop.section_prompt`): body only, H2/H3, a markdown-link citation at the
  end of every sentence that states a figure, figures quoted as the source
  states them, no new calculations, plain English, a word limit, and nothing
  on what the sources lack: each missing figure goes in a last `### Not found`
  list, which the caller cuts off and counts (`not-found.ts`). The rules
  follow GPT-Researcher's own subtopic prompt (`prompts.py
generate_subtopic_report_prompt`).
- **Agent**: `agent`/`role` are given, so GPT-Researcher skips its
  choose-agent model call.
- **Version**: `0.16.0` (newest on PyPI) fails on import; `0.15.1` is pinned.
- **Thinking off**: DeepSeek V4 thinks 3,000 to 8,000 tokens before it
  answers. On the second recorded run the writer spent its whole
  `SMART_TOKEN_LIMIT` (8,000) thinking and returned an empty reply, which
  GPT-Researcher retries up to 10 times. OpenRouter's switch is
  `reasoning: {"enabled": false}`; its model list marks reasoning on V4 Pro and
  Flash as not mandatory. Each call's `reasoning_tokens` in `calls` shows
  whether it held.
- **Stream cost**: `loop.patch_stream_cost()` (see "Model host").
- **Empty context**: 0.15.1 calls the writer even when research found nothing;
  the loop stops with an error instead.
- **Call log**: the reply's `calls` lists every model call (model, finish
  reason, tokens, reasoning tokens, reply length, `usd`), so a run shows which
  call did what.
- **Stream fields once**: OpenRouter repeats `finish_reason` on a stream's usage
  chunk, and langchain joins a stream's strings, so the writer's call logged
  its model twice and finish `stopstop`. `loop.patch_stream_once_fields()` keeps
  the first chunk's value of each; cost and tokens are unchanged.
- **max_tokens on every call**: GPT-Researcher's planner sends its first call
  with no `max_tokens`; OpenRouter then holds the model's whole output (131,072
  tokens) against the balance and answered 402 "can only afford N" on a low
  one. `loop.patch_max_tokens()` gives the planner `STRATEGIC_TOKEN_LIMIT`
  (1,000; its reply is about 100 tokens) and any other model built without one
  `SMART_TOKEN_LIMIT` (the writer passes that itself).
- **Search pacer**: several sections run at once (a whole report runs up to 6),
  so every Exa search waits its turn at a process-wide pacer, at most 4 starts
  in any one second (`loop.EXA_SEARCHES_PER_SECOND`; the service runs as one
  instance, deploy/cloudbuild.yaml, so that stays under Exa's 10), and an Exa
  429 is retried after 1, 2, 4 and 8 seconds. GPT-Researcher's first search per section ran
  its blocking call on the event loop; `loop.patch_search_off_loop()` moves it
  to a worker thread, as its other searches already are, so one section's wait
  never stalls another's.
- **Cold-start 429**: from 0 instances, a burst of sections (a whole report
  sends up to 6 at once) can outrun how fast Cloud Run can start new ones --
  the client sees a 429 "no available instance" for a request nothing here
  ever ran. The engine job retries that POST /section itself, with backoff
  (apps/api/src/free-form/section.ts httpLoopClient); this service does
  nothing special for it, since the call never reached the container.
- **Caller hangs up or Stop cancels it**: when the engine job aborts a
  section's call (Stop), the section is cancelled locally too
  (`app.until_caller_gone`, checked every second) -- but that hang-up
  detection does not reach this container through Cloud Run, which is why
  the job also calls `POST /section/{request_id}/cancel` (`app._sections`)
  to cancel the section's Task directly. That Task lives in one process's
  memory, so the service runs as ONE instance (deploy/cloudbuild.yaml,
  max-instances 1, concurrency 16): a cancel sent to a second instance would
  find nothing and the section would run on. Several instances need a cancel
  flag they can all see first.

## Run locally

```sh
python -m venv .venv && .venv/bin/pip install -r requirements.txt
# OPENAI_API_KEY and OPENROUTER_API_KEY are both the OpenRouter key.
EXA_API_KEY=... OPENAI_API_KEY=... OPENROUTER_API_KEY=... .venv/bin/uvicorn app:app --port 8080
python -m unittest -v   # no network
```

## Docker

```sh
docker build -t research-loop services/research-loop
docker run -p 8080:8080 -e EXA_API_KEY -e OPENAI_API_KEY -e OPENROUTER_API_KEY research-loop
```
