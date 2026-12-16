import { describe, expect, it } from "vitest";
import type { Source } from "@simplesurface/shared";
import {
  answerToSegments,
  citedSourceIds,
  earlierFirst,
  earlierSourceIds,
  historyFromMessages,
  meteredSteps,
  mintEvidenceSources,
  summaryCalcRecords,
  summaryCalcs,
  summarySteps,
} from "../harness-turn.js";
import {
  addPassage,
  calcSource,
  documentUrl,
  fileSource,
  newEvidence,
  webSource,
} from "../../../moe-next/evidence.js";
import { cleanCitations, extractClaims } from "../../../moe-next/cite.js";
import {
  buildMaterial,
  calcRecordsOf,
  type ThreadMessage,
} from "../../../moe-next/update/material.js";
import { resolveProseCitationTokens } from "../resolve-prose-citations.js";
import type { MessageSegment } from "../persistence.js";
import { HP_FIRST_ANSWER, HP_SOURCES } from "./heat-pump-thread.fixture.js";
import {
  estimateCreditsForCost,
  DEFAULT_MARGIN_PCT,
} from "../../../lib/credits/metered-usage-math.js";

function evidenceWithTwoPages() {
  const ev = newEvidence();
  const a = webSource(ev, { url: "https://a.example/report", title: "Report A" });
  addPassage(ev, a, "Revenue was $10bn in 2025.");
  const b = webSource(ev, {
    url: "https://b.example/news",
    title: "News B",
    published: "2026-02-01T00:00:00Z",
  });
  addPassage(ev, b, "Margins rose to 40%.");
  calcSource(ev, { expression: "10/8-1", result: "0.25", label: "growth", percent: "25%" });
  return ev;
}

function mint(ev: ReturnType<typeof newEvidence>) {
  let n = 4;
  return mintEvidenceSources(ev, (raw) => ({ source_id: `s${++n}`, ...raw }) as Source);
}

describe("mintEvidenceSources", () => {
  it("mints web pages in order, skips calculations, and keeps the passages read as the body", () => {
    const minted = mint(evidenceWithTwoPages());
    expect([...minted.idMap]).toEqual([
      ["S1", "s5"],
      ["S2", "s6"],
    ]);
    expect(minted.minted[1]).toMatchObject({
      title: "News B",
      published_at: "2026-02-01",
      site: "b.example",
    });
    expect(minted.bodies.get("s5")).toBe("Revenue was $10bn in 2025.");
  });

  it("marks a page Moe only saw as a search result, never one it read (wave 1.2 A5)", () => {
    const ev = evidenceWithTwoPages();
    ev.sources[0]!.depth = "page"; // S1 was read; S2 only came back in a search
    // S1 was read but its page was not kept whole: its body is the passages shown, and says so.
    expect([...mint(ev).readStatus]).toEqual([
      ["s5", "excerpt"],
      ["s6", "snippet"],
    ]);
  });
});

/** A web page, an attached workspace file (with its document), and a canvas block (no document behind it). */
function evidenceWithFiles() {
  const ev = newEvidence();
  const web = webSource(ev, { url: "https://a.example/report", title: "Report A" });
  addPassage(ev, web, "Revenue was $10bn in 2025.");
  const file = fileSource(ev, "context-1", "Q3 memo.pdf", documentUrl("doc-123"));
  addPassage(ev, file, "Page 1: India revenue was $1.2 billion.", { keepLines: true });
  addPassage(ev, file, "Page 2: Costs were $0.4 billion.", { keepLines: true });
  const block = fileSource(ev, "context-2", "The canvas block");
  addPassage(ev, block, "Block text.");
  return ev;
}

