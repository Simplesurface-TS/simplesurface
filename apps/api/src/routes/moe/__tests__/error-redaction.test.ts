/**
 * Sprint 16.10-B''' — internal error redaction tests.
 *
 * Pin the contract that internal infrastructure error messages MUST
 * NOT leak into the chat surface. Joshua's QA pass on 2026-05-04
 * caught the analyst seeing "row-level security policy violation on
 * skill_runs" rendered verbatim in the chat — a copy + security-
 * disclosure issue that leaks the table name + auth model.
 *
 * The redactor is conservative — only RLS / DB / auth / API-key
 * patterns get scrubbed. Application errors (input validation,
 * ambiguous prompts) pass through unchanged so Claude can still give
 * the analyst meaningful guidance.
 *
 * If a new internal error pattern appears in production, add it to
 * `INTERNAL_ERROR_PATTERNS` in orchestrator.ts and add a test case
 * here.
 */

import { describe, expect, it } from "vitest";
import { redactInternalErrorForChat } from "../orchestrator.js";

describe("redactInternalErrorForChat (Sprint 16.10-B''')", () => {
  describe("redacts internal infrastructure errors", () => {
    it.each([
      "new row violates row-level security policy for table skill_runs",
      "row-level security policy violation on skill_runs",
      "row level security policy violation",
      "permission denied for table workspace_members",
      "permission denied for table workspace_facts",
      "SQLSTATE 42501: insufficient_privilege",
      "FATAL pg_hba.conf entry rejected connection",
      "Postgres connection lost: ECONNREFUSED",
      "Drizzle: query failed",
      "API call failed: api.anthropic.com returned 500",
      "Auth failed: sk-ant-api03-leaked-key-fragment",
      "policy violation on skill_runs INSERT",
    ])("redacts %j", (msg) => {
      const out = redactInternalErrorForChat(msg);
      expect(out, `should redact: ${msg}`).not.toEqual(msg);
      expect(out).toMatch(/internal error/i);
      // The redacted message should NOT contain any of the leaked
      // tokens that triggered the redaction.
      expect(out).not.toMatch(/skill_runs|workspace_members|row-level|policy violation|sk-/i);
    });
  });

  describe("2c — registry-tool context-wiring throws never reach the model verbatim", () => {
    // These fire only when the orchestrator failed to thread db / userId /
    // workspaceId / source-registry onto the tool context. The model can't
    // recover and must never paraphrase one to an analyst. See the
    // fail/tool-context-wiring matrix cell + tool-exit-codes.test.ts.
    it.each([
      "read_block_requires_db_in_context",
      "read_block_requires_userId_in_context",
      "read_block_requires_workspaceId_in_context",
      "read_document_requires_db_in_context",
      "read_document_requires_userId_in_context",
      "read_document_requires_workspaceId_in_context",
      "read_pdf_requires_db_in_context",
      "read_pdf_requires_userId_in_context",
      "read_pdf_requires_workspaceId_in_context",
      "web_search_requires_source_registry_in_context_state",
    ])("redacts %j", (msg) => {
      const out = redactInternalErrorForChat(msg);
      expect(out, `should redact: ${msg}`).not.toEqual(msg);
      expect(out).toMatch(/internal error/i);
      expect(out).not.toMatch(/_requires_|_in_context/);
    });

    it("does NOT redact web_search_requires_query_or_deep_read_url (a real, model-recoverable failure)", () => {
      const msg = "web_search_requires_query_or_deep_read_url";
      // No `_in_context` — the model just needs to re-call with a query. This
      // is a genuine (Tier 3) failure mode, not a wiring bug; it keeps its
      // own matrix cell (fail/web-search-missing-query) and must pass through
      // so the model can act on it.
      expect(redactInternalErrorForChat(msg)).toEqual(msg);
    });
  });

  describe("passes application errors through unchanged", () => {
    it.each([
      "skill_input_validation_failed: research — n: must be at most 10",
      "skill_input_validation_failed: market-sizing — geography.country: ISO-3166 country code (2 or 3 uppercase letters)",
      "Could not extract market scope from prompt — please rephrase with more detail.",
      "Refusal: insufficient_public_data — no public players found in 'thermal printer ribbon spools (AT)'",
      "Anthropic API rate limit — backing off for 30s",
      "Network timeout while fetching tatapower.com",
      "skill_not_found: forecast",
      "Tool input parse error: expected number for `n`, got string '5'",
    ])("passes through %j", (msg) => {
      expect(redactInternalErrorForChat(msg)).toEqual(msg);
    });
  });

  describe("edge cases", () => {
    it("passes empty string through unchanged", () => {
      expect(redactInternalErrorForChat("")).toEqual("");
    });

    it("passes a generic JS error through unchanged", () => {
      expect(redactInternalErrorForChat("Cannot read property 'foo' of undefined")).toEqual(
        "Cannot read property 'foo' of undefined"
      );
    });

    it("redacts even when the leaking token is mid-sentence inside otherwise-fine prose", () => {
      const msg =
        "Something went wrong while building the answer: permission denied for table moe_sources during an internal config issue.";
      const out = redactInternalErrorForChat(msg);
      expect(out).not.toEqual(msg);
      expect(out).not.toMatch(/permission denied for table/);
    });
  });
});
