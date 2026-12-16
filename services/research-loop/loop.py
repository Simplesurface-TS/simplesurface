"""The research loop: GPT-Researcher writing ONE section of a larger report.

Free-form engine, slice 1A (ENGINE-DESIGN-FIRST-PRINCIPLES-2026-09-24.md, "Research loop pick,
2026-09-26 (late): GPT-Researcher"). GPT-Researcher (Apache-2.0, pinned 0.15.1) does the search,
the reading and the writing; around it, ours: the section spec and the writing prompt here, and the
number check (apps/api/src/free-form) that re-reads every cited page.

Pinned to 0.15.1, not the newest 0.16.0: 0.16.0 (PyPI, 2026-09) fails on import --
gpt_researcher/actions/query_processing.py annotates `Any` before its `from typing import Any`.

Config names below were read from the installed gpt-researcher 0.15.1 source:
  - gpt_researcher/config/variables/default.py  RETRIEVER, EMBEDDING, FAST_LLM, SMART_LLM,
    STRATEGIC_LLM, *_TOKEN_LIMIT, MAX_ITERATIONS, MAX_SEARCH_RESULTS_PER_QUERY, TOTAL_WORDS,
    REPORT_FORMAT, LANGUAGE, SCRAPER. Any of them set in the environment wins (config/config.py
    _set_attributes: "environment variables taking precedence").
  - gpt_researcher/llm_provider/generic/base.py  provider "openai" is ChatOpenAI(**kwargs) with
    openai_api_base = OPENAI_BASE_URL when set. LLM_KWARGS (a JSON dict, config.py
    convert_env_value) is merged into those kwargs (utils/llm.py create_chat_completion), so
    LLM_KWARGS={"stream_usage": true} makes the streamed writer call report its real token usage,
    and its "extra_body" goes into every chat request's body (the planner's and the writer's).
    "<provider>:<model>" is split on the first ":" (config.py parse_llm), so
    "openai:deepseek/deepseek-v4-pro-0813" is provider openai, model deepseek/...
  - utils/llm.py create_chat_completion retries a failed or empty call up to 10 times; the planner
    (actions/query_processing.py) calls ainvoke, the writer (actions/report_generation.py) streams.
  - gpt_researcher/memory/embeddings.py  provider "openrouter" is OpenAIEmbeddings against
    https://openrouter.ai/api/v1 with OPENROUTER_API_KEY and EMBEDDING_KWARGS (a JSON dict).
  - gpt_researcher/actions/report_generation.py generate_report: with a custom_prompt the writer
    sends "{custom_prompt}\n\nContext: {context}" to SMART_LLM; the context is
    "Source: <url>\nTitle: ...\nContent: ..." chunks (prompts.py pretty_print_docs).
  - gpt_researcher/prompts.py generate_subtopic_report_prompt: the subtopic ("one section of a
    larger report") rules this module's section prompt keeps -- body only, H2/H3, no intro,
    conclusion or reference list, markdown-link citations at the end of the sentence.
  - gpt_researcher/retrievers/exa/exa.py ExaSearch.search: calls exa_py's Exa.search with
    use_autoprompt=..., a keyword exa_py 2.x no longer accepts (exa_py/api.py Exa.search is
    keyword-only with no **kwargs). patch_exa_retriever() replaces that one method.
  - gpt_researcher/skills/researcher.py _search_relevant_source_urls: a search result carrying
    "raw_content" (> 100 chars) is used as the page's text without scraping it again.
  - gpt_researcher/agent.py GPTResearcher(agent=..., role=...) skips choose_agent (one model call).
"""

from __future__ import annotations

import asyncio
import contextvars
import json
import os
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

# The model calls go through OpenRouter: one key and one endpoint in front of the many hosts that
# serve DeepSeek V4, with OpenRouter moving a call to another host when one fails. Calling one host
# directly (Together) left a section with nowhere to go when that host answered 429 to every retry
# for minutes.
OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"

