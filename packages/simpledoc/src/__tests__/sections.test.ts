import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { applyMarkdownEdit, deriveSnapshot, emptyStateUpdate, FRAGMENT_KEY } from "../yjs.js";
import {
  applySectionOps,
  printableSources,
  ensureYIds,
  sectionHashesOfYDoc,
  sourcesOfYDoc,
  writeSourcesSection,
} from "../sections.js";
import { documentMap, layoutOf, type JNode } from "../map.js";
import { docToMarkdown } from "../serialize.js";
import { mergeSources } from "../sources.js";

const BASE = [
  "# Title",
  "",
  "Intro.",
  "",
  "## Alpha",
  "",
  "Alpha body.",
  "",
  "### Alpha child",
  "",
  "Child body.",
  "",
  "## Beta",
  "",
  "Beta body [1].",
  "",
  "## Gamma",
  "",
  "Gamma body.",
  "",
  "## Sources",
  "",
  "1. [Src one](https://one.com/a) — https://one.com/a",
  "",
].join("\n");

function docOf(md: string): Y.Doc {
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, applyMarkdownEdit(emptyStateUpdate(), "replace", md));
  return ydoc;
}

const jsonOf = (ydoc: Y.Doc) => deriveSnapshot(Y.encodeStateAsUpdate(ydoc)).json;
const mapOf = (ydoc: Y.Doc) => documentMap(jsonOf(ydoc));
const sid = (ydoc: Y.Doc, title: string) =>
  mapOf(ydoc).sections.find((s) => s.title === title)!.sid;
const hash = (ydoc: Y.Doc, title: string) =>
  mapOf(ydoc).sections.find((s) => s.title === title)!.hash;

/** Each section's own blocks as JSON, keyed by sid (and "sources"). */
function sectionsJSON(ydoc: Y.Doc): Record<string, string> {
  const blocks = (jsonOf(ydoc).content ?? []) as JNode[];
  const out: Record<string, string> = {};
  for (const s of layoutOf(blocks).sections) {
    out[s.isSources ? "sources" : s.sid] = JSON.stringify(blocks.slice(s.start, s.ownEnd));
  }
  return out;
}

/** The Y element objects of the fragment — identity tells "untouched" from "rewritten". */
const elements = (ydoc: Y.Doc) => ydoc.getXmlFragment(FRAGMENT_KEY).toArray();

/** Wall-clock bounds run only with PERF_TIMING=1: a busy CI runner's speed is not the code's (turbo strips the flag). */
const PERF = process.env.PERF_TIMING === "1";

describe("ids on the write path", () => {
  it("every heading and table written through applyMarkdownEdit gets a unique id", () => {
    const ydoc = docOf(BASE + "\n| a |\n| --- |\n| 1 |\n");
    const m = mapOf(ydoc);
    const sids = m.sections.map((s) => s.sid);
    expect(new Set(sids).size).toBe(sids.length);
    for (const s of sids) expect(s).toMatch(/^[a-z0-9]{10}$/);
    expect(ensureYIds(ydoc)).toBe(0);
  });

  it("ensureYIds fixes legacy (no id) and duplicated ids in place", () => {
    const ydoc = docOf("## A\n\n## B\n");
    const [a, b] = elements(ydoc) as Y.XmlElement[];
    ydoc.transact(() => {
      a!.removeAttribute("sid");
      b!.setAttribute("sid", "same" as never);
      a!.setAttribute("sid", "same" as never);
    });
    expect(ensureYIds(ydoc)).toBe(1);
    const sids = mapOf(ydoc).sections.map((s) => s.sid);
    expect(sids[0]).toBe("same");
    expect(sids[1]).not.toBe("same");
  });
});

