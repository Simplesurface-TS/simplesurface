/**
 * An empty report counts as no report (wave 1.1, Joshua 15 Oct): after Undo took every filing out of the report, an
 * offer for slides or a Word file gets the no-report refusal, not an attempt on the empty doc. The stored word count
 * is read through a faked database (the row each read gives, in order).
 */
import { describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

let queued: unknown[][] = [];
const tx = {
  select: () => {
    const rows = queued.shift() ?? [];
    const chain: Record<string, unknown> = {};
    for (const m of ["from", "where", "limit"]) chain[m] = () => chain;
    chain.then = (ok: (v: unknown) => unknown) => Promise.resolve(rows).then(ok);
    return chain;
  },
};
vi.mock("../../../db/with-rls.js", () => ({
  withRLS: (_db: unknown, _ctx: unknown, fn: (t: unknown) => unknown) => fn(tx),
}));

import { unlessEmpty } from "../files.js";

const fastify = { db: {} } as unknown as FastifyInstance;
const ctx = { userId: "u", orgId: null };
const DOC = "00000000-0000-4000-8000-0000000000d1";

describe("unlessEmpty", () => {
  it("a report with no words in its body is no report; the document id is kept elsewhere", async () => {
    queued = [[{ words: 0 }]];
    expect(await unlessEmpty(fastify, ctx, DOC)).toBeNull();
  });

  it("a report with words stays the report; no report reads nothing", async () => {
    queued = [[{ words: 282 }]];
    expect(await unlessEmpty(fastify, ctx, DOC)).toBe(DOC);
    queued = [];
    expect(await unlessEmpty(fastify, ctx, null)).toBeNull();
  });
});
