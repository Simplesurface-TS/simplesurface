/**
 * f-sr6 (Joshua, 11 Nov): Moe checks the workspace's saved sources first and reuses them without searching again.
 * Seen 3 Nov on staging: with a saved source that answered the question Moe still searched the web four times, and
 * told "saved source only" it cited a different page. Moe never saw the saved sources: the briefing did not list them
 * and the read tool could not open one.
 *
 * Here: the briefing lists them with their saved:// address; the read tool reads a saved source from the copy kept
 * (never the live page), by that address, by the page's address or by its id again; and a citation of a saved source
 * is minted at the page's own address with the saved copy as its body, so it opens the saved row.
 *
 * The models are scripted, the web is a mock and the saved sources are a fake reader: no paid call, no database.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult, ReplyMsg as Msg } from "../llm.js";
import type * as Exa from "../../lib/search-providers/exa.js";

const calls: CallOpts[] = [];
let script: Msg[] = [];
const result = (message: Msg, model: CallOpts["model"]): CallResult => ({
  message,
  finish: message.tool_calls?.length ? "tool_calls" : "stop",
  host: "fireworks",
  model,
  ms: 1,
  inTok: 10,
  cachedTok: 0,
  outTok: 5,
  thinkTok: 0,
  usd: 0.0001,
});
vi.mock("../llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) => {
    calls.push({ ...o, messages: [...o.messages] });
    return result(script.shift() ?? { role: "assistant", content: "Done." }, o.model);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [], replacements: [] },
    calls: [result({ role: "assistant", content: "{}" }, o.model)],
  })),
}));
const exaRead = vi.fn();
const exaSearch = vi.fn();
vi.mock("../../lib/search-providers/exa.js", async (orig) => ({
  ...(await orig<typeof Exa>()),
  exaRead: (...a: unknown[]) => exaRead(...a),
  exaSearch: (...a: unknown[]) => exaSearch(...a),
}));

import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";
import { formatBriefing, type BriefingInput } from "../briefing.js";
import type { ReadSaved, SavedCopy } from "../tools.js";
import { answerToSegments, mintEvidenceSources } from "../../routes/moe/harness-turn.js";
import { citedPagesOf } from "../../routes/moe/saved-sources.js";
import { FULL_STATUS } from "../update/material.js";
import type { Source } from "@simplesurface/shared";

const SAVED_ID = "00000000-0000-4000-8000-00000000f5a6";
const PAGE = "https://www.ibef.org/industry/pet-food";
const COPY = [
  "India pet food market",
  "",
  "The Indian pet food market was valued at INR 4,500 crore in FY24 and is growing at 18% a year.",
  "",
  "Dogs account for about 80% of spend.",
].join("\n");
const saved: SavedCopy = {
  id: SAVED_ID,
  url: PAGE,
  title: "India pet food market",
  savedAt: "2026-11-03T09:00:00.000Z",
  text: COPY,
};

let asked: Parameters<ReadSaved>[0][] = [];
const readSaved: ReadSaved = async (ref) => {
  asked.push(ref);
  if ("id" in ref) return ref.id === SAVED_ID ? saved : null;
  return ref.url === PAGE ? saved : null;
};

const readCall = (source: string, focus = "market size"): Msg => ({
  role: "assistant",
  content: "",
  tool_calls: [
    {
      id: "r1",
      type: "function",
      function: { name: "read", arguments: JSON.stringify({ source, focus }) },
    },
  ],
});
const toolReply = () => String(calls[1]!.messages.find((m) => m.role === "tool")?.content);

beforeEach(() => {
  calls.length = 0;
  script = [];
  asked = [];
  exaRead.mockReset();
  exaSearch.mockReset();
});

const briefing = (over: Partial<BriefingInput> = {}): BriefingInput => ({
  files: [],
  report: null,
  lastAddedTo: null,
  lastFiledAt: null,
  attention: null,
  canvas: { open: false, blockCount: 0, titles: [] },
  thread: { exploring: false, answers: 0, nudges: [], questionPending: null },
  ...over,
});

describe("the turn's briefing lists the saved sources", () => {
  it("title, site, the day saved and the saved:// address the read tool takes", () => {
    const text = formatBriefing(
      briefing({
        savedSources: [
          {
            id: SAVED_ID,
            title: "India pet food market",
            site: "ibef.org",
            savedAt: saved.savedAt,
          },
        ],
      })
    );
    expect(text).toContain(
      `SAVED SOURCES (1)\n- "India pet food market" · ibef.org · saved 3 Nov · saved://${SAVED_ID}`
    );
  });

  it("none saved: the block says so; a caller that does not read them gets no block", () => {
    expect(formatBriefing(briefing({ savedSources: [] }))).toContain("SAVED SOURCES (0)\nNone.");
    expect(formatBriefing(briefing())).not.toContain("SAVED SOURCES");
  });

  it("many saved: the newest are listed and the rest counted", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      id: `00000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`,
      title: `Source ${i}`,
      site: "example.com",
      savedAt: saved.savedAt,
    }));
    const text = formatBriefing(briefing({ savedSources: many }));
    expect(text).toContain("SAVED SOURCES (20)");
    expect(text).toContain('"Source 14"');
    expect(text).not.toContain('"Source 15"');
    expect(text).toContain("- and 5 more saved sources");
  });
});

describe("the read tool reads a saved source from the copy kept", () => {
  it("by its saved:// address: the copy's passages, citable, at the page's own address; nothing from the web", async () => {
    script = [
      readCall(`saved://${SAVED_ID}`),
      { role: "assistant", content: "INR 4,500 crore in FY24 [S1.1]." },
    ];
    const done = await runAgentTurn({
      agent: MOE,
      question: "How big is it?",
      depth: "quick",
      readSaved,
    });
    expect(asked).toEqual([{ id: SAVED_ID }]);
    expect(toolReply()).toMatch(
      /^\[S1\] India pet food market — ibef\.org — from the workspace's saved sources \(the copy saved on 2026-11-03\)/
    );
    expect(toolReply()).toMatch(
      /\[S1\.1\] .*The Indian pet food market was valued at INR 4,500 crore in FY24/
    );
    expect(exaRead).not.toHaveBeenCalled();
    expect(exaSearch).not.toHaveBeenCalled();
    const src = done.evidence.sources.find((s) => s.id === "S1")!;
    expect(src).toMatchObject({ kind: "web", url: PAGE, saved: SAVED_ID, depth: "page" });
    // The record's page is the saved copy: the source's stored body is what the analyst saved.
    expect(done.evidence.pages.S1?.text).toBe(COPY);
    // The read tool's description says what the address is for.
    const spec = JSON.stringify(calls[0]!.tools!.find((t) => t.function.name === "read"));
    expect(spec).toContain("saved:// address from SAVED SOURCES");
  });

  it("by the page's address, or its id again on a later read: the saved copy, never the live page", async () => {
    script = [
      readCall(PAGE),
      readCall("S1", "dogs"),
      { role: "assistant", content: "Dogs: 80% [S1.2]." },
    ];
    await runAgentTurn({ agent: MOE, question: "Dogs?", depth: "quick", readSaved });
    expect(asked).toEqual([{ url: PAGE }, { id: SAVED_ID }]);
    expect(exaRead).not.toHaveBeenCalled();
    const second = String(calls[2]!.messages.filter((m) => m.role === "tool").at(-1)?.content);
    expect(second).toContain("Dogs account for about 80% of spend.");
  });

  it("a page that is not saved still reads the web", async () => {
    exaRead.mockResolvedValue({ ok: false, error: "fetch_failed", usd: 0 });
    script = [readCall("https://example.com/other"), { role: "assistant", content: "No." }];
    await runAgentTurn({ agent: MOE, question: "Read this", depth: "quick", readSaved });
    expect(asked).toEqual([{ url: "https://example.com/other" }]);
    expect(exaRead).toHaveBeenCalledTimes(1);
  });

  it("an address that is not a saved source of this workspace is said so, and nothing is fetched", async () => {
    script = [
      readCall("saved://00000000-0000-4000-8000-000000000bad"),
      { role: "assistant", content: "No." },
    ];
    await runAgentTurn({ agent: MOE, question: "Read it", depth: "quick", readSaved });
    expect(toolReply()).toContain("There is no saved source");
    expect(exaRead).not.toHaveBeenCalled();
  });
});

describe("a citation of a saved source resolves to it", () => {
  it("minted at the page's own address, with the saved copy as its body; the chip carries that source", async () => {
    script = [
      readCall(`saved://${SAVED_ID}`),
      { role: "assistant", content: "INR 4,500 crore in FY24 [S1.1]." },
    ];
    const done = await runAgentTurn({
      agent: MOE,
      question: "How big is it?",
      depth: "quick",
      readSaved,
    });
    await done.evidence.settled();
    let n = 0;
    const minted = mintEvidenceSources(done.evidence, (raw) => ({ ...raw, source_id: `s${++n}` }));
    const s1 = minted.minted.find((m) => m.source_id === minted.idMap.get("S1"))!;
    expect(s1.url).toBe(PAGE);
    expect(minted.bodies.get(s1.source_id)).toBe(COPY);
    expect(minted.readStatus.get(s1.source_id)).toBe(FULL_STATUS);
    const { segments } = answerToSegments(done.answer, done.claims, minted.idMap, "cite-t");
    const chip = segments.find((s) => s.type === "cite") as { sourceIds: string[] } | undefined;
    expect(chip?.sourceIds).toEqual([s1.source_id]);
  });
});

describe("the pages an answer cited join the workspace's sources", () => {
  const src = (id: string, url: string): Source => ({
    source_id: id,
    title: `Title ${id}`,
    url,
    published_at: "2026-10-01",
    excerpt: "",
    site: null,
  });

  it("each cited web page once, with the page Moe read when it read it whole; files and uncited pages left out", () => {
    const minted = {
      minted: [
        src("s1", "https://a.example/one"),
        src("s2", "https://b.example/two"),
        src("s3", "document://00000000-0000-4000-8000-000000000001"),
        src("s4", "https://c.example/uncited"),
      ],
      bodies: new Map([
        ["s1", "the whole page"],
        ["s2", "search passages only"],
      ]),
      readStatus: new Map([
        ["s1", FULL_STATUS],
        ["s2", "snippet_only"],
      ]),
    };
    const segments = [
      { type: "text" },
      { type: "cite", sourceIds: ["s1", "s3"] },
      { type: "cite", sourceIds: ["s2", "s1"] },
    ];
    const pages = citedPagesOf(segments, minted);
    expect(pages.map((p) => [p.url, p.body])).toEqual([
      ["https://a.example/one", "the whole page"],
      ["https://b.example/two", null],
    ]);
    expect(pages[0]!.publishedAt?.toISOString().slice(0, 10)).toBe("2026-10-01");
  });
});
