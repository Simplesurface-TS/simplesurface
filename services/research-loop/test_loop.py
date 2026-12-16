"""No-network tests for the research loop's own parts: python -m unittest test_loop -v"""

import json
import os
import time
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace

import loop


def request(**kw):
    base = dict(
        brief="India electric two-wheelers, market section",
        section_title="Market size and growth",
        section_spec=loop.SectionSpec(
            covers="sales by fiscal year",
            tables_wanted=["Sales by fiscal year, FY22-FY26"],
            must_include=["E2W sales FY2025 (units)"],
        ),
        report_title="India electric two-wheelers",
        region="India",
        period="FY2022-FY2026",
        currency="INR",
        max_words=500,
    )
    base.update(kw)
    return loop.SectionRequest(**base)


class FakeExa:
    def __init__(self, cost=0.008):
        self.calls = []
        self.cost = cost

    def search(self, query, **kw):
        self.calls.append((query, kw))
        r = SimpleNamespace(url="https://a.example/x", title="A", text="E2W sales were 11.5 lakh.", published_date="2025-04-02")
        cost = SimpleNamespace(total=self.cost) if self.cost is not None else None
        return SimpleNamespace(results=[r, SimpleNamespace(url=None)], cost_dollars=cost)


MODEL = "deepseek/deepseek-v4-pro-0813"


def openrouter_transport(seen, finish_on_usage_chunk=False):
    """An httpx transport answering like OpenRouter: a whole reply, or a stream whose last chunk
    carries the usage (with cost). OpenRouter's usage chunk repeats the finish_reason in a choice
    (finish_on_usage_chunk); without it, the usage chunk has no choices. Records each request body
    in `seen`."""
    import httpx

    usage = {"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12}

    def handler(request):
        body = json.loads(request.content)
        seen.append(body)
        base = {"id": "gen-1", "created": 1, "model": MODEL}
        if not body.get("stream"):
            reply = {
                **base,
                "object": "chat.completion",
                "choices": [
                    {"index": 0, "message": {"role": "assistant", "content": "plan"}, "finish_reason": "stop"}
                ],
                "usage": {**usage, "cost": 0.0025},
            }
            return httpx.Response(200, json=reply)
        chunks = [
            {"choices": [{"index": 0, "delta": {"role": "assistant", "content": "Hi"}, "finish_reason": None}]},
            {"choices": [{"index": 0, "delta": {"content": ""}, "finish_reason": "stop"}]},
            {
                "choices": (
                    [{"index": 0, "delta": {"content": ""}, "finish_reason": "stop"}]
                    if finish_on_usage_chunk
                    else []
                ),
                "usage": {**usage, "cost": 0.0125, "completion_tokens_details": {"reasoning_tokens": 0}},
            },
        ]
        sse = "".join(
            f"data: {json.dumps({**base, 'object': 'chat.completion.chunk', **c})}\n\n" for c in chunks
        )
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, text=sse + "data: [DONE]\n\n")

    return httpx.MockTransport(handler)


