"""research-loop: a small FastAPI service around GPT-Researcher that writes ONE report section.

POST /section  -> { markdown, sources, model, tokens_in, tokens_out, elapsed_ms, usage, model_usd,
                    search_calls, search_usd, calls, pages? }
POST /section/{request_id}/cancel -> { cancelled, model_usd, search_usd, search_calls }
GET  /healthz  -> { ok, keys: { exa, llm, embedding }, ... }   (whether each key is SET, never its value)

The caller (apps/api/src/free-form/section.ts httpLoopClient) extracts every number from the
markdown, re-reads each cited page and grades it. Keys come from the environment only
(EXA_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY); nothing here logs or returns them.

Stop reaching this service (2026-09-27): a whole report's Stop (apps/api/src/engine-runs/
report-run.ts) aborts the job's own HTTP calls, but on Cloud Run that client hang-up does not reach
this container -- `until_caller_gone` below (request.is_disconnected) never fires, and a section
already in flight ran to completion, spending model and search money for nothing. So the job now
sends a `request_id` with each POST /section and, on Stop, calls POST /section/{request_id}/cancel
for every section still running: `_sections` below keeps each request's asyncio Task (plus its
RequestLog and CallLogHandler, so a cancelled call's reply can still say what it spent), and cancel
cancels that Task directly -- no dependence on the client connection at all.
"""

from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import Awaitable, Callable
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, Field

from loop import (
    CallLogHandler,
    RequestLog,
    SectionRequest,
    SectionSpec,
    apply_defaults,
    model_usd,
    redact,
    write_section_with_timeout,
)

apply_defaults()
logger = logging.getLogger("research-loop")
SECTION_TIMEOUT_S = float(os.environ.get("SECTION_TIMEOUT_S", "900"))

app = FastAPI(title="research-loop", version="0.1.0")

# Every section currently running, by the caller's request_id (POST /section's body): its Task
# (so /cancel can cancel it) and the RequestLog/CallLogHandler write_section is filling as it runs
# (so /cancel, and the cancelled /section call itself, can say what it spent so far). A dict, never
# touched across an `await`, so plain get/set/pop from the one event loop thread is enough.
_sections: dict[str, tuple[asyncio.Task, RequestLog, CallLogHandler]] = {}


def _known_cost(log: RequestLog, calls: CallLogHandler) -> dict[str, Any]:
    """What a section has spent so far, in the same shape write_section's own reply uses
    (model_usd, search_usd, search_calls) -- null where it isn't known yet, never guessed."""
    with log.lock:
        search_usd = round(log.search_usd, 6) if log.search_usd_known else None
        search_calls = log.searches
    return {"model_usd": model_usd(calls.calls), "search_usd": search_usd, "search_calls": search_calls}


class CallerGone(Exception):
    """The caller hung up before the section was written."""


async def until_caller_gone(
    work: Awaitable[Any], is_disconnected: Callable[[], Awaitable[bool]], poll_s: float = 1.0
) -> Any:
    """Runs `work`, cancelling it when the caller hangs up. The engine job aborts a section's call
    when Stop is pressed (apps/api/src/engine-runs/report-run.ts); without this the section would go
    on searching and writing, and spending, for minutes with no one to take the answer."""
    task = asyncio.ensure_future(work)
    try:
        while True:
            done, _ = await asyncio.wait({task}, timeout=poll_s)
            if done:
                return task.result()
            if await is_disconnected():
                raise CallerGone()
    finally:
        if not task.done():
            task.cancel()


class SectionSpecIn(BaseModel):
    covers: str = Field(min_length=1)
    tables_wanted: list[str] = []
    must_include: list[str] = []


