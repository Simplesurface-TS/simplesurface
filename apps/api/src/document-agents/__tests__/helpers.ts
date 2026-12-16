/** Test helpers for the Document Engine: a filed report, its snapshot, an in-memory job store, fake services. */
import { ensureIdsJSON, markdownToDoc, type SimpleDocJSON } from "@simplesurface/simpledoc";
import type { FileFormat } from "@simplesurface/shared";
import { sizeOf } from "../../lib/file-job-timing.js";
import { takeSnapshot } from "../briefing.js";
import type { AgentResult } from "../types.js";
import type { SessionSourceRow, ThreadMessage } from "../../moe-next/update/material.js";
import type {
  FileJobRecord,
  FileJobStore,
  FileOfferRecord,
  FileServices,
  JobPatch,
} from "../../lib/file-jobs.js";

export const DOC_ID = "00000000-0000-4000-8000-0000000000d1";
export const THREAD = "00000000-0000-4000-8000-0000000000a1";
export const WS = "00000000-0000-4000-8000-0000000000b1";
export const USER = "00000000-0000-4000-8000-0000000000c1";

/** A report as the filing engine writes it: title, aim line, numbered parts (one still "To come"), Sources. */
export const REPORT_MD = `# Coffee pods, Germany

For the category director. Should we launch, and with whom.

## 1 · Market size

The German coffee pod market reached €1.9B in 2025 [1]. Private label holds 21% of pod sales, up from 17% in 2023.

| Brand | Share 2025 |
| --- | --- |
| Nespresso | 38% |
| Private label | 21% |

## 2 · Suppliers

To come

## 3 · Pricing

Discounters sell private-label pods at €2.49 for ten [1], against €4.20 for the leading brand [2].

## Sources

1. [Euromonitor: coffee pods in Germany 2025](https://example.com/euromonitor)
2. [Retail price check, May 2025](https://example.com/prices)
`;

/** The report as stored: every block carries its stable id, as the editor and the filing engine write it. */
export function reportJson(md = REPORT_MD): SimpleDocJSON {
  const json = markdownToDoc(md) as SimpleDocJSON & { content?: unknown[] };
  ensureIdsJSON(json.content ?? []);
  return json;
}

export const snapshotOf = (md = REPORT_MD) =>
  takeSnapshot({
    documentId: DOC_ID,
    fallbackTitle: "Coffee pods",
    json: reportJson(md),
    takenAt: "2026-10-08T10:42:00.000Z",
  });