class LoopTests(unittest.TestCase):
    def test_defaults_are_open_models_through_openrouter_and_exa(self):
        for k in loop.DEFAULTS:
            os.environ.pop(k, None)
        loop.apply_defaults()
        self.assertEqual(os.environ["RETRIEVER"], "exa")
        self.assertEqual(os.environ["OPENAI_BASE_URL"], "https://openrouter.ai/api/v1")
        self.assertEqual(os.environ["SMART_LLM"], "openai:deepseek/deepseek-v4-pro-0813")
        self.assertEqual(os.environ["STRATEGIC_LLM"], "openai:deepseek/deepseek-v4-pro-0813")
        self.assertEqual(os.environ["FAST_LLM"], "openai:deepseek/deepseek-v4-flash-0731")
        self.assertEqual(os.environ["EMBEDDING"], "openrouter:baai/bge-m3")
        self.assertNotIn("text-embedding", os.environ["EMBEDDING"])
        kwargs = json.loads(os.environ["LLM_KWARGS"])
        self.assertTrue(kwargs["stream_usage"])
        self.assertEqual(
            kwargs["extra_body"],
            {
                "reasoning": {"enabled": False},
                "provider": {"data_collection": "deny", "allow_fallbacks": True, "sort": "throughput"},
            },
        )

    def test_both_call_paths_send_the_openrouter_body_and_log_what_each_call_cost(self):
        import asyncio

        import httpx
        from langchain_openai import ChatOpenAI

        seen = []
        llm = ChatOpenAI(
            model=MODEL,
            api_key="k",
            base_url="http://openrouter.test/api/v1",
            http_async_client=httpx.AsyncClient(transport=openrouter_transport(seen)),
            **json.loads(loop.DEFAULTS["LLM_KWARGS"]),
        )
        loop.patch_stream_cost()
        loop.patch_stream_cost()  # a second patch does not wrap twice
        loop._register_call_hook()
        calls = loop.CallLogHandler()
        token = loop._call_log_var.set(calls.handler)

        async def both():
            await llm.ainvoke("plan this")  # the planner: one reply
            return "".join([c.content async for c in llm.astream("write this")])  # the writer: streamed

        try:
            streamed = asyncio.run(both())
        finally:
            loop._call_log_var.reset(token)
        self.assertEqual(streamed, "Hi")
        self.assertEqual(len(seen), 2)
        for body in seen:
            self.assertEqual(body["reasoning"], {"enabled": False})
            self.assertEqual(body["provider"]["data_collection"], "deny")
            self.assertEqual(body["model"], MODEL)
        self.assertEqual([c["usd"] for c in calls.calls], [0.0025, 0.0125])
        self.assertEqual(calls.calls[1]["reasoning_tokens"], 0)
        self.assertEqual(loop.model_usd(calls.calls), 0.015)

    def test_a_streamed_call_logs_its_model_and_finish_once_and_its_cost_once(self):
        import asyncio

        import httpx
        from langchain_openai import ChatOpenAI

        seen = []
        llm = ChatOpenAI(
            model=MODEL,
            api_key="k",
            base_url="http://openrouter.test/api/v1",
            http_async_client=httpx.AsyncClient(
                transport=openrouter_transport(seen, finish_on_usage_chunk=True)
            ),
            **json.loads(loop.DEFAULTS["LLM_KWARGS"]),
        )
        loop.patch_stream_cost()
        loop.patch_stream_once_fields()
        loop.patch_stream_once_fields()  # a second patch does not wrap twice
        loop._register_call_hook()
        calls = loop.CallLogHandler()
        token = loop._call_log_var.set(calls.handler)

        async def write():
            return "".join([c.content async for c in llm.astream("write this")])

        try:
            self.assertEqual(asyncio.run(write()), "Hi")
        finally:
            loop._call_log_var.reset(token)
        self.assertEqual(len(calls.calls), 1)
        self.assertEqual(calls.calls[0]["model"], MODEL)
        self.assertEqual(calls.calls[0]["finish"], "stop")
        self.assertEqual(calls.calls[0]["usd"], 0.0125)
        self.assertEqual(calls.calls[0]["tokens_out"], 2)

    def test_the_planner_call_carries_max_tokens(self):
        import asyncio

        import httpx
        from gpt_researcher.actions import query_processing

        loop.apply_defaults()
        loop.patch_max_tokens()
        loop.patch_max_tokens()  # a second patch does not wrap twice
        seen = []
        cfg = SimpleNamespace(
            strategic_llm_model=MODEL,
            strategic_llm_provider="openai",
            strategic_token_limit=int(os.environ["STRATEGIC_TOKEN_LIMIT"]),
            smart_llm_model=MODEL,
            smart_llm_provider="openai",
            smart_token_limit=8000,
            temperature=0.4,
            max_iterations=3,
            llm_kwargs={
                "api_key": "k",
                "http_async_client": httpx.AsyncClient(transport=openrouter_transport(seen)),
                "extra_body": loop.OPENROUTER_BODY,
            },
        )
        base_url = os.environ.get("OPENAI_BASE_URL")
        os.environ["OPENAI_BASE_URL"] = "http://openrouter.test/api/v1"
        try:
            asyncio.run(
                query_processing.generate_sub_queries(
                    "India e2w market", "", "custom_report", [], cfg
                )
            )
        finally:
            if base_url is None:
                os.environ.pop("OPENAI_BASE_URL", None)
            else:
                os.environ["OPENAI_BASE_URL"] = base_url
        self.assertEqual(len(seen), 1)  # answered first time: no 402, no fallback
        # langchain-openai sends max_tokens as max_completion_tokens (chat_models/base.py); OpenRouter
        # honours it: on the recorded run the planner's retry with 4,000 was answered at once.
        self.assertEqual(seen[0]["max_completion_tokens"], 1000)
        self.assertEqual(loop.DEFAULTS["STRATEGIC_TOKEN_LIMIT"], "1000")

    def test_no_chat_model_is_built_without_max_tokens(self):
        from gpt_researcher.llm_provider.generic.base import GenericLLMProvider

        loop.apply_defaults()
        loop.patch_max_tokens()
        provider = GenericLLMProvider.from_provider(
            "openai", model=MODEL, api_key="k", max_tokens=None, verbose=False
        )
        self.assertEqual(provider.llm.max_tokens, int(os.environ["SMART_TOKEN_LIMIT"]))
        kept = GenericLLMProvider.from_provider("openai", model=MODEL, api_key="k", max_tokens=321)
        self.assertEqual(kept.llm.max_tokens, 321)

    def test_pacer_lets_four_start_in_any_second(self):
        clock = [0.0]
        waits = []

        def sleep(s):
            waits.append(round(s, 6))
            clock[0] += s

        pacer = loop.Pacer(4, clock=lambda: clock[0], sleep=sleep)
        starts = []
        for _ in range(9):
            pacer.wait()
            starts.append(round(clock[0], 6))
        self.assertEqual(starts, [0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0, 2.0])
        for i, t in enumerate(starts):
            self.assertLessEqual(sum(1 for u in starts if t <= u < t + 1.0), 4, i)
        self.assertEqual(loop.EXA_SEARCHES_PER_SECOND, 4)

    def test_pacer_holds_across_threads(self):
        import threading

        pacer = loop.Pacer(4)
        starts = []
        lock = threading.Lock()

        def one():
            pacer.wait()
            with lock:
                starts.append(time.monotonic())

        threads = [threading.Thread(target=one) for _ in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        starts.sort()
        # The fifth start waits for the first to leave the one-second window.
        self.assertGreaterEqual(starts[4] - starts[0], 0.99)

    def test_exa_429_is_retried_with_backoff_then_raised(self):
        free = SimpleNamespace(wait=lambda: None)
        slept = []
        answers = [ValueError("Request failed with status code 429: slow down")] * 2 + ["ok"]

        def search():
            a = answers.pop(0)
            if isinstance(a, Exception):
                raise a
            return a

        self.assertEqual(loop.paced_search(search, pacer=free, sleep=slept.append), "ok")
        self.assertEqual(slept, [1.0, 2.0])

        def always_429():
            raise ValueError("Request failed with status code 429: slow down")

        slept.clear()
        with self.assertRaises(ValueError):
            loop.paced_search(always_429, pacer=free, sleep=slept.append)
        self.assertEqual(slept, [1.0, 2.0, 4.0, 8.0])

        def bad_key():
            raise ValueError("Request failed with status code 401: bad key")

        slept.clear()
        with self.assertRaises(ValueError):
            loop.paced_search(bad_key, pacer=free, sleep=slept.append)
        self.assertEqual(slept, [])

    def test_every_exa_search_goes_through_the_pacer(self):
        passed = []
        pacer = loop.EXA_PACER
        loop.EXA_PACER = SimpleNamespace(wait=lambda: passed.append(1))
        try:
            loop.exa_results("q", 5, None, FakeExa())
        finally:
            loop.EXA_PACER = pacer
        self.assertEqual(passed, [1])

    def test_the_first_search_runs_off_the_event_loop(self):
        import asyncio
        import threading

        from gpt_researcher.skills import researcher as researcher_skill

        loop.patch_search_off_loop()
        loop.patch_search_off_loop()  # a second patch does not wrap twice
        where = []

        class Retriever:
            def __init__(self, query, query_domains=None):
                self.query = query

            def search(self):
                where.append(threading.get_ident())
                return [{"href": "https://a.example"}]

        async def run():
            where.append(threading.get_ident())
            return await researcher_skill.get_search_results("q", Retriever, [])

        self.assertEqual(asyncio.run(run()), [{"href": "https://a.example"}])
        self.assertNotEqual(where[0], where[1])

    def test_model_usd_is_none_when_an_answered_call_has_no_cost(self):
        self.assertIsNone(loop.model_usd([{"usd": 0.01}, {"usd": None}]))
        self.assertEqual(loop.model_usd([{"usd": 0.01}, {"error": "RateLimitError: 429"}]), 0.01)
        self.assertIsNone(loop.model_usd([]))

    def test_prompt_carries_the_spec_and_the_citation_rule(self):
        p = loop.section_prompt(request(), today=datetime(2026, 9, 26, tzinfo=timezone.utc))
        self.assertIn('Start with "## Market size and growth"', p)
        self.assertIn("- E2W sales FY2025 (units)", p)
        self.assertIn("- Sales by fiscal year, FY22-FY26", p)
        self.assertIn("([Source name](url))", p)
        self.assertIn("At most 500 words", p)
        self.assertIn("September 26, 2026", p)

    def test_prompt_lists_missing_figures_under_not_found_never_in_the_text(self):
        p = loop.section_prompt(request())
        self.assertIn('exactly "### Not found"', p)
        self.assertIn("Never write about what the sources do not give", p)
        self.assertIn("A figure the Context lacks gets no sub-section, no sentence", p)
        self.assertNotIn("say plainly that the sources do not give it", p)

    def test_research_query(self):
        q = loop.research_query(request())
        self.assertIn("Market size and growth -- sales by fiscal year", q)
        self.assertIn("Figures needed: E2W sales FY2025 (units)", q)

    def test_exa_results_map_shape_and_log_cost_and_pages(self):
        log = loop.RequestLog()
        token = loop._request_log.set(log)
        try:
            client = FakeExa()
            out = loop.exa_results("q", 5, None, client)
            loop.exa_results("q2", 5, ["gov.in"], FakeExa(cost=None))
        finally:
            loop._request_log.reset(token)
        self.assertEqual(out[0]["href"], "https://a.example/x")
        self.assertEqual(out[0]["raw_content"], "E2W sales were 11.5 lakh.")
        self.assertEqual(len(out), 1)
        kw = client.calls[0][1]
        self.assertEqual(kw["contents"], {"text": {"max_characters": loop.EXA_TEXT_CHARS}})
        self.assertIn("reddit.com", kw["exclude_domains"])
        self.assertEqual(log.searches, 2)
        self.assertFalse(log.search_usd_known)
        self.assertAlmostEqual(log.search_usd, 0.008)
        self.assertEqual(list(log.pages), ["https://a.example/x"])

    def test_sources_cited_first_in_order(self):
        md = "B ([b](https://b.example)). A ([a](https://a.example))."
        pages = {u: {"title": u[8]} for u in ["https://a.example", "https://b.example", "https://c.example"]}
        out = loop.ordered_sources(md, pages, ["https://d.example"])
        self.assertEqual(
            [s["url"] for s in out],
            ["https://b.example", "https://a.example", "https://c.example", "https://d.example"],
        )

    def test_patch_replaces_only_search(self):
        from gpt_researcher.retrievers.exa.exa import ExaSearch

        loop.patch_exa_retriever()
        fake = SimpleNamespace(query="q", query_domains=None, client=FakeExa())
        self.assertEqual(ExaSearch.search(fake, max_results=3)[0]["href"], "https://a.example/x")
        self.assertEqual(fake.client.calls[0][1]["num_results"], 3)

    def test_call_log_records_each_model_call(self):
        import asyncio

        from langchain_core.language_models.fake_chat_models import FakeListChatModel

        loop._register_call_hook()
        calls = loop.CallLogHandler()
        token = loop._call_log_var.set(calls.handler)
        try:
            asyncio.run(FakeListChatModel(responses=["hello"]).ainvoke("hi"))
        finally:
            loop._call_log_var.reset(token)
        self.assertEqual(len(calls.calls), 1)
        self.assertEqual(calls.calls[0]["reply_chars"], 5)

    def test_redact(self):
        os.environ["EXA_API_KEY"] = "k-123"
        try:
            self.assertEqual(loop.redact("bad key k-123"), "bad key [EXA_API_KEY]")
        finally:
            del os.environ["EXA_API_KEY"]


if __name__ == "__main__":
    unittest.main()