describe("applySectionOps", () => {
  it("replace_section rewrites only that section's own content; everything else is the same Y element", () => {
    const ydoc = docOf(BASE);
    const before = sectionsJSON(ydoc);
    const elsBefore = elements(ydoc);
    const alpha = sid(ydoc, "Alpha");

    const [r] = applySectionOps(ydoc, [
      {
        kind: "replace_section",
        sid: alpha,
        expectHash: hash(ydoc, "Alpha"),
        markdown: "## Alpha (new)\n\nNew alpha body.\n\nSecond paragraph.",
      },
    ]);
    expect(r).toEqual({ ok: true, sid: alpha, insertedSids: [] });

    const after = sectionsJSON(ydoc);
    for (const k of Object.keys(before)) {
      if (k === alpha) continue;
      expect(after[k]).toBe(before[k]); // untouched, byte for byte (incl. the child section)
    }
    const alphaAfter = mapOf(ydoc).sections.find((s) => s.sid === alpha)!;
    expect(alphaAfter.title).toBe("Alpha (new)");
    expect(alphaAfter.level).toBe(2);
    expect(alphaAfter.words).toBe(5);

    // Y identity: the heading element is kept; untouched elements are the same objects.
    const elsAfter = elements(ydoc);
    const alphaIdx = 2; // [title, intro, ALPHA heading, alpha body, …]
    expect(elsAfter[alphaIdx]).toBe(elsBefore[alphaIdx]);
    for (const el of elsBefore.slice(4)) expect(elsAfter).toContain(el);
    for (const el of elsBefore.slice(0, 2)) expect(elsAfter).toContain(el);
  });

  it("refuses a stale hash and a missing sid, and changes nothing", () => {
    const ydoc = docOf(BASE);
    const before = JSON.stringify(jsonOf(ydoc));
    const res = applySectionOps(ydoc, [
      { kind: "replace_section", sid: sid(ydoc, "Beta"), expectHash: "nope", markdown: "x" },
      { kind: "append_to_section", sid: "nosuchsid0", expectHash: "x", markdown: "x" },
      { kind: "insert_after", afterSid: "nosuchsid0", markdown: "## X" },
    ]);
    expect(res).toEqual([
      { ok: false, reason: "changed" },
      { ok: false, reason: "missing" },
      { ok: false, reason: "missing" },
    ]);
    expect(JSON.stringify(jsonOf(ydoc))).toBe(before);
  });

  it("append_to_section adds before the first subsection", () => {
    const ydoc = docOf(BASE);
    const alpha = sid(ydoc, "Alpha");
    applySectionOps(ydoc, [
      {
        kind: "append_to_section",
        sid: alpha,
        expectHash: hash(ydoc, "Alpha"),
        markdown: "Added line.",
      },
    ]);
    const md = docToMarkdown(jsonOf(ydoc));
    expect(md.indexOf("Added line.")).toBeGreaterThan(md.indexOf("Alpha body."));
    expect(md.indexOf("Added line.")).toBeLessThan(md.indexOf("### Alpha child"));
  });

  it("insert_after goes after the whole subtree; null goes after the title's intro; insert_end before Sources", () => {
    const ydoc = docOf(BASE);
    const res = applySectionOps(ydoc, [
      { kind: "insert_after", afterSid: sid(ydoc, "Alpha"), markdown: "## After alpha\n\nA." },
      { kind: "insert_after", afterSid: null, markdown: "## First\n\nF." },
      { kind: "insert_end", markdown: "## Last\n\nL." },
    ]);
    expect(res.every((r) => r.ok)).toBe(true);
    const titles = mapOf(ydoc).sections.map((s) => s.title);
    expect(titles).toEqual([
      "Title",
      "First",
      "Alpha",
      "Alpha child",
      "After alpha",
      "Beta",
      "Gamma",
      "Last",
    ]);
    const md = docToMarkdown(jsonOf(ydoc));
    expect(md.indexOf("## Last")).toBeLessThan(md.indexOf("## Sources"));
    expect(md.indexOf("Intro.")).toBeLessThan(md.indexOf("## First"));
    // Inserted headings got fresh, unique sids.
    const sids = mapOf(ydoc).sections.map((s) => s.sid);
    expect(new Set(sids).size).toBe(sids.length);
    const inserted = res.flatMap((r) => (r.ok ? r.insertedSids : []));
    expect(inserted).toHaveLength(3);
  });

  it("ids written in the inserted Markdown are replaced when already used", () => {
    const ydoc = docOf(BASE);
    const beta = sid(ydoc, "Beta");
    const [r] = applySectionOps(ydoc, [
      { kind: "insert_end", markdown: `## Copy <!-- ss {"sid":"${beta}"} -->\n\nx` },
    ]);
    expect(r!.ok && r!.insertedSids[0]).not.toBe(beta);
    expect(mapOf(ydoc).sections.filter((s) => s.sid === beta)).toHaveLength(1);
  });

  describe("replace_section and the ids of the body it replaces", () => {
    const TABLE = "| A | B |\n| --- | --- |\n| x | 1 |";
    const tidsOf = (ydoc: Y.Doc) =>
      ((jsonOf(ydoc).content ?? []) as JNode[]).flatMap((b) =>
        b.type === "table" && typeof b.attrs?.tid === "string" ? [b.attrs.tid as string] : []
      );
    const two = [
      "# T",
      "",
      "## One",
      "",
      "Body one.",
      "",
      TABLE,
      "",
      "### One child",
      "",
      TABLE,
      "",
      "## Two",
      "",
      TABLE,
      "",
    ].join("\n");

    it("a table the new Markdown carries on keeps its id", () => {
      const ydoc = docOf(two);
      const one = sid(ydoc, "One");
      const [mine] = tidsOf(ydoc);
      const [r] = applySectionOps(ydoc, [
        {
          kind: "replace_section",
          sid: one,
          expectHash: hash(ydoc, "One"),
          markdown: `Body one, rewritten.\n\n<!-- ss {"tid":"${mine}"} -->\n\n${TABLE}`,
        },
      ]);
      expect(r!.ok).toBe(true);
      expect(tidsOf(ydoc)).toContain(mine);
    });

    it("an id held by another section or a subsection is still replaced: ids stay unique across the document", () => {
      const ydoc = docOf(two);
      const one = sid(ydoc, "One");
      const [, child, other] = tidsOf(ydoc);
      const [r] = applySectionOps(ydoc, [
        {
          kind: "replace_section",
          sid: one,
          expectHash: hash(ydoc, "One"),
          markdown: [
            `<!-- ss {"tid":"${child}"} -->`,
            "",
            TABLE,
            "",
            `<!-- ss {"tid":"${other}"} -->`,
            "",
            TABLE,
          ].join("\n"),
        },
      ]);
      expect(r!.ok).toBe(true);
      const all = tidsOf(ydoc);
      expect(new Set(all).size).toBe(all.length);
      // The other section's table and the subsection's table keep theirs.
      expect(all).toContain(child);
      expect(all).toContain(other);
    });

    it("the same id written twice in the Markdown is kept once", () => {
      const ydoc = docOf(two);
      const one = sid(ydoc, "One");
      const [mine] = tidsOf(ydoc);
      applySectionOps(ydoc, [
        {
          kind: "replace_section",
          sid: one,
          expectHash: hash(ydoc, "One"),
          markdown: [
            `<!-- ss {"tid":"${mine}"} -->`,
            "",
            TABLE,
            "",
            `<!-- ss {"tid":"${mine}"} -->`,
            "",
            TABLE,
          ].join("\n"),
        },
      ]);
      const all = tidsOf(ydoc);
      expect(new Set(all).size).toBe(all.length);
    });
  });

  it("sections untouched by the ops survive a concurrent edit from another doc", () => {
    const server = docOf(BASE);
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const gamma = sid(server, "Gamma");
    const beta = sid(server, "Beta");

    // The client types into Gamma's body while the server rewrites Beta and inserts a section.
    const clientSV = Y.encodeStateVector(client);
    client.transact(() => {
      const frag = client.getXmlFragment(FRAGMENT_KEY);
      const gammaBody = frag.toArray()[9] as Y.XmlElement; // Gamma heading = 8, body = 9
      (gammaBody.get(0) as Y.XmlText).insert(0, "CLIENT ");
    });
    const clientDelta = Y.encodeStateAsUpdate(client, clientSV);

    const serverSV = Y.encodeStateVector(server);
    const res = applySectionOps(server, [
      {
        kind: "replace_section",
        sid: beta,
        expectHash: hash(server, "Beta"),
        markdown: "Beta rewritten.",
      },
      { kind: "insert_after", afterSid: beta, markdown: "## Delta\n\nD." },
    ]);
    expect(res.every((r) => r.ok)).toBe(true);
    const serverDelta = Y.encodeStateAsUpdate(server, serverSV);

    Y.applyUpdate(server, clientDelta);
    Y.applyUpdate(client, serverDelta);

    // Converged.
    expect(JSON.stringify(jsonOf(server))).toBe(JSON.stringify(jsonOf(client)));
    const merged = sectionsJSON(server);
    expect(merged[gamma]).toContain("CLIENT Gamma body.");
    expect(docToMarkdown(jsonOf(server))).toContain("Beta rewritten.");
    expect(docToMarkdown(jsonOf(server))).not.toContain("Beta body");
  });

  it("sectionHashesOfYDoc matches documentMap on the derived JSON", () => {
    const ydoc = docOf(BASE);
    const fromMap = Object.fromEntries(mapOf(ydoc).sections.map((s) => [s.sid, s.hash]));
    expect(sectionHashesOfYDoc(ydoc)).toEqual(fromMap);
  });
});