# What every chat call (the planner's and the writer's) adds to its request body, as OpenRouter
# documents it (openrouter.ai/docs: reasoning tokens, provider routing):
#   reasoning off: DeepSeek V4 thinks 3,000-8,000 tokens before answering; on a recorded run the
#     writer spent its whole SMART_TOKEN_LIMIT thinking and returned empty content, which
#     GPT-Researcher retries up to 10 times. OpenRouter's model list gives V4 Pro and Flash
#     "mandatory": false with efforts max/high/low, so thinking can be turned off, and
#     {"enabled": false} is how (the unified form of "thinking disabled").
#   provider: hosts that do not keep our prompts (data_collection "deny"); another host when one
#     fails (allow_fallbacks); hosts tried fastest-output first (sort "throughput"). The writer's
#     reply runs to about 3,400 tokens, so tokens per second sets how long it takes; "latency"
#     ranks hosts by time to the first token, which matters little for that reply or for the
#     planner's 90-token one.
OPENROUTER_BODY = {
    "reasoning": {"enabled": False},
    "provider": {"data_collection": "deny", "allow_fallbacks": True, "sort": "throughput"},
}

# Defaults for this service. Set before GPT-Researcher builds its Config (it reads os.environ then);
# any value already in the environment wins.
DEFAULTS = {
    "RETRIEVER": "exa",
    "OPENAI_BASE_URL": OPENROUTER_BASE_URL,
    "FAST_LLM": "openai:deepseek/deepseek-v4-flash-0731",
    "SMART_LLM": "openai:deepseek/deepseek-v4-pro-0813",
    "STRATEGIC_LLM": "openai:deepseek/deepseek-v4-pro-0813",
    # stream_usage: the streamed writer call reports real token usage. extra_body: OPENROUTER_BODY.
    "LLM_KWARGS": json.dumps({"stream_usage": True, "extra_body": OPENROUTER_BODY}),
    # Open embedding model: BAAI/bge-m3 (MIT) through OpenRouter's OpenAI-compatible embeddings
    # endpoint (GPT-Researcher's "openrouter" embedding provider, memory/embeddings.py, key
    # OPENROUTER_API_KEY). Together's only listed embedding model, BAAI/bge-base-en-v1.5, is not
    # serverless ("Unable to access non-serverless model", recorded run 2026-09-26). Plain-text input
    # (check_embedding_ctx_length false: no tiktoken token ids to a non-OpenAI model), modest batches.
    "EMBEDDING": "openrouter:baai/bge-m3",
    "EMBEDDING_KWARGS": '{"check_embedding_ctx_length": false, "chunk_size": 128}',
    "MAX_ITERATIONS": "3",
    "MAX_SEARCH_RESULTS_PER_QUERY": "5",
    # The writer's reply cap (report_generation.py passes it as max_tokens): a 900-word section with
    # its tables and citation links came to about 2,500-3,400 tokens on the recorded runs.
    "SMART_TOKEN_LIMIT": "8000",
    # The planner's reply cap (see PLANNER_MAX_TOKENS below).
    "STRATEGIC_TOKEN_LIMIT": "1000",
    "REPORT_FORMAT": "APA",
    "LANGUAGE": "english",
    "SCRAPER": "bs",
    "VERBOSE": "false",
}

# Page text asked of Exa per search result (probe0/exa.ts reads 30,000 for its own reads).
EXA_TEXT_CHARS = int(os.environ.get("EXA_TEXT_CHARS", "20000"))
# Same list as apps/api/src/probe0/exa.ts EXCLUDED_DOMAINS (itself from lib/search-providers/exa.ts).
EXCLUDED_DOMAINS = [
    "linkedin.com",
    "facebook.com",
    "instagram.com",
    "x.com",
    "twitter.com",
    "tiktok.com",
    "youtube.com",
    "reddit.com",
    "quora.com",
    "medium.com",
    "pinterest.com",
    "openpr.com",
    "einpresswire.com",
    "issuewire.com",
]


def redact(message: str) -> str:
    """A provider error could echo a key back; never let one leave this process."""
    for name in ("EXA_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY"):
        value = os.environ.get(name)
        if value:
            message = message.replace(value, f"[{name}]")
    return message


def apply_defaults() -> None:
    for key, value in DEFAULTS.items():
        os.environ.setdefault(key, value)


@dataclass
class RequestLog:
    """What one /section request spent and saw, filled from inside GPT-Researcher's threads."""

    searches: int = 0
    search_usd: float = 0.0
    search_usd_known: bool = True
    pages: dict[str, dict[str, Any]] = field(default_factory=dict)
    lock: threading.Lock = field(default_factory=threading.Lock)


