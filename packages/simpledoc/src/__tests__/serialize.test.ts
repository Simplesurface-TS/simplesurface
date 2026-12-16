import { describe, expect, it } from "vitest";
import {
  docToHTML,
  docToMarkdown,
  docToPlainText,
  markdownToDoc,
  wordCount,
  type SimpleDocJSON,
} from "../serialize.js";
import { coreExtensions, schema } from "../schema.js";

/** Round-trip: markdown -> doc -> markdown. */
const rt = (md: string): string => docToMarkdown(markdownToDoc(md));

/** A doc JSON is valid against the schema. */
const isValid = (json: SimpleDocJSON): boolean => {
  try {
    schema.nodeFromJSON(json).check();
    return true;
  } catch {
    return false;
  }
};

describe("images survive the round trip", () => {
  type N = { type: string; attrs?: Record<string, unknown>; content?: N[]; text?: string };
  const kinds = (json: SimpleDocJSON) =>
    ((json.content ?? []) as N[]).map((n) =>
      n.type === "image"
        ? `image:${String(n.attrs?.src)}:${String(n.attrs?.alt)}`
        : `${n.type}:${(n.content ?? []).map((c) => c.text ?? "").join("")}`
    );
  const SRC = "https://api.example.com/api/images/11111111-1111-4111-8111-111111111111";

  it("parses a picture on its own line as an image block", () => {
    const json = markdownToDoc(`![alt text](${SRC})`);
    expect(isValid(json)).toBe(true);
    expect(kinds(json)).toEqual([`image:${SRC}:alt text`]);
  });

  it("keeps [paragraph, image, paragraph] in order through doc -> markdown -> doc", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Before." }] },
        { type: "image", attrs: { src: SRC, alt: "pic", title: null } },
        { type: "paragraph", content: [{ type: "text", text: "After." }] },
      ],
    } as SimpleDocJSON;
    const md = docToMarkdown(doc);
    // The image is a block of its own, not glued to the next paragraph.
    expect(md).toBe(`Before.

![pic](${SRC})

After.`);
    for (const ids of [false, true]) {
      const back = markdownToDoc(docToMarkdown(doc, { ids }));
      expect(isValid(back)).toBe(true);
      expect(kinds(back)).toEqual(["paragraph:Before.", `image:${SRC}:pic`, "paragraph:After."]);
    }
    expect(rt(md)).toBe(md);
  });

  it("lifts a picture out of a paragraph, keeping the text before and after it", () => {
    const json = markdownToDoc(`See this ![chart](${SRC}) for the trend.

Next paragraph.`);
    expect(isValid(json)).toBe(true);
    expect(kinds(json)).toEqual([
      "paragraph:See this ",
      `image:${SRC}:chart`,
      "paragraph: for the trend.",
      "paragraph:Next paragraph.",
    ]);
  });

  it("keeps a picture inside a list item and a quote", () => {
    const json = markdownToDoc(`- item ![a](${SRC})

> ![b](${SRC})`);
    expect(isValid(json)).toBe(true);
    const flat = JSON.stringify(json);
    expect(flat.match(/"type":"image"/g)).toHaveLength(2);
    expect(flat).toContain("item");
  });
});

describe("markdown <-> doc round-trip", () => {
  const cases: Record<string, string> = {
    paragraph: "Hello world.",
    "headings 1-4": "# H1\n\n## H2\n\n### H3\n\n#### H4",
    "heading clamps past 4": "##### too deep",
    bold: "A **bold** word.",
    italic: "A _italic_ word.",
    strike: "A ~~struck~~ word.",
    "inline code": "Run `npm test` now.",
    "bold+italic nested": "**_both_**",
    link: "See [the docs](https://example.com/docs).",
    underline: "An <u>underlined</u> word.",
    highlight: "A <mark>highlit</mark> word.",
    subscript: "H<sub>2</sub>O",
    superscript: "E = mc<sup>2</sup>",
    "bullet list": "- one\n- two\n- three",
    "ordered list": "1. first\n2. second\n3. third",
    "nested bullet list": "- parent\n\n  - child\n  - child two",
    "task list": "- [ ] todo\n- [x] done",
    blockquote: "> a quoted line",
    "code block": "```ts\nconst x = 1;\n```",
    "horizontal rule": "before\n\n---\n\nafter",
    "hard break": "line one\\\nline two",
    "gfm table": "| a | b |\n| --- | --- |\n| 1 | 2 |",
  };

  for (const [name, md] of Object.entries(cases)) {
    it(`${name} is schema-valid and idempotent`, () => {
      const json = markdownToDoc(md);
      expect(isValid(json), `invalid doc for: ${name}`).toBe(true);
      const once = rt(md);
      const twice = docToMarkdown(markdownToDoc(once));
      expect(twice).toBe(once);
    });
  }

  it("preserves heading level (clamped to 4)", () => {
    const json = markdownToDoc("##### deep");
    const h = (json.content as { type: string; attrs?: { level?: number } }[])[0];
    expect(h.type).toBe("heading");
    expect(h.attrs?.level).toBe(4);
  });

  it("round-trips task-list checked state", () => {
    const md = rt("- [ ] a\n- [x] b");
    expect(md).toContain("[ ] a");
    expect(md).toContain("[x] b");
  });

  it("promotes a bullet list to a task list only when every item is a task", () => {
    const mixed = markdownToDoc("- [ ] a\n- plain");
    expect((mixed.content as { type: string }[])[0].type).toBe("bulletList");
    const allTasks = markdownToDoc("- [ ] a\n- [x] b");
    expect((allTasks.content as { type: string }[])[0].type).toBe("taskList");
  });

  it("keeps a link mark with its href", () => {
    const json = markdownToDoc("[x](https://example.com)");
    const para = (
      json.content as {
        content?: { marks?: { type: string; attrs?: Record<string, unknown> }[] }[];
      }[]
    )[0];
    const marks = para.content?.[0]?.marks ?? [];
    expect(marks[0]?.type).toBe("link");
    expect(marks[0]?.attrs?.href).toBe("https://example.com");
  });

  it("drops unknown inline HTML rather than crashing", () => {
    const json = markdownToDoc("a <span onclick='x'>b</span> c");
    expect(isValid(json)).toBe(true);
    expect(docToPlainText(json)).toContain("a");
  });

  it("never throws on malformed markdown", () => {
    for (const bad of ["", "###", "```\nunclosed", "| broken", "[", "![", "> > >"]) {
      expect(() => markdownToDoc(bad)).not.toThrow();
      expect(isValid(markdownToDoc(bad))).toBe(true);
    }
  });
});