describe("concurrent merge leaves untouched sections identical", () => {
  it("title / Alpha / Alpha child / Gamma (with the client's edit) are byte-identical after merge", () => {
    const server = docOf(BASE);
    const before = sectionsJSON(server);
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const alpha = sid(server, "Alpha");
    const beta = sid(server, "Beta");

    // Client edit inside Alpha's body (a section the server does not touch).
    const sv = Y.encodeStateVector(client);
    client.transact(() => {
      const alphaBody = client.getXmlFragment(FRAGMENT_KEY).toArray()[3] as Y.XmlElement;
      (alphaBody.get(0) as Y.XmlText).insert(0, "EDIT ");
    });
    const clientDelta = Y.encodeStateAsUpdate(client, sv);
    const clientView = sectionsJSON(client);

    const ssv = Y.encodeStateVector(server);
    applySectionOps(server, [
      {
        kind: "replace_section",
        sid: beta,
        expectHash: hash(server, "Beta"),
        markdown: "New beta.",
      },
    ]);
    const serverDelta = Y.encodeStateAsUpdate(server, ssv);
    Y.applyUpdate(server, clientDelta);
    Y.applyUpdate(client, serverDelta);

    const after = sectionsJSON(server);
    expect(after).toEqual(sectionsJSON(client));
    for (const k of Object.keys(before)) {
      if (k === beta) continue;
      // Untouched by the ops: equal to what the client (who made the only other edit) sees.
      expect(after[k]).toBe(k === alpha ? clientView[k] : before[k]);
    }
    expect(after[alpha]).toContain("EDIT Alpha body.");
  });
});