_request_log: contextvars.ContextVar[RequestLog | None] = contextvars.ContextVar(
    "research_loop_request_log", default=None
)


# Where a streamed call's cost rides on its message (patch_stream_cost). A list: langchain merges a
# stream's chunk metadata key by key and joins lists, where two different numbers would raise.
STREAM_COST_KEY = "research_loop_costs"


def call_cost(meta: dict[str, Any]) -> float | None:
    """What one model call cost in US$, as OpenRouter charged it (its usage.cost, in OpenRouter
    credits, which are dollars), or None when the reply carried no cost."""
    streamed = meta.get(STREAM_COST_KEY)
    if streamed:
        return float(sum(streamed))
    cost = (meta.get("token_usage") or {}).get("cost")  # a reply that was not streamed
    return None if cost is None else float(cost)


def patch_stream_cost() -> None:
    """OpenRouter puts each call's cost in its usage object: on the reply, or on the last chunk of a
    stream. langchain-openai keeps a whole reply's usage (response_metadata["token_usage"]), but
    turns a streamed chunk's usage into usage_metadata, which has no cost. This copies the chunk's
    usage.cost onto its response_metadata under STREAM_COST_KEY. Patches once per process."""
    from langchain_openai.chat_models.base import BaseChatOpenAI

    original = BaseChatOpenAI._convert_chunk_to_generation_chunk
    if getattr(original, "_research_loop", False):
        return

    def convert(self, chunk, default_chunk_class, base_generation_info):  # noqa: ANN001
        gen = original(self, chunk, default_chunk_class, base_generation_info)
        cost = (chunk.get("usage") or {}).get("cost")
        if gen is not None and cost is not None:
            gen.message.response_metadata[STREAM_COST_KEY] = [cost]
        return gen

    convert._research_loop = True
    BaseChatOpenAI._convert_chunk_to_generation_chunk = convert


# What langchain-openai copies onto a streamed chunk that carries a finish_reason
# (chat_models/base.py _convert_chunk_to_generation_chunk). They describe the whole reply once.
_ONCE_PER_STREAM = ("finish_reason", "model_name", "system_fingerprint", "service_tier")


def _keep_first(gen, seen: set[str]):  # noqa: ANN001
    info = gen.generation_info
    if info:
        for key in _ONCE_PER_STREAM:
            if key in info:
                if key in seen:
                    del info[key]
                else:
                    seen.add(key)
    return gen


def patch_stream_once_fields() -> None:
    """OpenRouter sends finish_reason on two chunks of a stream: the last content chunk and the
    usage chunk after it. langchain-openai puts finish_reason and model_name on each chunk that has
    one, and langchain joins a stream's chunks by concatenating strings, so the streamed writer call
    came back as model "deepseek/deepseek-v4-pro-0813deepseek/deepseek-v4-pro-0813", finish
    "stopstop" (recorded run, fixtures/section-c-openrouter.response.json). This keeps the first
    chunk's value of each and drops the repeats. Cost and tokens ride on other keys and are
    untouched. Patches once per process."""
    from langchain_openai.chat_models.base import BaseChatOpenAI

    if getattr(BaseChatOpenAI._astream, "_research_loop", False):
        return
    original_stream = BaseChatOpenAI._stream
    original_astream = BaseChatOpenAI._astream

    def stream(self, *args, **kwargs):  # noqa: ANN001, ANN002, ANN003
        seen: set[str] = set()
        for gen in original_stream(self, *args, **kwargs):
            yield _keep_first(gen, seen)

    async def astream(self, *args, **kwargs):  # noqa: ANN001, ANN002, ANN003
        seen: set[str] = set()
        async for gen in original_astream(self, *args, **kwargs):
            yield _keep_first(gen, seen)

    stream._research_loop = True
    astream._research_loop = True
    BaseChatOpenAI._stream = stream
    BaseChatOpenAI._astream = astream