describe("mintEvidenceSources — attached files", () => {
  it("mints a workspace file at its document address, with its passages as the body; a block is not minted", () => {
    const minted = mint(evidenceWithFiles());
    expect([...minted.idMap]).toEqual([
      ["S1", "s5"],
      ["F1", "s6"],
    ]);
    expect(minted.minted[1]).toMatchObject({
      title: "Q3 memo.pdf",
      url: "document://doc-123",
      published_at: null,
      site: null,
      excerpt: "Page 1: India revenue was $1.2 billion.",
    });
    expect(minted.bodies.get("s6")).toBe(
      "Page 1: India revenue was $1.2 billion.\n\nPage 2: Costs were $0.4 billion."
    );
  });

  it("turns an F citation into a chip on the file, labelled like a web citation", () => {
    const ev = evidenceWithFiles();
    const answer = "India revenue was $1.2 billion [F1.1]. The block says so [F2.1].";
    const claims = extractClaims(answer, ev).map((c) => ({ ...c, verdict: "supported" as const }));
    const { segments, labels } = answerToSegments(answer, claims, mint(ev).idMap, "cite");
    expect(segments).toEqual([
      { type: "text", text: "India revenue was $1.2 billion" },
      {
        type: "cite",
        toolUseId: "cite-1",
        sourceIds: ["s6"],
        claim: "India revenue was $1.2 billion.",
        label: "grounded",
      },
      { type: "text", text: ". The block says so." },
    ]);
    expect(labels).toEqual([{ toolUseId: "cite-1", label: "grounded" }]);
  });
});