describe("Sources", () => {
  it("mergeSources keeps existing numbers, reuses same-URL numbers and renumbers the markdown", () => {
    const existing = [
      { n: 1, title: "Src one", url: "https://one.com/a" },
      { n: 2, title: "Two", url: "https://two.com" },
    ];
    const md =
      "Fact A [[1]](https://www.one.com/a/?utm_source=x). Fact B \\[[2](https://new.com), [1](https://one.com/a)\\]. Plain [2]. Year [2024].";
    const r = mergeSources(existing, md, [
      { localN: 1, title: "One again", url: "https://www.one.com/a/?utm_source=x" },
      { localN: 2, title: "New", url: "https://new.com" },
    ]);
    expect(r.sources).toEqual([...existing, { n: 3, title: "New", url: "https://new.com" }]);
    expect(r.markdown).toBe(
      "Fact A [[1]](https://www.one.com/a/?utm_source=x). Fact B \\[[3](https://new.com), [1](https://one.com/a)\\]. Plain [3]. Year [2024]."
    );
    expect(r.unknown).toEqual([]);
  });

  it("handles the escaped link-text form docToMarkdown writes, and reports unknown numbers", () => {
    const r = mergeSources([], "A [\\[1\\]](https://x.com) B [\\[7\\]](https://y.com)", [
      { localN: 1, title: "X", url: "https://x.com" },
    ]);
    expect(r.markdown).toBe("A [\\[1\\]](https://x.com) B [\\[7\\]](https://y.com)");
    expect(r.unknown).toEqual([7]);
    const r2 = mergeSources(
      [{ n: 1, title: "Z", url: "https://z.com" }],
      "A [\\[1\\]](https://x.com)",
      [{ localN: 1, title: "X", url: "https://x.com" }]
    );
    expect(r2.markdown).toBe("A [\\[2\\]](https://x.com)");
  });

  it("writeSourcesSection rebuilds one section, merging duplicates and keeping notes", () => {
    const ydoc = docOf(
      BASE +
        "\n## Appendix\n\nKeep me.\n\n## Sources\n\n1. [Dup](https://dup.com) — https://dup.com\n\n† A dagger note.\n"
    );
    const before = sectionsJSON(ydoc);
    const existing = sourcesOfYDoc(ydoc);
    expect(existing.map((s) => s.n)).toEqual([1, 2]); // the duplicate "1" got the next number
    writeSourcesSection(ydoc, [...existing, { n: 3, title: "Three", url: "https://three.com" }]);
    const json = jsonOf(ydoc);
    const md = docToMarkdown(json);
    expect(md.match(/## Sources/g)).toHaveLength(1);
    expect(md).toContain("3. [Three](https://three.com) — https://three.com");
    expect(md).toContain("† A dagger note.");
    expect(md).toContain("Keep me.");
    expect(documentMap(json).sources.map((s) => s.n)).toEqual([1, 2, 3]);
    const after = sectionsJSON(ydoc);
    for (const k of Object.keys(before)) if (k !== "sources") expect(after[k]).toBe(before[k]);
  });

  it("Sources list: a web source prints its URL, an uploaded file prints its name alone", () => {
    const ydoc = docOf("## A\n\nText [1] [2].\n");
    writeSourcesSection(ydoc, [
      { n: 1, title: "Web page", url: "https://one.com/a" },
      { n: 2, title: "Atlas_Report.pdf", url: "document://11111111-1111-4111-8111-111111111111" },
    ]);
    const json = jsonOf(ydoc);
    // Writer: no printed address for the file; the app still keeps it as the link target.
    const raw = JSON.stringify(json);
    expect(raw).not.toMatch(/ — document:\/\//);
    expect(documentMap(json).sources[1]!.url).toBe(
      "document://11111111-1111-4111-8111-111111111111"
    );
    // Reader / export: no internal address anywhere, web source unchanged.
    const md = docToMarkdown(printableSources(json));
    expect(md).toContain("1. [Web page](https://one.com/a) — https://one.com/a");
    expect(md).toContain("2. Atlas_Report.pdf");
    expect(md).not.toContain("document://");
  });

  it("printableSources cleans a Sources list that already holds the address as text, and leaves the rest alone", () => {
    const legacy = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Body" }] },
        { type: "paragraph", content: [{ type: "text", text: "see document://keep-me" }] },
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Sources" }] },
        {
          type: "orderedList",
          attrs: { start: 1 },
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [
                    { type: "text", text: "Atlas.pdf" },
                    { type: "text", text: " — document://bf4d48a9-6911" },
                  ],
                },
              ],
            },
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Job file — saved://abc" }],
                },
              ],
            },
          ],
        },
      ],
    };
    const md = docToMarkdown(printableSources(legacy) as never);
    expect(md).toContain("1. Atlas.pdf");
    expect(md).toContain("2. Job file");
    expect(md).not.toContain("saved://");
    expect(md).not.toContain("bf4d48a9");
    expect(md).toContain("see document://keep-me");
  });

  it("writeSourcesSection creates the section when absent and is a no-op when unchanged", () => {
    const ydoc = docOf("## A\n\nText [1].\n");
    writeSourcesSection(ydoc, [{ n: 1, title: "One", url: "https://one.com" }]);
    const md = docToMarkdown(jsonOf(ydoc));
    expect(md).toMatch(/## Sources\n\n1\. \[One\]\(https:\/\/one\.com\) — https:\/\/one\.com/);
    const sv = Y.encodeStateVector(ydoc);
    writeSourcesSection(ydoc, [{ n: 1, title: "One", url: "https://one.com" }]);
    expect(Y.encodeStateAsUpdate(ydoc, sv).length).toBeLessThan(10); // nothing written
  });
});