# Every model call carries an explicit max_tokens. Without one, OpenRouter holds the model's whole
# output (131,072 tokens for V4 Pro) against the balance and, on a low balance, answers 402 "can
# only afford N" (recorded run 2026-09-27: GPT-Researcher's planner, actions/query_processing.py
# generate_sub_queries, sends max_tokens=None first; all 10 of its retries got the 402).
# The planner's reply is a JSON list of 3 or 4 search queries: about 100 tokens on the recorded runs.
PLANNER_MAX_TOKENS_ENV = "STRATEGIC_TOKEN_LIMIT"


def patch_max_tokens() -> None:
    """The planner's call gets STRATEGIC_TOKEN_LIMIT (DEFAULTS: 1,000) instead of None; any other
    chat model built without a max_tokens gets SMART_TOKEN_LIMIT, so no call leaves this service
    uncapped. The writer already passes SMART_TOKEN_LIMIT itself. Patches once per process."""
    from gpt_researcher.actions import query_processing
    from gpt_researcher.llm_provider.generic.base import GenericLLMProvider

    completion = query_processing.create_chat_completion
    if not getattr(completion, "_research_loop", False):

        async def planner_completion(*args, **kwargs):  # noqa: ANN002, ANN003
            if kwargs.get("max_tokens") is None:
                kwargs["max_tokens"] = int(os.environ[PLANNER_MAX_TOKENS_ENV])
            return await completion(*args, **kwargs)

        planner_completion._research_loop = True
        query_processing.create_chat_completion = planner_completion

    build = GenericLLMProvider.from_provider
    if not getattr(build, "_research_loop", False):
        original = build.__func__

        def from_provider(cls, provider, chat_log=None, verbose=True, **kwargs):  # noqa: ANN001
            if kwargs.get("max_tokens") is None:
                kwargs["max_tokens"] = int(os.environ["SMART_TOKEN_LIMIT"])
            return original(cls, provider, chat_log=chat_log, verbose=verbose, **kwargs)

        from_provider._research_loop = True
        GenericLLMProvider.from_provider = classmethod(from_provider)


class CallLogHandler:
    """Logs every chat-model call GPT-Researcher makes -- model, finish reason, tokens, reply length,
    what it cost -- so a run can say which call did what (the recorded run's empty replies needed
    this) and what the model calls cost."""

    def __init__(self) -> None:
        from langchain_core.callbacks import BaseCallbackHandler

        outer = self

        class _Handler(BaseCallbackHandler):
            def on_llm_end(self, response, **kwargs):  # noqa: ANN001
                for gens in response.generations:
                    for g in gens:
                        msg = getattr(g, "message", None)
                        usage = dict(getattr(msg, "usage_metadata", None) or {})
                        meta = dict(getattr(msg, "response_metadata", None) or {})
                        info = dict(getattr(g, "generation_info", None) or {})
                        outer.calls.append(
                            {
                                "model": meta.get("model_name") or meta.get("model") or "",
                                "finish": meta.get("finish_reason") or info.get("finish_reason"),
                                "tokens_in": usage.get("input_tokens", 0),
                                "tokens_out": usage.get("output_tokens", 0),
                                "reasoning_tokens": (usage.get("output_token_details") or {}).get(
                                    "reasoning", 0
                                ),
                                "reply_chars": len(getattr(g, "text", "") or ""),
                                "usd": call_cost(meta),
                            }
                        )

            def on_llm_error(self, error, **kwargs):  # noqa: ANN001
                outer.calls.append({"error": redact(f"{type(error).__name__}: {error}")[:300]})

        self.calls: list[dict[str, Any]] = []
        self.handler = _Handler()


_call_log_var: contextvars.ContextVar[Any] = contextvars.ContextVar("research_loop_calls", default=None)
_call_hook_registered = False


def _register_call_hook() -> None:
    global _call_hook_registered
    if not _call_hook_registered:
        from langchain_core.tracers.context import register_configure_hook

        register_configure_hook(_call_log_var, inheritable=True)
        _call_hook_registered = True