/** The store in memory: the same contract as dbFileJobStore, including the one-running-job rule. */
function memoryStore() {
  const offers = new Map<string, FileOfferRecord>();
  const jobs = new Map<string, FileJobRecord>();
  const store: FileJobStore = {
    async insertOffer(o) {
      const rec = { ...o, createdAt: new Date(), updatedAt: new Date() } as FileOfferRecord;
      offers.set(o.id, rec);
      return structuredClone(rec);
    },
    getOffer: async (id) => (offers.has(id) ? structuredClone(offers.get(id)!) : null),
    async updateOffer(id, patch) {
      const o = offers.get(id);
      if (!o) return;
      if (patch.status) o.status = patch.status;
      if (patch.detail) o.detail = { ...o.detail, ...patch.detail };
    },
    // One call at a time in memory: the read and the write have nothing between them, as the row lock gives on Postgres.
    async editOffer(id, edit) {
      const o = offers.get(id);
      if (!o) return null;
      const patch = edit(structuredClone(o));
      if (patch) o.detail = { ...o.detail, ...patch };
      return structuredClone(o);
    },
    // Insertion order stands in for created_at (a Map keeps it): newest first.
    openOffers: async (threadId, format) =>
      [...offers.values()]
        .filter((o) => o.threadId === threadId && o.format === format && o.status === "open")
        .reverse()
        .map((o) => structuredClone(o)),
    async replaceOpenOffers(threadId, byId, format, keep = []) {
      for (const o of offers.values()) {
        if (o.id === byId) break;
        if (keep.includes(o.id)) continue;
        if (o.threadId === threadId && o.format === format && o.status === "open") {
          o.status = "replaced";
          o.detail = { ...o.detail, replacedBy: byId };
        }
      }
    },
    async insertJob(j) {
      // The two partial unique indexes: one running job per report and format (a null report is distinct, as in
      // Postgres), and one running job per offer.
      if (
        [...jobs.values()].some(
          (x) =>
            x.status === "running" &&
            ((j.documentId !== null && x.documentId === j.documentId && x.format === j.format) ||
              x.offerId === j.offerId)
        )
      )
        return "running";
      const rec = { ...j, createdAt: new Date(), updatedAt: new Date() } as FileJobRecord;
      jobs.set(j.id, rec);
      return structuredClone(rec);
    },
    getJob: async (id) => (jobs.has(id) ? structuredClone(jobs.get(id)!) : null),
    async updateJob(id, patch: JobPatch, ifRunning) {
      const j = jobs.get(id);
      if (!j || (ifRunning && j.status !== "running")) return false;
      const { detail, ...rest } = patch;
      Object.assign(j, rest, { updatedAt: new Date() });
      if (detail) j.detail = { ...j.detail, ...detail };
      return true;
    },
    async beat(id, spentUsd) {
      const j = jobs.get(id);
      if (!j || j.status !== "running") return null;
      j.heartbeatAt = new Date();
      j.spentUsd = spentUsd;
      return { stopRequested: j.stopRequested };
    },
    async requestStop(id) {
      const j = jobs.get(id);
      if (!j || j.status !== "running") return false;
      j.stopRequested = true;
      return true;
    },
    countRunning: async (userId) =>
      [...jobs.values()].filter((x) => x.userId === userId && x.status === "running").length,
    isRunning: async (documentId, format: FileFormat) =>
      [...jobs.values()].some(
        (x) => x.documentId === documentId && x.format === format && x.status === "running"
      ),
    recentDone: async (kind, limit) =>
      [...jobs.values()]
        .filter(
          (x) =>
            x.status === "done" &&
            x.format === kind.format &&
            !!x.finishedAt &&
            Array.isArray(x.detail.stages) &&
            (x.detail.answers.deck === "simpleslides") === kind.deck &&
            "edit" in x.detail.answers === kind.edit
        )
        .sort((a, b) => b.finishedAt!.getTime() - a.finishedAt!.getTime())
        .slice(0, limit)
        .map((x) => ({
          stages: [...x.detail.stages!],
          finishedAt: x.finishedAt!,
          size: sizeOf(x.detail.answers),
        })),
  };
  return { store, offers, jobs };
}

/** A chat as stored: each turn the analyst's question, then Moe's answer as text and cite segments. */
export function chatOf(turns: { q: string; a: ThreadMessage["segments"] }[]): ThreadMessage[] {
  return turns.flatMap((t, i) => [
    {
      sequenceNum: i * 2 + 1,
      role: "user" as const,
      segments: [{ type: "text", text: t.q }],
      toolCalls: [],
    },
    { sequenceNum: i * 2 + 2, role: "assistant" as const, segments: t.a, toolCalls: [] },
  ]);
}

/** The pages Moe read for DECK_CHAT, whole: their figures are the ledgers the answers' figures are checked against. */
export const DECK_SOURCES: SessionSourceRow[] = [
  {
    sourceId: "s1",
    url: "https://example.com/euromonitor",
    title: "Euromonitor: coffee pods in Germany 2025",
    bodyText:
      "The German coffee pod market reached €1.9B in 2025. Private label holds 21% of pod sales, up from 17% in 2023. Nespresso holds 38%.",
    readStatus: "full",
  },
  {
    sourceId: "s2",
    url: "https://example.com/prices",
    title: "Retail price check, May 2025",
    bodyText:
      "Discounters sell private-label pods at €2.49 for ten, against €4.20 for the leading brand.",
    readStatus: "full",
  },
];

/**
 * Three research answers: the market (cited), pricing (cited), and a recommendation with no figures. The
 * recommendation cites the finding it rests on: only an answer's cited content is slide material (deck-material.ts
 * citedOnly).
 */
