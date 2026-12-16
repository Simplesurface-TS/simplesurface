// Phase 1, S5: the message type reaches the plan, and a message/block disagreement is counted once and only noted.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DeckMeasuresSchema, MESSAGE_KINDS } from "@simplesurface/shared";
import { readFacts } from "../facts.js";
import { makeSlides, plannedSlide } from "../make.js";
import { deckMeasures } from "../measures.js";
import {
  DEFAULT_MESSAGE_BLOCKS,
  MessageBlocksSchema,
  messageBlocks,
  messageFits,
  messageKindOf,
  mismatchedSlides,
} from "../message-blocks.js";
import { messageHint } from "../../evals/bench/look-judge.js";
import { titlesOf } from "../../evals/bench/file-evidence.js";
import type { PlanFile, PlanSlide } from "../types.js";
import { fakeModel, outlineFor, sampleFacts } from "./fake-model.js";

const recheck = JSON.parse(
  readFileSync(new URL("./fixtures/phase0-walk/recheck-plan.json", import.meta.url), "utf8")
) as PlanFile;
const NOW = new Date("2026-11-05T12:00:00Z");

/** The recheck walk deck with the given messages on its five slides (drawn: points, kpi_tiles, timeline, kpi_tiles, points). */
const withMessages = (messages: (string | undefined)[]): PlanFile => {
  const copy = structuredClone(recheck);
  copy.plan.slides.forEach((s, i) => {
    if (messages[i]) (s.planned as { message?: string }).message = messages[i];
  });
  return copy;
};

const slide = (message: string | undefined, blocks: string[], summary = false): PlanSlide =>
  ({
    section: "",
    summary,
    planned: {
      skeleton: "panel",
      blocks,
      headline: "h",
      from: [],
      ...(message ? { message } : {}),
    },
    slide: { blocks: blocks.map((type) => ({ type })) },
  }) as unknown as PlanSlide;

describe("the message to blocks table", () => {
  it("seeds the plan's table, every kind and only blocks the library has", () => {
    expect(Object.keys(DEFAULT_MESSAGE_BLOCKS).sort()).toEqual([...MESSAGE_KINDS].sort());
    expect(MessageBlocksSchema.safeParse(DEFAULT_MESSAGE_BLOCKS).success).toBe(true);
    expect(messageBlocks()).toEqual(DEFAULT_MESSAGE_BLOCKS);
  });

  it("refuses a kind or a block that does not exist", () => {
    expect(MessageBlocksSchema.safeParse({ trend: ["line"] }).success).toBe(false);
    expect(MessageBlocksSchema.safeParse({ change: ["sparkline"] }).success).toBe(false);
  });

  it("counts a ranking drawn as a line, and not a ranking drawn as ranked bars", () => {
    expect(
      mismatchedSlides([slide("ranking", ["line"]), slide("ranking", ["bar_ranked"])])
    ).toEqual([0]);
  });

  it("is satisfied by any one allowed block of the slide; a kind left out of the table allows anything", () => {
    expect(messageFits("magnitude", ["points", "kpi_tiles"])).toBe(true);
    expect(messageFits("change", ["points"])).toBe(false);
    expect(messageFits("change", ["points"], { ranking: ["table"] })).toBe(true);
    expect(messageFits("change", [])).toBe(true);
  });

  it("never counts the summary, a slide with no message or one with a message nothing knows", () => {
    expect(
      mismatchedSlides([
        slide("structure", ["kpi_tiles"], true),
        slide(undefined, ["line"]),
        slide("trend", ["line"]),
      ])
    ).toEqual([]);
    expect(messageKindOf(" Part-to-whole ")).toBe("part_to_whole");
    expect(messageKindOf("vibes")).toBeUndefined();
  });
});

describe("plannedSlide keeps a valid message and drops the rest", () => {
  const facts = readFacts(sampleFacts());
  const planned = (message: unknown) =>
    plannedSlide({ blocks: ["column"], headline: "Sales doubled", message }, facts);
  it("keeps one, read leniently", () => {
    expect(planned("ranking")?.message).toBe("ranking");
    expect(planned("Part to whole")?.message).toBe("part_to_whole");
  });
  it("drops an unknown one, or one that is not text, never the slide", () => {
    for (const bad of ["trend", 3, null, undefined, ["change"]]) {
      const p = planned(bad);
      expect(p).not.toBeNull();
      expect(p).not.toHaveProperty("message");
    }
  });
});

describe("the message in a made deck", () => {
  it("a row's own message stands in the plan, and a disagreement is a tally note, not a failure", async () => {
    const fake = fakeModel({});
    const input = sampleFacts();
    const outline = outlineFor(input, 4).map((r, i) => ({
      ...r,
      ...(i === 0 ? { message: "correlation" as const } : {}),
    }));
    const r = await makeSlides(
      input,
      { outline, date: "13 October 2026" },
      { model: fake.model, signal: new AbortController().signal }
    );
    expect(r.plan.slides[0]!.planned.message).toBe("correlation");
    expect(r.plan.slides[1]!.planned).not.toHaveProperty("message");
    const off = mismatchedSlides(r.plan.slides);
    expect(off).toEqual([0]);
    expect(r.timings.find((t) => t.step === "draw")?.note).toContain("disagree on page 2");
    expect(r.plan.slides).toHaveLength(3);
    expect(fake.log.filter((l) => l.purpose === "repair")).toHaveLength(0);
  });
});

describe("messageMismatch in the deck measures", () => {
  const messages = ["ranking", "ranking", "sequence", undefined, "structure"];
  it("is counted on version 2 from the drawn blocks, with the slide's message", () => {
    const m = deckMeasures(withMessages(messages), undefined, {
      now: NOW,
      commit: "test",
      version: 2,
    });
    // Drawn: points, kpi_tiles, timeline, kpi_tiles, points. Only the first ranking (points) disagrees... and the second (tiles).
    expect(m.messageMismatch).toBe(2);
    expect(m.perSlide.map((p) => p.message)).toEqual(messages);
    expect(DeckMeasuresSchema.safeParse(m).success).toBe(true);
  });
  it("is 0 on the walk fixtures (they carry no message), and absent on version 1 (asked for explicitly; 2 is the default)", () => {
    const v2 = deckMeasures(recheck, undefined, { now: NOW, commit: "test", version: 2 });
    expect(v2.messageMismatch).toBe(0);
    const v1 = deckMeasures(withMessages(messages), undefined, {
      now: NOW,
      commit: "test",
      version: 1,
    });
    expect(v1.version).toBe(1);
    expect(v1).not.toHaveProperty("messageMismatch");
    expect(v1.perSlide.every((p) => !("message" in p))).toBe(true);
  });
});

describe("the look judge's hint", () => {
  it("names the pages the same function counted, and nothing when there are none", () => {
    const titles = titlesOf(withMessages(messages()));
    const counted = mismatchedSlides(withMessages(messages()).plan.slides).map((i) => i + 2);
    expect(titles.slides.filter((s) => s.mismatch).map((s) => s.page)).toEqual(counted);
    const hint = messageHint(titles, [2, 3, 4, 5, 6]);
    expect(hint).toContain('page 2 was planned as "ranking" and draws points');
    expect(hint).toContain("page 3");
    expect(messageHint(titles, [4, 5])).toBe("");
    expect(messageHint(titlesOf(recheck), [2, 3, 4, 5, 6])).toBe("");
    expect(messageHint(null, [2])).toBe("");
  });
  function messages() {
    return ["ranking", "ranking", "sequence", undefined, "structure"];
  }
});