describe("plain text + word count", () => {
  it("extracts block text newline-separated", () => {
    const json = markdownToDoc("# Title\n\nFirst para.\n\n- a\n- b");
    const text = docToPlainText(json);
    expect(text).toContain("Title");
    expect(text).toContain("First para.");
    expect(text.split("\n")).toContain("a");
  });

  it("counts words off the plain-text projection", () => {
    expect(wordCount(markdownToDoc("one two three"))).toBe(3);
    expect(wordCount(markdownToDoc("# A heading here\n\nand a body"))).toBe(6);
    expect(wordCount(markdownToDoc(""))).toBe(0);
  });

  it("counts table cells and leaves the managed Sources list out", () => {
    const md = [
      "## Prices",
      "",
      "| Brand | Price |",
      "| --- | --- |",
      "| Acme | $3 |",
      "",
      "## Sources",
      "",
      "1. [Src one](https://one.com/a) — https://one.com/a",
    ].join("\n");
    expect(wordCount(markdownToDoc(md))).toBe(5);
  });

  it("ignores markdown syntax in the count", () => {
    expect(wordCount(markdownToDoc("**bold** _em_ `code`"))).toBe(3);
  });
});

describe("docToHTML", () => {
  it("renders semantic prose HTML", () => {
    const html = docToHTML(
      markdownToDoc("# Title\n\nA **bold** word and a [link](https://x.com).")
    );
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('href="https://x.com"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });

  it("escapes HTML in text content", () => {
    const html = docToHTML(markdownToDoc("a < b && c > d"));
    expect(html).toContain("&lt;");
    expect(html).toContain("&amp;");
    expect(html).not.toContain("<script");
  });

  it("neutralises a non-http link href", () => {
    // A doc that reached us with a javascript: href (e.g. pasted into
    // the editor) — markdown-it itself would refuse to linkify it.
    const json: SimpleDocJSON = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "x",
              marks: [{ type: "link", attrs: { href: "javascript:alert(1)", title: null } }],
            },
          ],
        },
      ],
    };
    const html = docToHTML(json);
    expect(html).not.toContain("javascript:");
    expect(html).toContain('href="#"');
  });

  it("drops a non-http image src", () => {
    const html = docToHTML(markdownToDoc("![a](data:image/png;base64,AAAA)"));
    expect(html).not.toContain("data:image");
  });

  it("renders task items as disabled checkboxes", () => {
    const html = docToHTML(markdownToDoc("- [x] done\n- [ ] todo"));
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("disabled");
    expect(html).toContain("checked");
  });

  it("renders a table", () => {
    const html = docToHTML(markdownToDoc("| a | b |\n| --- | --- |\n| 1 | 2 |"));
    expect(html).toContain("<table>");
    expect(html).toMatch(/<th>.*a.*<\/th>/);
    expect(html).toMatch(/<td>.*1.*<\/td>/);
  });
});

describe("a Sources link to a workspace file", () => {
  // Staging 12 Nov, thread a44793f8: the editor rendered a document:// link with an empty href, which opened the
  // workspace page instead of the file. The editor's link mark takes the address; an export still prints none.
  it("the editor keeps its document:// address; the HTML export still drops it", () => {
    const link = coreExtensions.find((e) => e.name === "link") as unknown as {
      options: { protocols: unknown[] };
    };
    expect(link.options.protocols).toContain("document");
    const html = docToHTML(
      markdownToDoc("1. [Annual report PDF](document://22222222-2222-4222-8222-222222222222)")
    );
    expect(html).toContain('href="#"');
  });
});

describe("a resized picture in the shared page (live, 17 Nov)", () => {
  it("keeps the width it was given; one that was never resized has none", () => {
    const src = "https://api.example.com/api/images/11111111-1111-4111-8111-111111111111";
    const html = docToHTML({
      type: "doc",
      content: [
        { type: "image", attrs: { src, alt: "a", width: 320 } },
        { type: "image", attrs: { src, alt: "b" } },
      ],
    } as never);
    expect(html).toContain(`alt="a" width="320">`);
    expect(html).toContain(`alt="b">`);
  });
});