class Pacer:
    """At most `per_second` starts in any one-second window, across every thread of the process.
    GPT-Researcher runs its searches in worker threads (asyncio.to_thread), so this is a lock and a
    blocking wait in the calling thread, never on the event loop (see patch_search_off_loop)."""

    def __init__(self, per_second: int, clock=time.monotonic, sleep=time.sleep) -> None:  # noqa: ANN001
        self.per_second = per_second
        self._clock = clock
        self._sleep = sleep
        self._starts: deque[float] = deque()
        self._lock = threading.Lock()

    def wait(self) -> None:
        while True:
            with self._lock:
                now = self._clock()
                while self._starts and now - self._starts[0] >= 1.0:
                    self._starts.popleft()
                if len(self._starts) < self.per_second:
                    self._starts.append(now)
                    return
                delay = 1.0 - (now - self._starts[0])
            self._sleep(delay)


# Exa allows 10 /search requests a second per key (docs.exa.ai rate limits). The service runs at
# most 2 instances (deploy/cloudbuild.yaml deploy-research-loop), each pacing its own searches to 4
# a second: 8 a second at most, under Exa's 10, with several sections searching at once.
EXA_SEARCHES_PER_SECOND = 4
EXA_PACER = Pacer(EXA_SEARCHES_PER_SECOND)
# A 429 from Exa is retried after 1, 2, 4 and 8 seconds (each retry paced again), then raised.
EXA_429_RETRIES = 4
EXA_BACKOFF_S = 1.0


def _rate_limited(exc: Exception) -> bool:
    # exa_py 2.x raises ValueError("Request failed with status code 429: ...") (exa_py/api.py).
    return "status code 429" in str(exc)


def paced_search(search, pacer: Pacer | None = None, sleep=time.sleep):  # noqa: ANN001
    """Calls search() when the pacer (the process-wide EXA_PACER) allows, retrying Exa's 429 with
    backoff."""
    for attempt in range(EXA_429_RETRIES + 1):
        (pacer or EXA_PACER).wait()
        try:
            return search()
        except Exception as exc:
            if attempt == EXA_429_RETRIES or not _rate_limited(exc):
                raise
            sleep(EXA_BACKOFF_S * 2**attempt)
    raise AssertionError("unreachable")


def exa_results(query: str, max_results: int, include_domains, client) -> list[dict[str, Any]]:
    """One Exa search with page text, mapped to GPT-Researcher's result shape; logs cost and pages."""
    response = paced_search(
        lambda: client.search(
            query,
            type="auto",
            num_results=max_results,
            include_domains=include_domains or None,
            exclude_domains=None if include_domains else EXCLUDED_DOMAINS,
            contents={"text": {"max_characters": EXA_TEXT_CHARS}},
        )
    )
    log = _request_log.get()
    out: list[dict[str, Any]] = []
    for r in getattr(response, "results", None) or []:
        url = getattr(r, "url", None)
        if not url:
            continue
        text = getattr(r, "text", None) or ""
        title = getattr(r, "title", None) or ""
        out.append({"href": url, "body": text[:500], "raw_content": text, "title": title})
        if log is not None:
            with log.lock:
                log.pages.setdefault(
                    url,
                    {
                        "url": url,
                        "title": title,
                        "text": text,
                        "published_date": getattr(r, "published_date", None),
                    },
                )
    if log is not None:
        cost = getattr(getattr(response, "cost_dollars", None), "total", None)
        with log.lock:
            log.searches += 1
            if cost is None:
                log.search_usd_known = False
            else:
                log.search_usd += float(cost)
    return out


def patch_exa_retriever() -> None:
    """GPT-Researcher 0.15.1's ExaSearch.search passes use_autoprompt to exa_py, which 2.x rejects;
    and it asks for no page text. This keeps the class (its __init__ reads EXA_API_KEY and builds
    the client) and replaces only search()."""
    from gpt_researcher.retrievers.exa.exa import ExaSearch

    def search(self, max_results: int = 10, **_ignored):
        return exa_results(self.query, max_results, self.query_domains, self.client)

    ExaSearch.search = search


