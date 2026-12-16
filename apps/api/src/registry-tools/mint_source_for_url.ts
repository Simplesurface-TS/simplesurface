/**
 * Moe tool: `mint_source_for_url` — Citation-Parity M1 (2026-05-21).
 *
 * # Why this exists
 *
 * Pre-M1, only the `web_search` tool (and `recordSource` calls inside
 * skill handlers) could create `workspace_sources` rows. Moe could
 * reference scraped URLs by their session-scoped `s1`/`s2` ids via
 * the `cite` tool, but those don't resolve to a `workspace_sources.id`
 * — which is what the canvas's CitationPill needs to open the source
 * pane.
 *
 * The audit (2026-05-21) called this a parity gap: a Research-skill
 * table renders `[1]` pills that open the pane; a Moe-spawned table
 * via `spawn_canvas_block` couldn't, because Moe had no path to mint
 * a source row from a URL. This tool closes the gap.
 *
 * # Design
 *
 * - Idempotent on URL. Repeated calls for the same URL return the
 *   same `workspace_sources.id` — safe to call once per unique URL
 *   when building a table, or to call defensively before every cite.
 * - No Exa Contents scrape on mint. The body_text stays null; Phase
 *   1.7's lazy backfill (`POST /sources/:id/snapshot`) fetches the
 *   markdown when the analyst first opens the pane. Keeps the chat
 *   hot-path cheap.
 * - Workspace-scoped via `withRLS` — same gate every Moe DB write
 *   passes through (see `cite.ts`).
 * - Returns a structured `{ source_id, url, title }` payload Moe can
 *   thread directly into `spawn_canvas_block`'s
 *   `row.citations[colId]` field.
 *
 * # When Moe should call this
 *
 * After a `web_search` (every search result URL already has a
 * `workspace_sources` row courtesy of web_search's eager
 * `recordSource` — but Moe doesn't know that row's UUID; calling
 * `mint_source_for_url` is the idempotent way to retrieve it). Also
 * for URLs the analyst pasted into chat, or URLs Moe found in a
 * `read_*` tool's body.
 */

import { z } from "zod";
import { createWorkspaceKnowledge } from "@simplesurface/knowledge";

import type { ToolExecutionContext } from "@simplesurface/registry";
import { addSpanAttributes } from "../lib/telemetry-helpers.js";
import { withRLS } from "../db/with-rls.js";
import type { Database } from "../db/index.js";
import { classifyDomainTier, loadSoftDenyDomains } from "../lib/source-quality.js";

const mintSourceForUrlInputSchema = z.object({
  url: z
    .string()
    .url()
    .describe(
      "The absolute URL of the source. Must include the scheme (https:// or http://). Idempotent on this value — calling twice with the same URL returns the same source_id."
    ),
  title: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe(
      "Optional human-readable title for the source (e.g. the page <title>). Surfaces as the pill's hover tooltip and the source-pane heading."
    ),
});

type MintSourceForUrlInput = z.infer<typeof mintSourceForUrlInputSchema>;

interface MintSourceForUrlOutput {
  ok: boolean;
  source_id?: string;
  url?: string;
  title?: string | null;
  code?: string;
  message?: string;
}

async function execute(
  input: MintSourceForUrlInput,
  context: ToolExecutionContext
): Promise<{ output: MintSourceForUrlOutput; resultForClaude: MintSourceForUrlOutput }> {
  const db = context.db as Database | undefined;
  const { userId, workspaceId, orgId } = context;
  if (!db || !userId || !workspaceId) {
    // Out-of-orchestrator paths (eval harness, smoke endpoint) won't
    // have a DB-scoped context. Surface a structured error so Moe
    // can re-render gracefully instead of fabricating a source id.
    const payload: MintSourceForUrlOutput = {
      ok: false,
      code: "context_not_wired",
      message:
        "Source minting is unavailable in this context (no DB / userId / workspaceId). Don't try to construct a source_id manually.",
    };
    return { output: payload, resultForClaude: payload };
  }

  addSpanAttributes({
    "moe.mint_source_for_url.url": input.url,
  });

  try {
    // Classify the domain tier at mint (C21) so the canvas soft-deny gate —
    // which reads workspace_sources.quality_tier — sees a live value. The
    // domain-tier list lives here in apps/api, not the knowledge package.
    const softDenyDomains = await loadSoftDenyDomains(db);
    const qualityTier = classifyDomainTier(input.url, softDenyDomains);
    const source = await withRLS(db, { userId, orgId: orgId ?? null }, async (tx) => {
      const knowledge = createWorkspaceKnowledge({ db: tx, workspaceId });
      return knowledge.findOrCreateSourceByUrl({ url: input.url, title: input.title, qualityTier });
    });

    addSpanAttributes({
      "moe.mint_source_for_url.source_id": source.id,
    });

    const payload: MintSourceForUrlOutput = {
      ok: true,
      source_id: source.id,
      url: input.url,
      title: source.title ?? null,
    };
    return { output: payload, resultForClaude: payload };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    context.logger.warn("mint_source_for_url failed", {
      url: input.url,
      workspaceId,
      error: message,
    });
    const payload: MintSourceForUrlOutput = {
      ok: false,
      code: "mint_failed",
      message: `Couldn't create a source row for that URL: ${message}. Don't include a citation cell for this row.`,
    };
    return { output: payload, resultForClaude: payload };
  }
}

const description =
  "Get or create a workspace source row for a URL, returning the source_id needed for citation pills in a spawned canvas table. " +
  "Idempotent: calling twice with the same URL returns the same source_id, so it's safe to call defensively before populating citation cells. " +
  "\n\n" +
  "When to call:\n" +
  "  - You're about to call spawn_canvas_block with a 'citation' column and need a source_id for each row's citation cell.\n" +
  "  - The analyst pasted a URL in chat and you want to attach it as a source.\n" +
  "  - You're citing a URL you discovered via read_pdf / read_document / read_block — those tools surface URLs in body text but don't create workspace_sources rows by themselves.\n" +
  "\n" +
  "When NOT to call:\n" +
  "  - For chat-only citations after web_search — use the existing `cite` tool with the `s1`/`s2` session ids it surfaces.\n" +
  "  - To 'pre-warm' sources that won't be cited — minting an unreferenced row is harmless but unnecessary noise.\n" +
  "\n" +
  "Returns { ok: true, source_id, url, title } on success. On failure, { ok: false, code, message } — skip the citation cell for that row rather than guessing.";

export default {
  name: "mint_source_for_url",
  description,
  schema: mintSourceForUrlInputSchema,
  execute,
  metadata: {
    requires_network: false,
    idempotent: true,
  },
};
