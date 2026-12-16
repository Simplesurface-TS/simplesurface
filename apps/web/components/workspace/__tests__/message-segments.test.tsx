// @vitest-environment jsdom

/**
 * Sprint 6 — truly-inline citation markers.
 *
 * The Sprint-5 shipping shape clumped every `cite` into a trailing
 * `[1] [2, 3]` strip below the prose. Round-3 UX wanted them in
 * the actual sentence. These tests drive the segment helpers and
 * the `MessageSegments` renderer; the integration point (moe-prompt
 * swapping renderer when a message has cites) is exercised
 * manually and by `pnpm build`'s typecheck.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  MessageSegments,
  appendTextSegment,
  appendCiteSegment,
  blockSeparator,
  segmentsHaveCites,
  segmentsToText,
  type MessageSegment,
} from "../moe-prompt";

afterEach(() => cleanup());

describe("segment helpers", () => {
  it("appendTextSegment merges consecutive deltas into one text segment", () => {
    const s1 = appendTextSegment(undefined, "hello ");
    const s2 = appendTextSegment(s1, "world");
    expect(s2).toEqual([{ type: "text", text: "hello world" }]);
  });

  it("appendTextSegment starts a fresh text segment after a cite", () => {
    let segs: MessageSegment[] = appendTextSegment(undefined, "The EV market grew. ");
    segs = appendCiteSegment(segs, { toolUseId: "t1", sourceIds: ["s1"] });
    segs = appendTextSegment(segs, "Full-year data confirms.");
    expect(segs).toEqual([
      { type: "text", text: "The EV market grew. " },
      { type: "cite", toolUseId: "t1", sourceIds: ["s1"] },
      { type: "text", text: "Full-year data confirms." },
    ]);
  });

  it("appendCiteSegment de-dupes on toolUseId", () => {
    let segs: MessageSegment[] = appendCiteSegment(undefined, {
      toolUseId: "t1",
      sourceIds: ["s1"],
    });
    segs = appendCiteSegment(segs, { toolUseId: "t1", sourceIds: ["s1"] });
    expect(segs.filter((s) => s.type === "cite")).toHaveLength(1);
  });

  it("segmentsToText joins only text segments", () => {
    const segs: MessageSegment[] = [
      { type: "text", text: "First. " },
      { type: "cite", toolUseId: "t1", sourceIds: ["s1"] },
      { type: "text", text: "Second." },
    ];
    expect(segmentsToText(segs)).toBe("First. Second.");
  });

  it("segmentsHaveCites reports accurately", () => {
    expect(segmentsHaveCites([{ type: "text", text: "nothing to see" }])).toBe(false);
    expect(
      segmentsHaveCites([
        { type: "text", text: "x" },
        { type: "cite", toolUseId: "t", sourceIds: ["s1"] },
      ])
    ).toBe(true);
  });

  // 2026-06-04 — block-boundary whitespace fix.
  describe("blockSeparator", () => {
    it("inserts a paragraph break between consecutive non-whitespace text blocks", () => {
      const segs = appendTextSegment(undefined, "…before writing it.");
      expect(blockSeparator(segs, "Good data. Now let me write…")).toBe("\n\n");
    });

    it("does not separate when a boundary already supplies whitespace", () => {
      expect(blockSeparator(appendTextSegment(undefined, "ends with space "), "next")).toBe("");
      expect(blockSeparator(appendTextSegment(undefined, "ends with nl\n"), "next")).toBe("");
      expect(blockSeparator(appendTextSegment(undefined, "x"), " leading space")).toBe("");
    });

    it("never adds a leading break to an empty message or right after a cite", () => {
      expect(blockSeparator(undefined, "first block")).toBe("");
      let segs: MessageSegment[] = appendTextSegment(undefined, "claim.");
      segs = appendCiteSegment(segs, { toolUseId: "t1", sourceIds: ["s1"] });
      // After a cite the next text continues inline within its paragraph.
      expect(blockSeparator(segs, "next claim")).toBe("");
    });
  });

  // 2026-06-04 — regression for "inline sources eaten once a run completes".
  // Replays the streaming accumulator sequence the chat handlers run
  // (text block → cite → text block …) against the SAME pure helpers the
  // handlers now use. The bug was that cites lived only in rendered state
  // while text commits rebuilt from a cite-free accumulator and clobbered
  // them. With cites folded into the accumulator, they survive every commit
  // and consecutive text blocks get a paragraph break.
  it("accumulator preserves cites across text-block commits and separates blocks", () => {
    // Simulates: committedSegments after onText("block1"), onToolCall(cite),
    // onText("block2") — exactly the handler flow post-fix.
    let committed: MessageSegment[] | undefined = undefined;

    const commitText = (chunk: string) => {
      const sep = blockSeparator(committed, chunk);
      committed = appendTextSegment(committed, sep + chunk);
    };
    const commitCite = (toolUseId: string, sourceIds: string[]) => {
      committed = appendCiteSegment(committed, { toolUseId, sourceIds });
    };

    commitText("The global mining-equipment TAM is large.");
    commitCite("c1", ["s1"]);
    commitText("Growth is driven by critical minerals.");
    commitCite("c2", ["s2", "s3"]);
    commitText("Automation is the key technology trend.");

    // Both cites survive (the eaten-sources bug would drop c1 and c2).
    const cites = committed!.filter((s) => s.type === "cite");
    expect(cites.map((c) => (c.type === "cite" ? c.toolUseId : ""))).toEqual(["c1", "c2"]);
    // Five segments in interleave order: text, cite, text, cite, text.
    expect(committed!.map((s) => s.type)).toEqual(["text", "cite", "text", "cite", "text"]);
    // Inline-sources strip would render because cites are present.
    expect(segmentsHaveCites(committed!)).toBe(true);
  });
});

describe("MessageSegments renderer", () => {
  it("renders text + cite + text + cite with markers mid-sentence", () => {
    const segments: MessageSegment[] = [
      { type: "text", text: "EVs grew 32% in 2024." },
      { type: "cite", toolUseId: "c1", sourceIds: ["s1"] },
      { type: "text", text: " Global BEV share hit 18%." },
      { type: "cite", toolUseId: "c2", sourceIds: ["s2", "s3"] },
    ];
    render(<MessageSegments segments={segments} />);

    const container = screen.getByTestId("message-segments");
    // Contract §8.1 — adjacent sources group into one chip showing the count, so the two-source cite (c2) is one
    // chip "[2 +1]"; every source stays reachable from the chip's card.
    const markers = container.querySelectorAll('[data-testid="citation-marker"]');
    expect(markers).toHaveLength(2);
    expect(markers[0].textContent).toBe("[1]");
    expect(markers[1].textContent).toBe("[2 +1]");

    // Both text segments rendered.
    expect(container.textContent).toContain("EVs grew 32% in 2024.");
    expect(container.textContent).toContain("Global BEV share hit 18%.");

    // DOM order: text → cite1 → text → cite2. We rely on the
    // fact that container.textContent concatenates descendants in
    // document order; asserting that the concatenated string
    // contains the expected substrings in the right order is the
    // cleanest way to express "mid-sentence placement" without
    // coupling to the markdown renderer's exact span structure.
    const combined = container.textContent ?? "";
    const expectedOrder = ["EVs grew 32% in 2024.", "[1]", "Global BEV share hit 18%.", "[2 +1]"];
    let cursor = 0;
    for (const expected of expectedOrder) {
      const found = combined.indexOf(expected, cursor);
      expect(
        found,
        `expected "${expected}" at/after cursor ${cursor} in "${combined}"`
      ).toBeGreaterThan(-1);
      cursor = found + expected.length;
    }
  });

  it("#98 — a contents list of bold numbered lines reads one item per line, never run together", () => {
    const segments: MessageSegment[] = [
      {
        type: "text",
        text: "Here is the outline:\n\n**1. Executive summary**\n\n**2. Market definition**",
      },
      { type: "cite", toolUseId: "c1", sourceIds: ["s1"] },
      { type: "text", text: "\n\n**3. Market size**" },
      { type: "cite", toolUseId: "c2", sourceIds: ["s2"] },
      { type: "text", text: ", growing fast.\n\n**4. Pricing**" },
    ];
    render(<MessageSegments segments={segments} />);
    const container = screen.getByTestId("message-segments");
    const paragraphs = [...container.querySelectorAll("p")].map((p) => p.textContent);
    // Each item that starts its own line is its own paragraph; "3. Market size" stays on the line its chip and
    // ", growing fast." continue.
    expect(paragraphs).toEqual([
      "Here is the outline:",
      "1. Executive summary",
      expect.stringContaining("2. Market definition"),
      "4. Pricing",
    ]);
    const three = [...container.querySelectorAll("span.md-inline")].find((s) =>
      s.textContent?.includes("3. Market size")
    );
    expect(three).toBeTruthy();
    expect(three!.parentElement?.closest("p")).toBeNull();
  });

  it("#98 — the stored contents list of 12 Oct: every part starts its own paragraph", () => {
    const cite = (id: string, ...sourceIds: string[]): MessageSegment => ({
      type: "cite",
      toolUseId: id,
      sourceIds,
    });
    const segments: MessageSegment[] = [
      {
        type: "text",
        text: "Here's a structure.\n\n**1. Executive summary**\nKey numbers.\n\n**2. Market definition and scope**\nDefine the two service lines",
      },
      cite("c1", "s55", "s8"),
      { type: "text", text: ". Note that estimates diverge by scope" },
      cite("c2", "s19", "s23"),
      {
        type: "text",
        text: ".\n\n**3. Market size and growth**\n- AI in procurement: ~$3.3B (2025).\n- Agents: $662M (2025).\n",
      },
      cite("c3", "s19", "s2"),
      {
        type: "text",
        text: "\n\n**5. Technology landscape and adoption**\nAdoption surveys: 92% of CPOs assessing GenAI",
      },
      cite("c5", "s14"),
      { type: "text", text: "; 94% use GenAI weekly" },
      cite("c6", "s18"),
      { type: "text", text: ".\n\n**6. Client demand drivers**\nContract analysis (69%)" },
      cite("c8", "s5"),
      { type: "text", text: "; BCG-reported 8–15% savings" },
      cite("c9", "s37"),
      { type: "text", text: ".\n\n**7. Pricing**\nFour models" },
      cite("c10", "s43"),
      { type: "text", text: "." },
    ];
    render(<MessageSegments segments={segments} />);
    const container = screen.getByTestId("message-segments");
    for (const title of [
      "1. Executive summary",
      "2. Market definition and scope",
      "3. Market size and growth",
      "5. Technology landscape and adoption",
      "6. Client demand drivers",
      "7. Pricing",
    ]) {
      const strong = [...container.querySelectorAll("strong")].find((s) => s.textContent === title);
      expect(strong, title).toBeTruthy();
      // Its paragraph is a block, or an inline run that starts on a new line of its own.
      const own =
        strong!.closest("p") ?? strong!.closest("span.md-inline[data-new-paragraph]") ?? null;
      expect(own, title).not.toBeNull();
      // Never the same paragraph as the part before it.
      expect(own!.textContent!.match(/\b\d\. [A-Z]/g), title).toHaveLength(1);
    }
    // The chip and the text after it stay on the part's line.
    const six = [...container.querySelectorAll("span[data-new-paragraph]")].find((s) =>
      s.textContent?.includes("6. Client demand drivers")
    );
    expect(six?.textContent).toContain("Contract analysis (69%)");
    expect(six?.querySelector('[data-testid="citation-marker"]')).toBeTruthy();
  });

  it("renders a text-only segment list as inline prose without markers", () => {
    render(<MessageSegments segments={[{ type: "text", text: "Just some text." }]} />);
    const container = screen.getByTestId("message-segments");
    expect(container.querySelectorAll('[data-testid="citation-marker"]')).toHaveLength(0);
    expect(container.textContent).toContain("Just some text.");
  });

  // S4 (D23) — where a chip SITS in the flow, not just what order the
  // segments are in. The sweep of 18 Sep read "[1][3] The result beat
  // analyst estimates…": the chips had wrapped to the head of the next
  // line, with nothing between them and the sentence that followed.
  describe("chip placement (D23)", () => {
    const segments: MessageSegment[] = [
      { type: "text", text: "Nvidia reported revenue of $57.0 billion." },
      { type: "cite", toolUseId: "c1", sourceIds: ["s1", "s3"] },
      { type: "text", text: "The result beat analyst estimates." },
      { type: "cite", toolUseId: "c2", sourceIds: ["s5"] },
    ];

    it("glues each chip to the text before it with a word joiner", () => {
      render(<MessageSegments segments={segments} />);
      const text = screen.getByTestId("message-segments").textContent ?? "";
      // No break opportunity between the claim and its chip.
      expect(text).toContain("$57.0 billion.⁠[1 +1]");
      expect(text).toContain("analyst estimates.⁠[5]");
    });

    it("separates a chip from the sentence that follows it", () => {
      render(<MessageSegments segments={segments} />);
      const text = screen.getByTestId("message-segments").textContent ?? "";
      // Pre-D23 this read "[3]The result" — the chip looked like a
      // prefix of the next claim rather than a mark on the last one.
      expect(text).toContain("[1 +1] The result beat");
    });

    // Second pass, from a live DOM dump 19 Sep: when the text a cite
    // marks ended in a bullet list, the chips were siblings AFTER the
    // <ul>, so they began the next line in front of the next sentence
    // ("[1] [3] The result beat analyst estimates…").
    it("puts chips inside the last list item when the cited text ends in a list", () => {
      render(
        <MessageSegments
          segments={[
            { type: "text", text: "Key details:\n\n- Revenue $57.0B\n- Diluted EPS $1.30." },
            { type: "cite", toolUseId: "c1", sourceIds: ["s1", "s3"] },
            { type: "text", text: "The result beat analyst estimates." },
          ]}
        />
      );
      const container = screen.getByTestId("message-segments");
      const items = container.querySelectorAll("li");
      expect(items).toHaveLength(2);
      // The chip lives in the LAST item, glued to its final word.
      expect(items[0].querySelectorAll('[data-testid="citation-marker"]')).toHaveLength(0);
      expect(items[1].querySelectorAll('[data-testid="citation-marker"]')).toHaveLength(1);
      expect(items[1].textContent).toContain("Diluted EPS $1.30.⁠[1 +1]");
      // …and the sentence that follows is outside the list entirely.
      expect(container.querySelector("ul")?.textContent).not.toContain("The result beat");
    });

    it("keeps chips inline at the end of a paragraph the cited text ends in", () => {
      render(
        <MessageSegments
          segments={[
            { type: "text", text: "Revenue was $57.0 billion." },
            { type: "cite", toolUseId: "c1", sourceIds: ["s1"] },
            { type: "text", text: "That beat estimates." },
          ]}
        />
      );
      const container = screen.getByTestId("message-segments");
      const chip = container.querySelector('[data-testid="citation-marker"]')!;
      // Inside the paragraph's own span, not a sibling after it.
      expect(chip.closest("span.md-inline")?.textContent).toContain("$57.0 billion.⁠[1]");
      // The next sentence is still separated from the chip.
      expect(container.textContent).toContain("[1] That beat estimates.");
    });

    it("puts no space before closing punctuation", () => {
      render(
        <MessageSegments
          segments={[
            { type: "text", text: "Revenue was $57.0 billion" },
            { type: "cite", toolUseId: "c1", sourceIds: ["s1", "s2"] },
            { type: "text", text: "." },
          ]}
        />
      );
      const text = screen.getByTestId("message-segments").textContent ?? "";
      expect(text).toContain("[1 +1].");
      expect(text).not.toContain("[1 +1] .");
    });

    it("adds no stray space when a text segment does not follow a chip", () => {
      render(
        <MessageSegments
          segments={[
            { type: "text", text: "First block." },
            { type: "text", text: "Second block." },
          ]}
        />
      );
      const text = screen.getByTestId("message-segments").textContent ?? "";
      expect(text).toBe("First block.Second block.");
    });
  });

  it("keeps block elements inside a text segment (e.g. list items render as <li>)", () => {
    const segments: MessageSegment[] = [
      { type: "text", text: "Key findings:\n\n- First\n- Second" },
      { type: "cite", toolUseId: "c1", sourceIds: ["s1"] },
    ];
    render(<MessageSegments segments={segments} />);
    const lis = screen.getByTestId("message-segments").querySelectorAll("li");
    expect(lis).toHaveLength(2);
    expect(lis[0].textContent).toBe("First");
  });
});