describe("writeSourcesSection — Exa library pages (#53)", () => {
  it("labels an Exa library page and leaves other entries as they are", () => {
    const ydoc = docOf("## A\n\nText [1] [2].\n");
    writeSourcesSection(ydoc, [
      { n: 1, title: "One", url: "https://one.com" },
      {
        n: 2,
        title: "BPO market to hit $49.2B",
        url: "https://exa.ai/library/publication/bpo-market",
      },
    ]);
    const md = docToMarkdown(jsonOf(ydoc));
    expect(md).toContain("1. [One](https://one.com) — https://one.com\n");
    expect(md).toContain(
      "2. [BPO market to hit $49.2B](https://exa.ai/library/publication/bpo-market) — " +
        "https://exa.ai/library/publication/bpo-market (Exa library summary, original not linked)"
    );
  });
});

describe("applySectionOps — large document", () => {
  it("replaces one section of a ~200-section document quickly", () => {
    const parts: string[] = ["# Big", ""];
    for (let i = 0; i < 200; i++) {
      parts.push(`## S${i}`, "", "Body text with $1.5B and 4% [1]. ".repeat(40), "");
    }
    parts.push("## Sources", "", "1. [A](https://a.com) — https://a.com", "");
    const ydoc = docOf(parts.join("\n"));
    const target = mapOf(ydoc).sections[100]!;
    const t = performance.now();
    const [r] = applySectionOps(ydoc, [
      { kind: "replace_section", sid: target.sid, expectHash: target.hash, markdown: "New." },
    ]);
    const ms = performance.now() - t;
    expect(r!.ok).toBe(true);
    console.log(`[bench] applySectionOps (1 replace, 200 sections): ${ms.toFixed(1)} ms`);
    if (PERF) expect(ms).toBeLessThan(2000);
  }, 60_000);
});
