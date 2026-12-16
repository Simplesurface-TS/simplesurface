"""No-network tests for the service's own request handling: python -m unittest test_app -v"""

import asyncio
import os
import unittest
from types import SimpleNamespace
from unittest import mock

from fastapi import HTTPException

import app
from app import CallerGone, SectionIn, SectionSpecIn, cancel_section, section, until_caller_gone


class CallerGoneTests(unittest.TestCase):
    def test_the_answer_comes_back_while_the_caller_waits(self):
        async def work():
            await asyncio.sleep(0.05)
            return {"markdown": "ok"}

        async def connected():
            return False

        out = asyncio.run(until_caller_gone(work(), connected, poll_s=0.01))
        self.assertEqual(out, {"markdown": "ok"})

    def test_a_hang_up_cancels_the_section(self):
        cancelled = []

        async def work():
            try:
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                cancelled.append(True)
                raise

        polls = []

        async def gone_on_second_poll():
            polls.append(1)
            return len(polls) >= 2

        async def run():
            with self.assertRaises(CallerGone):
                await until_caller_gone(work(), gone_on_second_poll, poll_s=0.01)
            await asyncio.sleep(0)  # let the cancelled task run its except block

        asyncio.run(run())
        self.assertEqual(cancelled, [True])

    def test_a_failure_in_the_section_is_raised_as_it_was(self):
        async def work():
            raise RuntimeError("the research found no source material for this section")

        async def connected():
            return False

        with self.assertRaises(RuntimeError):
            asyncio.run(until_caller_gone(work(), connected, poll_s=0.01))


def _fake_request(disconnected: bool = False):
    async def is_disconnected():
        return disconnected

    return SimpleNamespace(is_disconnected=is_disconnected)


def _section_body(request_id: str | None = None) -> SectionIn:
    return SectionIn(
        brief="b",
        section_title="t",
        section_spec=SectionSpecIn(covers="c"),
        report_title="r",
        request_id=request_id,
    )


class CancelEndpointTests(unittest.TestCase):
    """POST /section/{request_id}/cancel: Stop reaching the research service (2026-09-27)."""

    def setUp(self):
        env = mock.patch.dict(
            os.environ, {"EXA_API_KEY": "x", "OPENAI_API_KEY": "y", "OPENROUTER_API_KEY": "z"}
        )
        env.start()
        self.addCleanup(env.stop)
        app._sections.clear()

    def test_cancel_a_running_fake_section_stops_it_and_the_section_call_reports_the_spend(self):
        async def fake_write(_req, _timeout_s, log=None, calls=None):
            # What the section spent before Stop: two searches and one answered model call.
            if log is not None:
                log.searches = 2
                log.search_usd = 0.014
            if calls is not None:
                calls.calls.append({"usd": 0.05})
            try:
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                raise
            return {"markdown": "should never get here"}  # pragma: no cover

        async def run():
            with mock.patch.object(app, "write_section_with_timeout", fake_write):
                task = asyncio.ensure_future(section(_section_body("r1:s1:1"), _fake_request()))
                await asyncio.sleep(0.05)  # let it start and register itself
                self.assertIn("r1:s1:1", app._sections)

                result = await cancel_section("r1:s1:1")
                self.assertEqual(
                    result,
                    {"cancelled": True, "model_usd": 0.05, "search_usd": 0.014, "search_calls": 2},
                )

                with self.assertRaises(HTTPException) as ctx:
                    await task
                self.assertEqual(ctx.exception.status_code, 499)
                self.assertEqual(
                    ctx.exception.detail,
                    {
                        "message": "the section was stopped",
                        "model_usd": 0.05,
                        "search_usd": 0.014,
                        "search_calls": 2,
                    },
                )
                # Cancelling (or finishing) always drops the section from the registry.
                self.assertNotIn("r1:s1:1", app._sections)

        asyncio.run(run())

    def test_cancel_of_an_unknown_id_is_a_404(self):
        async def run():
            with self.assertRaises(HTTPException) as ctx:
                await cancel_section("no-such-request-id")
            self.assertEqual(ctx.exception.status_code, 404)

        asyncio.run(run())

    def test_a_section_that_finishes_on_its_own_leaves_nothing_left_to_cancel(self):
        async def fake_write(_req, _timeout_s, log=None, calls=None):
            return {"markdown": "ok"}

        async def run():
            with mock.patch.object(app, "write_section_with_timeout", fake_write):
                out = await section(_section_body("r1:s2:1"), _fake_request())
                self.assertEqual(out, {"markdown": "ok"})
                self.assertNotIn("r1:s2:1", app._sections)
                with self.assertRaises(HTTPException) as ctx:
                    await cancel_section("r1:s2:1")
                self.assertEqual(ctx.exception.status_code, 404)

        asyncio.run(run())

    def test_a_section_sent_without_a_request_id_is_simply_not_cancellable(self):
        async def fake_write(_req, _timeout_s, log=None, calls=None):
            return {"markdown": "ok"}

        async def run():
            with mock.patch.object(app, "write_section_with_timeout", fake_write):
                out = await section(_section_body(None), _fake_request())
                self.assertEqual(out, {"markdown": "ok"})
                self.assertEqual(app._sections, {})

        asyncio.run(run())


if __name__ == "__main__":
    unittest.main()