export const DECK_CHAT: ThreadMessage[] = chatOf([
  {
    q: "How big is the German coffee pod market?",
    a: [
      { type: "text", text: "## The market\n\nThe German coffee pod market reached €1.9B in 2025" },
      { type: "cite", sourceIds: ["s1"] },
      { type: "text", text: ". Private label holds 21% of pod sales" },
      { type: "cite", sourceIds: ["s1"] },
      { type: "text", text: "." },
    ],
  },
  {
    q: "What do pods cost?",
    a: [
      { type: "text", text: "## Prices\n\nDiscounters sell private-label pods at €2.49 for ten" },
      { type: "cite", sourceIds: ["s2"] },
      { type: "text", text: ", against €4.20 for the leading brand" },
      { type: "cite", sourceIds: ["s2"] },
      { type: "text", text: "." },
    ],
  },
  {
    q: "Who should we launch with?",
    a: [
      {
        type: "text",
        text: "## Who to launch with\n\nLaunch with one discounter first: private label is where the growth is, and a single partner keeps the first year simple",
      },
      { type: "cite", sourceIds: ["s1"] },
      { type: "text", text: "." },
    ],
  },
]);

/** An outline of `n` rows drawing on DECK_CHAT's answers in turn. */
export const outlineOfRows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    title: `Point ${i + 1} of the deck, as a sentence`,
    from: { answers: [(i % 3) + 1] },
  }));

/** Services with everything outside the runner faked; `calls` records what reached the outside. */
export function fakeServices(over: Partial<FileServices> & { md?: string } = {}) {
  const mem = memoryStore();
  const calls = {
    putFile: [] as { path: string; bytes: number; mime: string }[],
    addDocument: [] as string[],
    settle: [] as { jobId: string; billedUsd: number; spentUsd: number; idempotencyKey?: string }[],
    gate: [] as number[],
  };
  const svc: FileServices = {
    store: mem.store,
    loadReport: async () => ({
      title: "Coffee pods.simpledoc",
      json: reportJson(over.md),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    }),
    reportUpdatedAt: async () => new Date("2026-01-01T00:00:00.000Z"),
    price: async (usd) => ({
      quoteUsd: Math.round(usd * 1.2 * 1e6) / 1e6,
      credits: Math.ceil((usd * 1.2) / 0.1),
    }),
    balance: async () => ({ balanceUsd: 4.1, enforced: true }),
    gate: async (credits) => {
      calls.gate.push(credits);
      return { ok: true };
    },
    putFile: async (path, bytes, mime) => {
      calls.putFile.push({ path, bytes: bytes.length, mime });
    },
    addDocument: async (job: FileJobRecord, made: AgentResult) => {
      calls.addDocument.push(made.fileName);
      return "00000000-0000-4000-8000-0000000000e1";
    },
    settle: async (job, billedUsd, _made, spentUsd, idempotencyKey) => {
      calls.settle.push({
        jobId: job.id,
        billedUsd,
        spentUsd: spentUsd ?? billedUsd,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      const usd = Math.round(billedUsd * 1.2 * 1e6) / 1e6;
      return { chargedUsd: usd, costUsd: usd, charged: true };
    },
    model: {
      chatJSON: async () => {
        throw new Error("no model in this test");
      },
    },
    // A deck's material: DECK_CHAT's answers and their sources, and the simpledoc when the offer names one.
    deckSources: async ({ documentId }) => ({
      messages: DECK_CHAT,
      sessionSources: DECK_SOURCES,
      report: documentId ? snapshotOf(over.md) : null,
    }),
    log: { info: () => {}, warn: () => {}, error: () => {} },
    now: () => new Date(),
    heartbeatMs: 5,
    ...over,
  };
  return { svc, mem, calls };
}

/** The same report with every part still saying "To come": nothing to make slides from. */
export const EMPTY_MD = `# Coffee pods, Germany

For the category director. Should we launch, and with whom.

## 1 · Market size

To come

## 2 · Suppliers

To come

## 3 · Pricing

To come
`;