class SectionIn(BaseModel):
    brief: str = Field(min_length=1)
    section_title: str = Field(min_length=1)
    section_spec: SectionSpecIn
    report_title: str = Field(min_length=1)
    region: str | None = None
    period: str | None = None
    currency: str | None = None
    max_words: int = Field(default=600, ge=100, le=5000)
    include_pages: bool = False
    # The caller's own id for this call (apps/api/src/free-form/section.ts: `<runId>:<sectionId>:
    # <attempt>`), so a later POST /section/{request_id}/cancel can find and cancel this section's
    # Task. Optional: a lone-section run (no report) has nothing to cancel it with and need not send
    # one.
    request_id: str | None = None


@app.get("/healthz")
def healthz() -> dict:
    return {
        "ok": True,
        "keys": {
            "exa": bool(os.environ.get("EXA_API_KEY")),
            "llm": bool(os.environ.get("OPENAI_API_KEY")),
            "embedding": bool(os.environ.get("OPENROUTER_API_KEY")),
        },
        "models": {
            "fast": os.environ.get("FAST_LLM"),
            "smart": os.environ.get("SMART_LLM"),
            "strategic": os.environ.get("STRATEGIC_LLM"),
            "embedding": os.environ.get("EMBEDDING"),
        },
        "retriever": os.environ.get("RETRIEVER"),
    }


@app.post("/section")
async def section(body: SectionIn, request: Request) -> dict:
    missing = [k for k in ("EXA_API_KEY", "OPENAI_API_KEY") if not os.environ.get(k)]
    if os.environ.get("EMBEDDING", "").startswith("openrouter:") and not os.environ.get(
        "OPENROUTER_API_KEY"
    ):
        missing.append("OPENROUTER_API_KEY")
    if missing:
        raise HTTPException(status_code=503, detail=f"not set: {', '.join(missing)}")
    req = SectionRequest(
        brief=body.brief,
        section_title=body.section_title,
        section_spec=SectionSpec(**body.section_spec.model_dump()),
        report_title=body.report_title,
        region=body.region,
        period=body.period,
        currency=body.currency,
        max_words=body.max_words,
        include_pages=body.include_pages,
    )
    log = RequestLog()
    calls = CallLogHandler()
    task: asyncio.Task = asyncio.ensure_future(
        write_section_with_timeout(req, SECTION_TIMEOUT_S, log=log, calls=calls)
    )
    if body.request_id:
        _sections[body.request_id] = (task, log, calls)
    try:
        return await until_caller_gone(task, request.is_disconnected)
    except CallerGone:
        logger.info("caller hung up; section %r cancelled", body.section_title)
        raise HTTPException(status_code=499, detail="the caller hung up; the section was cancelled")
    except asyncio.CancelledError:
        # POST /section/{request_id}/cancel cancelled this Task directly (the client hang-up that
        # CallerGone above watches for does not reach this container on Cloud Run -- that's the
        # whole reason /cancel exists). A clear, distinct status the job's loop client maps to
        # "stopped" rather than a failure, carrying whatever this section had spent before it was
        # cancelled.
        logger.info("section %r cancelled by request", body.section_title)
        raise HTTPException(
            status_code=499,
            detail={"message": "the section was stopped", **_known_cost(log, calls)},
        ) from None
    except TimeoutError:
        raise HTTPException(status_code=504, detail=f"section took over {SECTION_TIMEOUT_S:.0f} s")
    except Exception as exc:  # the caller records the failure
        logger.error("section failed: %s", redact(f"{type(exc).__name__}: {exc}"))
        raise HTTPException(status_code=502, detail=redact(f"{type(exc).__name__}: {exc}")[:500])
    finally:
        if body.request_id:
            _sections.pop(body.request_id, None)


@app.post("/section/{request_id}/cancel")
async def cancel_section(request_id: str) -> dict:
    """Cancels a running section's asyncio Task directly -- no dependence on the caller's HTTP
    connection (see the module docstring). 404 when the id is unknown: already finished, already
    cancelled, or never sent with a request_id."""
    entry = _sections.get(request_id)
    if entry is None:
        raise HTTPException(status_code=404, detail=f"no running section for {request_id!r}")
    task, log, calls = entry
    task.cancel()
    return {"cancelled": True, **_known_cost(log, calls)}