def patch_search_off_loop() -> None:
    """GPT-Researcher 0.15.1 runs its sub-query searches in worker threads (skills/researcher.py
    _search_relevant_source_urls: asyncio.to_thread), but its first search per section
    (plan_research -> actions/query_processing.py get_search_results) calls the retriever's
    blocking search() on the event loop. With several sections in one process, and a search that
    may wait its turn at the pacer, that would stall every other section's model calls. This runs
    that search in a worker thread too (to_thread copies the context, so the request log follows)."""
    from gpt_researcher.skills import researcher as researcher_skill

    original = researcher_skill.get_search_results
    if getattr(original, "_research_loop", False):
        return

    async def get_search_results(query, retriever, query_domains=None, researcher=None):  # noqa: ANN001
        if "mcpretriever" in retriever.__name__.lower():
            return await original(query, retriever, query_domains, researcher=researcher)
        return await asyncio.to_thread(retriever(query, query_domains=query_domains).search)

    get_search_results._research_loop = True
    researcher_skill.get_search_results = get_search_results


# The section's last block when a figure it asked for is not in the sources (CEO ruling
# 2026-09-27: the written section never says what the sources do not give; the missing figures are
# listed here, and apps/api/src/free-form/not-found.ts cuts this block off and counts it).
NOT_FOUND_HEADING = "### Not found"


@dataclass
class SectionSpec:
    covers: str
    tables_wanted: list[str] = field(default_factory=list)
    must_include: list[str] = field(default_factory=list)


@dataclass
class SectionRequest:
    brief: str
    section_title: str
    section_spec: SectionSpec
    report_title: str
    region: str | None = None
    period: str | None = None
    currency: str | None = None
    max_words: int = 600
    include_pages: bool = False


def research_query(req: SectionRequest) -> str:
    """The research task GPT-Researcher plans its searches from (and searches once as written)."""
    parts = [f"{req.report_title}: {req.section_title} -- {req.section_spec.covers}"]
    if req.section_spec.must_include:
        parts.append("Figures needed: " + "; ".join(req.section_spec.must_include))
    hints = ", ".join(x for x in [req.region, req.period] if x)
    if hints:
        parts.append(f"({hints})")
    return ". ".join(parts)


def section_prompt(req: SectionRequest, today: datetime | None = None) -> str:
    """The writing prompt. GPT-Researcher appends "\\n\\nContext: {context}" (report_generation.py).
    The structure and citation rules follow its subtopic prompt (prompts.py
    generate_subtopic_report_prompt); the spec, the figure rules and the length are ours."""
    today = today or datetime.now(timezone.utc)
    spec = req.section_spec
    lines = [
        f'You are writing one section of a larger report, "{req.report_title}".',
        f"The report's brief: {req.brief}",
        "",
        f"Section: {req.section_title}",
        f"It must cover: {spec.covers}",
    ]
    if req.region or req.period or req.currency:
        lines.append(
            "Scope: "
            + "; ".join(
                f"{k} {v}"
                for k, v in [("region", req.region), ("period", req.period), ("currency", req.currency)]
                if v
            )
        )
    if spec.must_include:
        lines.append("Include these figures where the context gives them:")
        lines += [f"- {m}" for m in spec.must_include]
    if spec.tables_wanted:
        lines.append("Tables wanted (markdown tables):")
        lines += [f"- {t}" for t in spec.tables_wanted]
    lines += [
        "",
        "Rules:",
        f'- Write only the body of this section. Start with "## {req.section_title}" and use ### for'
        " sub-sections. No introduction, conclusion, summary or reference list: this section is part"
        " of a larger report.",
        "- Use only facts and figures from the Context below. Quote each figure as its source states"
        " it, with its unit, period and currency (keep lakh, crore and fiscal-year labels such as FY25"
        " as written). Do not calculate new figures.",
        "- Never write about what the sources do not give. A figure the Context lacks gets no"
        ' sub-section, no sentence (not "is not provided", "is not given", "is not available" or'
        ' "the sources do not give") and no table row or cell ("Not given", "n/a", "-"), even when'
        " this section must cover it: name it only in the Not found list at the end. Write only what"
        " the Context gives.",
        "- Every sentence that states a figure must end with the source it came from, as a markdown"
        " hyperlink to that source's exact URL from the Context, like this: ([Source name](url)).",
        "- In a table, add a Source column with the same markdown hyperlink in each row.",
        f"- Plain, direct English for a business reader. At most {req.max_words} words.",
        f"- Assume the current date is {today.strftime('%B %d, %Y')}.",
        f'- Last, if any figure this section asked for is not in the Context, end with a heading'
        f' exactly "{NOT_FOUND_HEADING}" and under it one bullet line ("- ") per missing figure,'
        " naming it in a few words. Nothing after that list. If every figure was found, leave the"
        " heading out.",
    ]
    return "\n".join(lines)