describe("answerToSegments", () => {
  it("puts a chip after each cited claim in prose, labelled with the verdict", () => {
    const ev = evidenceWithTwoPages();
    const answer = "Revenue was $10bn in 2025 [S1.1]. Margins rose to 40% [S2.1, C1].";
    const claims = extractClaims(answer, ev).map((c, i) => ({
      ...c,
      verdict: i === 0 ? ("supported" as const) : ("unsupported" as const),
    }));
    const { segments, labels } = answerToSegments(answer, claims, mint(ev).idMap, "cite");
    expect(segments).toEqual([
      { type: "text", text: "Revenue was $10bn in 2025" },
      {
        type: "cite",
        toolUseId: "cite-1",
        sourceIds: ["s5"],
        claim: "Revenue was $10bn in 2025.",
        label: "grounded",
      },
      { type: "text", text: ". Margins rose to 40%" },
      {
        type: "cite",
        toolUseId: "cite-2",
        sourceIds: ["s6"],
        claim: "Margins rose to 40%.",
        label: "inferred",
      },
      { type: "text", text: "." },
    ]);
    expect(labels).toEqual([
      { toolUseId: "cite-1", label: "grounded" },
      { toolUseId: "cite-2", label: "inferred" },
    ]);
  });

  it("keeps a table whole, each row's sources in a Source column, its citations in one chip after it", () => {
    const ev = evidenceWithTwoPages();
    const answer =
      "Key figures:\n\n| Metric | Value |\n|---|---|\n| Revenue | $10bn [S1.1] |\n| Margin | 40% [S2.1] |\n\nThat is all.";
    const { segments } = answerToSegments(answer, [], mint(ev).idMap, "cite");
    expect(segments).toEqual([
      {
        type: "text",
        text: "Key figures:\n\n| Metric | Value | Source |\n| --- | --- | --- |\n| Revenue | $10bn | [1] |\n| Margin | 40% | [2] |\n",
      },
      { type: "cite", toolUseId: "cite-1", sourceIds: ["s5", "s6"] },
      { type: "text", text: "\n\nThat is all." },
    ]);
  });

  it("numbers a table's Source column as the chat numbers its chips, after the sources cited before it", () => {
    const ev = evidenceWithTwoPages();
    const answer =
      "Margins are high [S2.1].\n\n| Metric | Value | Source |\n|---|---|---|\n| Revenue | $10bn [S1.1] | |\n| Margin | 40% [S2.1] | |";
    const { segments } = answerToSegments(answer, [], mint(ev).idMap, "cite");
    const table = segments.find((s) => s.type === "text" && s.text.includes("| Revenue"));
    expect(table).toMatchObject({
      text: expect.stringContaining("| Revenue | $10bn | [2] |\n| Margin | 40% | [1] |"),
    });
  });

  it("puts a citation written inside bold right after the bold, so its '**' never shows (F2)", () => {
    const ev = evidenceWithTwoPages();
    const answer =
      "**Conversion at today's rate (95.15 INR/USD, 15 Oct 2026[S1.1]):**\n\nNext line.";
    const { segments } = answerToSegments(answer, [], mint(ev).idMap, "cite");
    expect(segments).toEqual([
      { type: "text", text: "**Conversion at today's rate (95.15 INR/USD, 15 Oct 2026):**" },
      { type: "cite", toolUseId: "cite-1", sourceIds: ["s5"] },
      { type: "text", text: "\n\nNext line." },
    ]);
    // Bold with no citation inside is left as written.
    expect(
      answerToSegments("**Size.** It is $10bn [S1.1].", [], mint(ev).idMap, "c").segments[0]
    ).toEqual({
      type: "text",
      text: "**Size.** It is $10bn",
    });
  });

  it("a chip carries the passage it was written for, and its page (a PDF), not the source's first", () => {
    const ev = newEvidence();
    const pdf = webSource(ev, { url: "https://a.example/annual.pdf", title: "Annual report" });
    addPassage(ev, pdf, "Page 3: Contents. Segment note ... 124");
    addPassage(ev, pdf, "Page 124: Segment revenue was $4.2bn in 2025.");
    const ids = mint(ev).idMap;
    const text = (id: string) => ev.passages.find((p) => p.id === id)?.text;
    const { segments } = answerToSegments(
      "Segment revenue was $4.2bn [S1.2].",
      [],
      ids,
      "cite",
      undefined,
      text
    );
    const cite = segments.find((s) => s.type === "cite");
    expect(cite).toMatchObject({
      sourceIds: ["s5"],
      passages: [{ sourceId: "s5", page: 124, excerpt: "Segment revenue was $4.2bn in 2025." }],
    });
    // A marker that names the whole source carries no passage; so does a call without a passage lookup.
    expect(
      answerToSegments("Big [S1].", [], ids, "cite", undefined, text).segments.find(
        (s) => s.type === "cite"
      )
    ).not.toHaveProperty("passages");
    expect(
      answerToSegments("Big [S1.2].", [], ids, "cite").segments.find((s) => s.type === "cite")
    ).not.toHaveProperty("passages");
  });

  it("a web passage carries its own words and no page", () => {
    const ev = evidenceWithTwoPages();
    const ids = mint(ev).idMap;
    const text = (id: string) => ev.passages.find((p) => p.id === id)?.text;
    const cite = answerToSegments(
      "Margins rose [S2.1].",
      [],
      ids,
      "cite",
      undefined,
      text
    ).segments.find((s) => s.type === "cite");
    expect(cite).toMatchObject({ passages: [{ sourceId: "s6", excerpt: "Margins rose to 40%." }] });
    expect((cite as { passages: { page?: number }[] }).passages[0]).not.toHaveProperty("page");
  });

  it("drops a marker that points only at a calculation", () => {
    const ev = evidenceWithTwoPages();
    const { segments } = answerToSegments("Growth was 25% [C1].", [], mint(ev).idMap, "cite");
    expect(segments).toEqual([{ type: "text", text: "Growth was 25%." }]);
  });
});

/**
 * Wave 1.2 C: the cold chain answer (b22d7c70, seq 2) through the path it is saved and filed by: answerToSegments,
 * then the persist step's resolveProseCitationTokens, then buildMaterial (POST /moe/file). 28 session sources, papers
 * first: S14 is Mordor, S24 the Economic Times. The table's Source column holds the chat's numbers [1] and [2]; they
 * once became session sources s1 and s2 (two papers) and split the table mid-row.
 */
