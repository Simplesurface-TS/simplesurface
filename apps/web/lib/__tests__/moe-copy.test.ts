// @vitest-environment jsdom

/**
 * D15 — "Copy" writes the answer, not a flattening of it: structure in the HTML flavour, the same `[n]` numbers the
 * analyst saw in both flavours, and a Sources list of real links. The HTML flavour's markers are links too; the
 * plain-text one keeps the bare numbers.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSource } from "@/lib/sources-api";
import type { MessageSegment } from "@/components/workspace/moe-prompt";
import { answerCopyHtml, answerCopyText, copyAnswerToClipboard } from "../moe-copy";

const src = (n: number, over: Partial<SessionSource> = {}): SessionSource => ({
  id: `row-${n}`,
  source_id: `s${n}`,
  title: `Source ${n}`,
  url: `https://example.com/${n}`,
  published_at: null,
  excerpt: "",
  created_at: "2026-09-17T00:00:00.000Z",
  ...over,
});

const text = (t: string): MessageSegment => ({ type: "text", text: t });
const cite = (ids: string[]): MessageSegment => ({
  type: "cite",
  toolUseId: `cite-${ids.join("-")}`,
  sourceIds: ids,
});

describe("answerCopyText", () => {
  it("keeps the markdown and numbers the markers as they appear on screen", () => {
    const out = answerCopyText({
      segments: [
        text("## Findings\n\nThe market was **Rs 64,000 crore**"),
        cite(["s3"]),
        text(". Growth was 14%"),
        cite(["s1"]),
        text("."),
      ],
      sources: [src(1), src(3)],
    });
    expect(out).toBe(
      [
        "## Findings",
        "",
        "The market was **Rs 64,000 crore** [1]. Growth was 14% [2].",
        "",
        "Sources:",
        "[1] Source 3 — https://example.com/3",
        "[2] Source 1 — https://example.com/1",
      ].join("\n")
    );
  });

  it("leaves out the Sources list when the answer cited nothing", () => {
    const out = answerCopyText({
      segments: [text("Nothing was found on this.")],
      sources: [src(1)],
    });
    expect(out).toBe("Nothing was found on this.");
  });

  it("keeps the numbers when a cited source never loaded", () => {
    const out = answerCopyText({
      segments: [text("A fact"), cite(["s9"]), text(" and another"), cite(["s1"]), text(".")],
      sources: [src(1)],
    });
    expect(out).toContain("A fact [1] and another [2].");
    expect(out).toContain("[2] Source 1 — https://example.com/1");
    expect(out).not.toContain("[1] Source");
  });

  it("says what a dagger means when the checker could not fully support a claim", () => {
    const out = answerCopyText({
      segments: [
        text("Doubtful"),
        { type: "cite", toolUseId: "c1", sourceIds: ["s1"], label: "inferred" },
        text("."),
      ],
      sources: [src(1)],
    });
    expect(out).toContain("Doubtful [1]†.");
    expect(out).toContain("† The cited source does not fully support this claim");
  });
});

describe("answerCopyText — markers the chat shows ahead of a sentence", () => {
  it("attaches a leading marker group to its own sentence instead of a line of its own", () => {
    const out = answerCopyText({
      segments: [
        cite(["s1"]),
        cite(["s3"]),
        text("The market grew 14% last year. A second sentence follows."),
      ],
      sources: [src(1), src(3)],
    });
    expect(out).toContain("The market grew 14% last year. [1] [2] A second sentence follows.");
    expect(out.startsWith("[")).toBe(false);
  });

  it("attaches a marker group that opens a paragraph to that paragraph's first sentence", () => {
    const out = answerCopyText({
      segments: [text("First paragraph.\n\n"), cite(["s1"]), text("Second paragraph starts here.")],
      sources: [src(1)],
    });
    expect(out).toBe(
      [
        "First paragraph.",
        "",
        "Second paragraph starts here. [1]",
        "",
        "Sources:",
        "[1] Source 1 — https://example.com/1",
      ].join("\n")
    );
  });

  it("skips a heading when looking for the sentence a pending marker belongs to", () => {
    const out = answerCopyText({
      segments: [text("Intro.\n\n"), cite(["s1"]), text("## Heading\n\nThe claim itself.")],
      sources: [src(1)],
    });
    expect(out).toContain("## Heading\n\nThe claim itself. [1]");
  });

  it("keeps a table's marker group on its own line so the table survives", () => {
    const out = answerCopyText({
      segments: [
        text("| Player | Share |\n| --- | --- |\n| A | 33% |\n"),
        cite(["s1"]),
        text("\n"),
      ],
      sources: [src(1)],
    });
    expect(out).toContain("| A | 33% |\n[1]");
  });
});

describe("answerCopyHtml", () => {
  it("carries headings, lists, bold, links and markers", async () => {
    const html = await answerCopyHtml({
      segments: [
        text(
          "## Findings\n\n- **Leader** holds a third, see [the filing](https://example.com/filing)\n- Runner-up holds a fifth\n\nThe market grew"
        ),
        cite(["s1"]),
        text("."),
      ],
      sources: [src(1)],
    });
    expect(html).toContain("<h2>Findings</h2>");
    expect(html).toContain("<ul>");
    expect(html).toContain("<strong>Leader</strong>");
    expect(html).toContain('<a href="https://example.com/filing">the filing</a>');
    expect(html).toContain('The market grew [<a href="https://example.com/1">1</a>].');
  });

  it("links every number in a marker group to its own source", async () => {
    const html = await answerCopyHtml({
      segments: [text("Two sources agree"), cite(["s2", "s1"]), text(".")],
      sources: [src(1), src(2)],
    });
    expect(html).toContain(
      'Two sources agree [<a href="https://example.com/2">1</a>, ' +
        '<a href="https://example.com/1">2</a>].'
    );
  });

  it("keeps a number plain when its source has no url to link to", async () => {
    const html = await answerCopyHtml({
      segments: [text("A fact"), cite(["s1"]), text(" and another"), cite(["s2"]), text(".")],
      sources: [src(1, { url: "" }), src(2)],
    });
    expect(html).toContain('A fact [1] and another [<a href="https://example.com/2">2</a>].');
  });

  it("keeps the dagger outside the link when a claim was not fully supported", async () => {
    const html = await answerCopyHtml({
      segments: [
        text("Doubtful"),
        { type: "cite", toolUseId: "c1", sourceIds: ["s1"], label: "inferred" },
        text("."),
      ],
      sources: [src(1)],
    });
    expect(html).toContain('Doubtful [<a href="https://example.com/1">1</a>]†.');
  });

  it("renders a table the answer carries", async () => {
    const html = await answerCopyHtml({
      segments: [text("| Player | Share |\n| --- | --- |\n| A | 33% |")],
      sources: [],
    });
    expect(html).toContain("<table");
    expect(html).toContain("<td>33%</td>");
  });

  it("gives a table visible cell borders so a Word / Docs / OnlyOffice paste is not run-on text", async () => {
    const html = await answerCopyHtml({
      segments: [text("| Section | Page |\n| --- | --- |\n| Intro | 4 |")],
      sources: [],
    });
    expect(html).toContain('<table border="1" cellspacing="0" cellpadding="4">');
    expect(html).toContain("<th>Section</th>");
    expect(html).toContain("<td>4</td>");
  });

  it("ends with a Sources list of real links", async () => {
    const html = await answerCopyHtml({
      segments: [text("A fact"), cite(["s1"]), text(". Another"), cite(["s2"]), text(".")],
      sources: [src(1), src(2)],
    });
    expect(html).toContain(
      '<h2>Sources</h2><ol><li><a href="https://example.com/1">Source 1</a></li>' +
        '<li><a href="https://example.com/2">Source 2</a></li></ol>'
    );
  });

  it("numbers a Sources entry explicitly when a cited source never loaded", async () => {
    const html = await answerCopyHtml({
      segments: [text("A fact"), cite(["s9"]), text(" and another"), cite(["s1"]), text(".")],
      sources: [src(1)],
    });
    expect(html).toContain('<li value="2"><a href="https://example.com/1">Source 1</a></li>');
  });

  it("escapes a source's title and url", async () => {
    const html = await answerCopyHtml({
      segments: [text("A fact"), cite(["s1"])],
      sources: [src(1, { title: 'Ben & Jerry "report"', url: "https://example.com/a?x=1&y=2" })],
    });
    expect(html).toContain('href="https://example.com/a?x=1&amp;y=2"');
    expect(html).toContain("Ben &amp; Jerry &quot;report&quot;");
  });

  it("has no citation-only paragraph at the head of the answer", async () => {
    const html = await answerCopyHtml({
      segments: [cite(["s1"]), text("The market grew 14% last year.")],
      sources: [src(1)],
    });
    expect(html).not.toMatch(/^<p>\[/);
    expect(html).toContain(
      'The market grew 14% last year. [<a href="https://example.com/1">1</a>]'
    );
  });
});

describe("copyAnswerToClipboard", () => {
  const answer: MessageSegment[] = [text("**The** answer"), cite(["s1"]), text(".")];

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("writes both flavours in one clipboard item", async () => {
    const write = vi.fn<(items: ClipboardItem[]) => Promise<void>>(async () => undefined);
    vi.stubGlobal("navigator", { ...globalThis.navigator, clipboard: { write } });
    // jsdom has no ClipboardItem — a minimal stand-in with the two bits the copy path uses.
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(readonly items: Record<string, Blob>) {}
        get types() {
          return Object.keys(this.items);
        }
        async getType(type: string) {
          return this.items[type]!;
        }
      }
    );

    const ok = await copyAnswerToClipboard({ segments: answer, sources: [src(1)] });

    expect(ok).toBe(true);
    const item = write.mock.calls[0]![0][0]!;
    expect([...item.types].sort()).toEqual(["text/html", "text/plain"]);
    expect(await (await item.getType("text/html")).text()).toContain("<strong>The</strong>");
    expect(await (await item.getType("text/plain")).text()).toContain("**The** answer [1].");
  });

  it("writes a table as a real <table> in the HTML flavour and as markdown in the plain one", async () => {
    const write = vi.fn<(items: ClipboardItem[]) => Promise<void>>(async () => undefined);
    vi.stubGlobal("navigator", { ...globalThis.navigator, clipboard: { write } });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(readonly items: Record<string, Blob>) {}
        get types() {
          return Object.keys(this.items);
        }
        async getType(type: string) {
          return this.items[type]!;
        }
      }
    );
    const md = "## Contents\n\n| Section | Page |\n| --- | --- |\n| Intro | 4 |\n\n- one\n- two";

    await copyAnswerToClipboard({ segments: [text(md)], sources: [] });

    const item = write.mock.calls[0]![0][0]!;
    const html = await (await item.getType("text/html")).text();
    expect(html).toContain("<h2>Contents</h2>");
    expect(html).toContain("<table");
    expect(html).toContain("<td>Intro</td>");
    expect(html).toContain("<ul>");
    expect(await (await item.getType("text/plain")).text()).toContain("| Intro | 4 |");
  });

  it("falls back to plain text where ClipboardItem is unavailable", async () => {
    const writeText = vi.fn<(value: string) => Promise<void>>(async () => undefined);
    vi.stubGlobal("navigator", { ...globalThis.navigator, clipboard: { writeText } });
    vi.stubGlobal("ClipboardItem", undefined);

    const ok = await copyAnswerToClipboard({ segments: answer, sources: [src(1)] });

    expect(ok).toBe(true);
    expect(writeText.mock.calls[0]![0]).toContain("**The** answer [1].");
  });

  it("copies nothing, and says so, when the answer is empty", async () => {
    const write = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...globalThis.navigator, clipboard: { write } });

    expect(await copyAnswerToClipboard({ segments: [text("   ")], sources: [] })).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });
});