def model_usd(calls: list[dict[str, Any]]) -> float | None:
    """What the section's model calls cost as the model host charged them, summed; None when any
    call that came back carried no cost (the caller then prices the tokens itself)."""
    answered = [c for c in calls if "error" not in c]
    if not answered or any(c.get("usd") is None for c in answered):
        return None
    return round(sum(c["usd"] for c in answered), 6)


def ordered_sources(markdown: str, pages: dict[str, dict[str, Any]], visited: list[str]):
    """Sources in the order the section first cites them, then every other page the loop read."""
    urls = set(pages) | set(visited)
    first_cited = {u: markdown.find(f"]({u})") for u in urls}
    cited = sorted((at, u) for u, at in first_cited.items() if at >= 0)
    order = [u for _, u in cited] + sorted(u for u, at in first_cited.items() if at < 0)
    return [{"url": u, "title": (pages.get(u) or {}).get("title") or ""} for u in order]


async def write_section(
    req: SectionRequest, log: RequestLog | None = None, calls: CallLogHandler | None = None
) -> dict[str, Any]:
    """Runs GPT-Researcher for one section and returns POST /section's reply. `log` and `calls`,
    when given (app.py's /section, so it can read them back while the section is still running --
    for POST /section/{id}/cancel's reply, "cost incurred so far"), are filled in place instead of
    fresh ones; either way they are reset off the contextvar in `finally` below, which runs on a
    cancellation too."""
    apply_defaults()
    from gpt_researcher import GPTResearcher
    from langchain_core.callbacks import get_usage_metadata_callback

    patch_exa_retriever()
    patch_search_off_loop()
    patch_stream_cost()
    patch_stream_once_fields()
    patch_max_tokens()
    _register_call_hook()
    log = log if log is not None else RequestLog()
    calls = calls if calls is not None else CallLogHandler()
    token = _request_log.set(log)
    calls_token = _call_log_var.set(calls.handler)
    t0 = time.monotonic()
    try:
        with get_usage_metadata_callback() as usage_cb:
            researcher = GPTResearcher(
                query=research_query(req),
                report_type="custom_report",
                report_source="web",
                # Skips choose_agent (one model call) and keeps the voice plain.
                agent="Research analyst",
                role=(
                    "You are a research analyst writing a section of a business research report."
                    " You state figures exactly as your sources give them and cite each one."
                ),
                verbose=False,
            )
            await researcher.conduct_research()
            if not "".join(researcher.context or []).strip():
                # 0.15.1 would still call the writer on an empty context; 0.16.0 added this guard.
                raise RuntimeError("the research found no source material for this section")
            markdown = await researcher.write_report(custom_prompt=section_prompt(req))
        usage = [
            {
                "model": model,
                "tokens_in": int(u.get("input_tokens", 0)),
                "tokens_out": int(u.get("output_tokens", 0)),
            }
            for model, u in usage_cb.usage_metadata.items()
        ]
    finally:
        _request_log.reset(token)
        _call_log_var.reset(calls_token)

    smart = os.environ["SMART_LLM"].split(":", 1)[1]
    reply: dict[str, Any] = {
        "markdown": markdown,
        "sources": ordered_sources(markdown, log.pages, researcher.get_source_urls()),
        "model": smart,
        "tokens_in": sum(u["tokens_in"] for u in usage),
        "tokens_out": sum(u["tokens_out"] for u in usage),
        "elapsed_ms": int((time.monotonic() - t0) * 1000),
        "usage": usage,
        "model_usd": model_usd(calls.calls),
        "search_calls": log.searches,
        "search_usd": round(log.search_usd, 6) if log.search_usd_known else None,
        "calls": calls.calls,
    }
    if req.include_pages:
        reply["pages"] = list(log.pages.values())
    return reply


async def write_section_with_timeout(
    req: SectionRequest,
    timeout_s: float,
    log: RequestLog | None = None,
    calls: CallLogHandler | None = None,
) -> dict[str, Any]:
    return await asyncio.wait_for(write_section(req, log=log, calls=calls), timeout=timeout_s)