describe("a table's Source column on the save path (wave 1.2 C)", () => {
  function coldChain() {
    const ev = newEvidence();
    const urls: string[] = [];
    for (let i = 1; i <= 28; i++) {
      const url =
        i === 14
          ? "https://www.mordorintelligence.com/industry-reports/india-cold-chain-logistics-market"
          : i === 24
            ? "https://economictimes.indiatimes.com/markets/forex/rupee-closes"
            : `https://doi.example/paper-${i}`;
      urls.push(url);
      const src = webSource(ev, { url, title: `Source ${i}` });
      addPassage(
        ev,
        src,
        i === 14
          ? "Base Year Market Size (2025) | USD 23.28 Billion"
          : i === 24
            ? "The rupee closed at 95.15 against the US dollar."
            : `Paper ${i} on cold rooms.`
      );
    }
    let n = 0;
    const minted = mintEvidenceSources(ev, (raw) => ({ source_id: `s${++n}`, ...raw }) as Source);
    return { ev, minted, urls };
  }
  const answer =
    "India's cold chain logistics market is USD 23.28 billion in 2025, which converts to INR 2,21,509 crore at 95.15 INR/USD [S14.1, S24.1].\n\n" +
    "| Step | Value | Source |\n| --- | --- | --- |\n" +
    "| Market size (2025) | USD 23.28 billion [S14.1] | |\n" +
    "| In USD million | 23,280 million | |\n" +
    "| Exchange rate (15 Oct 2026) | 95.15 INR/USD [S24.1] | |\n" +
    "| × rate | 23.28 × 95.15 = INR 2,215.1 billion | |\n" +
    "| In INR crore | 2,21,509 crore | |\n\n" +
    "Mordor's figure is the headline number [S14.1].";

  it("keeps the table one text piece with its cells' [1] and [2], and files the rows citing Mordor and ET", () => {
    const { minted } = coldChain();
    const shown = answerToSegments(answer, [], minted.idMap, "cite").segments;
    const saved = resolveProseCitationTokens(
      shown,
      (id) => /^s\d+$/.test(id) && Number(id.slice(1)) <= 28,
      "prose-cite:run"
    );
    expect(saved.synthesized).toBe(0);
    expect(saved.segments).toEqual(shown);
    const tables = saved.segments.filter(
      (seg): seg is Extract<MessageSegment, { type: "text" }> =>
        seg.type === "text" && seg.text.includes("| Step |")
    );
    expect(tables).toHaveLength(1);
    expect(tables[0]!.text).toContain("| Market size (2025) | USD 23.28 billion | [1] |");
    expect(tables[0]!.text).toContain("| Exchange rate (15 Oct 2026) | 95.15 INR/USD | [2] |");
    expect(tables[0]!.text).toContain("| In INR crore | 2,21,509 crore |  |");
    expect(
      saved.segments.some((seg) => seg.type === "cite" && seg.toolUseId.startsWith("prose-cite"))
    ).toBe(false);

    const material = buildMaterial({
      messages: [
        {
          sequenceNum: 1,
          role: "user",
          segments: [{ type: "text", text: "How big is it?" }],
          toolCalls: [],
        },
        { sequenceNum: 2, role: "assistant", segments: saved.segments, toolCalls: [] },
      ],
      sources: minted.minted.map((src) => ({
        sourceId: src.source_id,
        url: src.url,
        title: src.title,
      })),
      documentId: null,
    });
    const md = material.answers[0]!.markdown;
    const urlOfRow = (row: string) => {
      const line = md.split("\n").find((l) => l.startsWith(`| ${row} |`))!;
      const ns = [...line.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
      expect(ns).toHaveLength(1);
      return material.sources.find((src) => src.localN === ns[0])!.url;
    };
    expect(urlOfRow("Market size (2025)")).toMatch(/mordorintelligence/);
    expect(urlOfRow("Exchange rate (15 Oct 2026)")).toMatch(/economictimes/);
    // No paper is cited anywhere in the filing.
    expect(material.sources.map((src) => src.url).some((u) => u.includes("doi.example"))).toBe(
      false
    );
  });
});

describe("meteredSteps", () => {
  it("meters a drawn picture at its provider as image.generate, never as a model call", () => {
    const steps = meteredSteps([
      {
        step: "draw",
        ms: 9000,
        usd: 0.011,
        meter: {
          provider: "openai",
          model: "gpt-image-1-mini",
          units: { images: 1, size: "1024x1024", quality: "medium" },
        },
      },
      // The picture check before it: a model call like any other.
      {
        step: "image.check",
        model: "Chat voice (Groq)",
        modelKey: "voice-groq",
        host: "groq",
        ms: 300,
        usd: 0.0001,
        tokens: { in: 200, cached: 0, out: 20 },
      },
      // The eval stub's picture is free: no row.
      { step: "draw", ms: 0, usd: 0, meter: { provider: "openai", model: "stub", units: {} } },
    ]);
    expect(steps[0]).toEqual({
      provider: "openai",
      model: "gpt-image-1-mini",
      operation: "image.generate",
      providerCostUsd: 0.011,
      units: { images: 1, size: "1024x1024", quality: "medium" },
    });
    expect(steps[1]).toMatchObject({ provider: "groq", operation: "llm.image.check" });
    expect(steps).toHaveLength(2);
    // Billed at cost + 20% (lib/credits/metered-usage-math.ts DEFAULT_MARGIN_PCT): a square medium picture is 1.32¢.
    expect(
      estimateCreditsForCost(steps[0]!.providerCostUsd, {
        marginPct: DEFAULT_MARGIN_PCT,
        creditValueUsd: 0.1,
      }).customerCostUsd
    ).toBeCloseTo(0.0132, 6);
  });

  it("meters model calls at their host and searches and reads at Exa", () => {
    const steps = meteredSteps([
      {
        step: "research",
        model: "DeepSeek V4 Pro",
        modelKey: "deepseek-v4-pro",
        host: "fireworks",
        ms: 1,
        usd: 0.01,
        tokens: { in: 1000, cached: 200, out: 50 },
      },
      { step: "search", ms: 0, usd: 0.007 },
      { step: "read", ms: 0, usd: 0.001 },
      { step: "check", model: "GLM", modelKey: "glm-5.3-flash", host: "together", ms: 1, usd: 0 },
    ]);
    expect(steps).toEqual([
      {
        provider: "fireworks",
        model: "accounts/fireworks/models/deepseek-v4-pro-0813",
        operation: "llm.research",
        providerCostUsd: 0.01,
        units: { inputTokens: 1000, cachedInputTokens: 200, outputTokens: 50 },
      },
      {
        provider: "exa",
        model: null,
        operation: "exa.search",
        providerCostUsd: 0.007,
        units: { calls: 1 },
      },
      {
        provider: "exa",
        model: null,
        operation: "exa.contents",
        providerCostUsd: 0.001,
        units: { calls: 1 },
      },
    ]);
  });
});

describe("historyFromMessages", () => {
  it("keeps the text of each turn and drops empty ones", () => {
    expect(
      historyFromMessages([
        { role: "user", segments: [{ type: "text", text: "Q1" }] },
        {
          role: "assistant",
          segments: [
            { type: "text", text: "A1 " },
            { type: "cite", toolUseId: "c", sourceIds: ["s1"] },
            { type: "text", text: "more" },
          ],
        },
        { role: "assistant", segments: [] },
      ])
    ).toEqual([
      { role: "user", text: "Q1" },
      { role: "assistant", text: "[Answer 1]\nA1 more" },
    ]);
  });
});

describe("#98 — chat wording", () => {
  const evidence = () => {
    const ev = newEvidence();
    for (let k = 1; k <= 3; k++) {
      const src = webSource(ev, { url: `https://p${k}.example/`, title: `Page ${k}` });
      addPassage(ev, src, `Fact ${k}.`);
    }
    return ev;
  };

  it("reads a citation range as its list, and removes any tag it still cannot resolve, cleanly", () => {
    const ev = evidence();
    expect(cleanCitations("Costs fell [S1–S3]. Prices rose [S1-S2].", ev).answer).toBe(
      "Costs fell [S1, S2, S3]. Prices rose [S1, S2]."
    );
    const out = cleanCitations("The value chain [S7–S9]. Demand grew [S2 S3].", ev);
    expect(out.answer).toBe("The value chain. Demand grew.");
    expect(out.answer).not.toMatch(/\[S/);
  });

  it("keeps the space before a name that starts with a stop (the .docx)", () => {
    const ev = evidenceWithTwoPages();
    const { segments } = answerToSegments(
      "Save it as the .docx file [S1.1], then open it.",
      [],
      mint(ev).idMap,
      "cite"
    );
    const text = segments.flatMap((s) => (s.type === "text" ? [s.text] : [])).join("");
    expect(text).toBe("Save it as the .docx file, then open it.");
  });
});

describe("summaryCalcs: the calculations ride on the answer (wave 1.2 A1)", () => {
  it("states each result as code did, after an earlier round's, once each; none is undefined", () => {
    const ev = evidenceWithTwoPages();
    calcSource(ev, {
      expression: "23.28 * 95.15",
      result: "2,215.1",
      label: "market in rupees",
      unit: "INR billion",
      converted: "221,509.2 INR crore",
    });
    expect(summaryCalcs(ev)).toEqual(["0.25 (25%)", "2,215.1 INR billion = 221,509.2 INR crore"]);
    expect(summaryCalcs(ev, ["0.25 (25%)", "1.5 (150%)"])).toEqual([
      "0.25 (25%)",
      "1.5 (150%)",
      "2,215.1 INR billion = 221,509.2 INR crore",
    ]);
    expect(summaryCalcs(newEvidence())).toBeUndefined();
  });
});

describe("summarySteps: searches that found nothing fold (wave 1.1)", () => {
  const search = (count: number) => ({
    kind: "search" as const,
    text: count ? `Searched the web · ${count} results` : "Searched the web · no results",
    count,
  });
  const read = { kind: "read" as const, text: "Read example.com: A page" };

  it("drops a search with no results when a later search found some", () => {
    expect(summarySteps([search(0), search(0), search(6), read], 40)).toEqual([
      { kind: "search", text: "Searched the web · 6 results" },
      read,
    ]);
  });

  it("keeps one 'no results' when no later search found any", () => {
    expect(summarySteps([search(4), read, search(0), search(0)], 40)).toEqual([
      { kind: "search", text: "Searched the web · 4 results" },
      read,
      { kind: "search", text: "Searched the web · no results" },
    ]);
  });

  it("a long run keeps its first steps and its last", () => {
    const steps = Array.from({ length: 50 }, (_, i) => ({ kind: "read" as const, text: `r${i}` }));
    const out = summarySteps(steps, 40);
    expect(out).toHaveLength(40);
    expect(out.at(-1)).toEqual({ kind: "read", text: "r49" });
  });
});

/**
 * Wave 1.2 F3: run 7c857bdc (heat pump, 15 Oct). Its correction round restated "~47,100 in 2020 and 53,704 in 2021"
 * and "5,000+ … 58% … 1,061" but cited new searches (s42–s44), because its history had no citations and its 30
 * earlier sources (the newest, s50–s21) left out s1, s3, s6 and s11, the pages that hold those figures. Now the cited
 * sources come first and the history carries them, as the ids the round gives its earlier sources.
 */
describe("the correction round's history keeps the answer's citations (wave 1.2 F3)", () => {
  const rows = HP_SOURCES.map(([sourceId, url]) => ({ sourceId, url }));
  const answer = { role: "assistant" as const, segments: HP_FIRST_ANSWER };
  const historyWith = (cited: Set<string>) => {
    const earlier = earlierFirst(rows, cited, 30).map((r) => ({
      source: { source_id: r.sourceId, url: r.url },
    }));
    const ids = earlierSourceIds(earlier);
    const text = historyFromMessages([answer], ids)[0]!.text;
    const idOf = (sid: string) => ids.get(sid);
    const sentence = (start: string) => text.slice(text.indexOf(start)).split(/(?<=\.)\s/)[0]!;
    return { idOf, sentence };
  };

  it("carries s3/s1 on the growth sentence and s11/s6 on the installers sentence", () => {
    const { idOf, sentence } = historyWith(citedSourceIds([answer]));
    for (const sid of ["s3", "s1", "s11", "s6"]) expect(idOf(sid)).toMatch(/^S\d+$/);
    expect(sentence("**Growth.**")).toBe(
      `**Growth.** Installations have climbed from ~47,100 in 2020 and 53,704 in 2021 to the 2024 record [${idOf("s3")}, ${idOf("s1")}].`
    );
    expect(sentence("**Leading installers.**")).toContain(
      `1,061 companies registered for the Boiler Upgrade Scheme [${idOf("s11")}, ${idOf("s6")}].`
    );
  });

  it("before: the newest 30 sources only, so those four pages were never shown", () => {
    const { idOf, sentence } = historyWith(new Set());
    for (const sid of ["s3", "s1", "s11", "s6"]) expect(idOf(sid)).toBeUndefined();
    expect(sentence("**Growth.**")).toBe(
      "**Growth.** Installations have climbed from ~47,100 in 2020 and 53,704 in 2021 to the 2024 record."
    );
  });

  it("writes nothing for a citation when no ids are given, as before", () => {
    expect(historyFromMessages([answer])[0]!.text).not.toMatch(/\[S\d/);
  });
});

describe("mintEvidenceSources — the page is the body, the state is the status (wave 1 batch 1, C4)", () => {
  const page = [
    "# Annual report",
    "",
    "Page 1: Net sales grew to $193.7 billion in fiscal 2026.",
    "",
    "Page 2: Operating profit was $41.25 billion.",
  ].join("\n");

  it("stores the whole page when the turn kept it, with its status, and one ledger per source under the session id", async () => {
    const ev = newEvidence();
    const a = webSource(ev, { url: "https://a.example/report", title: "Report A" });
    addPassage(ev, a, "Page 1: Net sales grew to $193.7 billion in fiscal 2026.");
    ev.setPage(a.id, page, { state: "full" });
    const b = webSource(ev, { url: "https://b.example/long", title: "Long B" });
    addPassage(ev, b, "Sales were $5 million in 2025.");
    ev.setPage(b.id, "Sales were $5 million in 2025. And more.", { state: "cut" });
    const c = webSource(ev, { url: "https://c.example/news", title: "News C" });
    addPassage(ev, c, "Margins rose to 40%.", { how: "search" });
    await ev.settled();
    const minted = mint(ev);
    // The body is the page, in reading order with its labels, not the three passages shown.
    expect(minted.bodies.get("s5")).toBe(page);
    expect(minted.bodies.get("s6")).toBe("Sales were $5 million in 2025. And more.");
    expect(minted.bodies.get("s7")).toBe("Margins rose to 40%.");
    expect([...minted.readStatus]).toEqual([
      ["s5", "full"],
      ["s6", "cut"],
      ["s7", "snippet"],
    ]);
    const ledger = minted.ledgers.get("s5")!;
    expect(ledger).toMatchObject({ sourceId: "s5", state: "full", chars: page.length });
    expect(ledger.figures.map((f) => f.value)).toEqual([193.7e9, 41.25e9]);
    expect(ledger.figures.every((f) => f.id.startsWith("s5@") && f.sourceId === "s5")).toBe(true);
    expect(ledger.figures.every((f) => f.passage === undefined)).toBe(true);
    // The passages shown ride with the ledger, so a later turn is handed the same ones.
    expect(ledger.head.shown).toEqual(["Page 1: Net sales grew to $193.7 billion in fiscal 2026."]);
    expect(minted.ledgers.get("s7")).toMatchObject({ state: "search" });
  });

  it("keeps the passages as the body when there is no page, and caps a page at 200,000 characters", async () => {
    const ev = newEvidence();
    const a = webSource(ev, { url: "https://a.example/report" });
    addPassage(ev, a, "Revenue was $10bn in 2025.");
    ev.sources[0]!.depth = "page";
    const b = webSource(ev, { url: "https://b.example/huge" });
    ev.setPage(b.id, "Sales were $5 million in 2025. ".repeat(10_000), { state: "cut" });
    await ev.settled();
    const minted = mint(ev);
    expect(minted.bodies.get("s5")).toBe("Revenue was $10bn in 2025.");
    expect(minted.readStatus.get("s5")).toBe("excerpt");
    expect(minted.bodies.get("s6")!.length).toBe(200_000);
  });
});

describe("mintEvidenceSources: what is stored is safe for Postgres, and says how much it is", () => {
  const hasLoneSurrogate = (s: string) =>
    /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s);

  it("never stores a surrogate the 200,000-character cut leaves lone, nor a null byte", async () => {
    const ev = newEvidence();
    const a = webSource(ev, { url: "https://a.example/big" });
    // The cut falls between the two halves of an emoji.
    const lead = "Sales were $5 million. ";
    ev.setPage(a.id, `${lead}${"x".repeat(200_000 - lead.length - 1)}\u{1F600} tail`, {
      state: "cut",
    });
    const b = webSource(ev, { url: "https://b.example/odd" });
    ev.setPage(b.id, "Net sales were $193.7 billion\u0000 in 2026, \ud835 broken.", {
      state: "full",
    });
    await ev.settled();
    const minted = mint(ev);
    const bodyA = minted.bodies.get("s5")!;
    expect(bodyA.length).toBeLessThanOrEqual(200_000);
    expect(hasLoneSurrogate(bodyA)).toBe(false);
    const bodyB = minted.bodies.get("s6")!;
    expect(bodyB).toBe("Net sales were $193.7 billion in 2026,  broken.");
  });

  it("says a file whose body is the passages shown is an excerpt", () => {
    const ev = newEvidence();
    const f = fileSource(ev, "context-1", "notes.txt", documentUrl("doc-1"));
    addPassage(ev, f, "Sales were $5 million.", { keepLines: true });
    const minted = mint(ev);
    expect(minted.readStatus.get("s5")).toBe("excerpt");
  });
});

describe("summaryCalcRecords: the calculations as figure records beside the strings (wave 1 batch 1, C4)", () => {
  it("ids them t<seq>.C1, keeps the converted form, and ids a correction round's apart", () => {
    const ev = evidenceWithTwoPages();
    calcSource(ev, {
      expression: "23.28 * 95.15",
      result: "2,215.1",
      label: "market in rupees",
      unit: "INR billion",
      converted: "221,509.2 INR crore",
    });
    const records = summaryCalcRecords(ev, 7)!;
    expect(records.map((f) => f.id)).toEqual([
      "t7.C1",
      "t7.C1:percent",
      "t7.C2",
      "t7.C2:converted",
    ]);
    expect(records.find((f) => f.id === "t7.C2")!.derived!.expression).toBe("23.28 * 95.15");
    const fix = newEvidence();
    calcSource(fix, { expression: "2 * 3", result: "6", label: "six" });
    expect(
      summaryCalcRecords(fix, 7, { round: "correction", earlier: records })!.map((f) => f.id)
    ).toEqual([...records.map((f) => f.id), "t7c.C1"]);
    expect(summaryCalcRecords(newEvidence(), 7)).toBeUndefined();
  });

  it("is what the update reads: a thread's calcs come from the strings, else from the records", () => {
    const records = summaryCalcRecords(evidenceWithTwoPages(), 3)!;
    const segment = (summary: object): ThreadMessage => ({
      sequenceNum: 3,
      role: "assistant",
      segments: [{ type: "run_summary", summary }],
      toolCalls: [],
    });
    expect(calcRecordsOf(segment({ calcs: ["0.25 (25%)"], calcRecords: records }))).toHaveLength(2);
    expect(calcRecordsOf(segment({ calcs: ["0.25 (25%)"] }))).toEqual([]);
  });
});
