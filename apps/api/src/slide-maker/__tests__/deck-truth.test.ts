/**
 * The 4 Nov staging walk: a fix card said "Slide 6 changed" and "had been changed by hand" while the file's slide 6
 * read as before. What the card says about a change to slides is now what the analyst sees in the file:
 *   - a slide counts as changed by hand only when its words (or its pictures and charts) differ from what Moe last
 *     wrote, never because an editor's save wrote every slide's XML again;
 *   - a slide "changed" only when its words in the saved file differ; one that came out the same is as it was;
 *   - a slide whose layout is the analyst's (added by hand, or with pictures they put on it) changes by its words alone,
 *     in place, and the change card says so before Start;
 *   - the preview draws only the pages the change wrote;
 *   - a figure's source line names its own citation marks, "[1, 2]" both of them, and an uncited figure names none.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { changeSlides } from "../../document-agents/pptx.js";
import { wordsOnlyAhead } from "../../document-agents/deck-edit.js";
import { deckMaterial } from "../../document-agents/deck-material.js";
import { DECK_CHAT, DECK_SOURCES, snapshotOf } from "../../document-agents/__tests__/helpers.js";
import type { AgentDeps } from "../../document-agents/types.js";
import type { CallOpts } from "../../moe-next/llm.js";
import { layoutContext } from "../checks.js";
import { readFacts } from "../facts.js";
import { planOf, withPlan } from "../plan-file.js";
import { deckSlides, paragraphsOf, sameObjects, sameWords, slideParts } from "../splice.js";
import { fakeModel, sampleFacts, makeDeck } from "./fake-model.js";

const DATE = "13 October 2026";
const FILE = "00000000-0000-4000-8000-00000000f11e";
const HAND = "Dark stores now sit within two kilometres of most buyers.";

type Zip = Record<string, Uint8Array>;

async function moesDeck(pages = 6) {
  const made = await makeDeck(
    sampleFacts(),
    { pages, date: DATE },
    { model: fakeModel().model, signal: new AbortController().signal }
  );
  return withPlan(made.pptx, { plan: made.plan, facts: sampleFacts() });
}

/**
 * The slide's XML as an editor writes it again with nothing changed that anyone can see: attributes in another order,
 * one more attribute on each run, a run split in two, a letter written as an entity, line breaks between shapes.
 */
function savedAgain(xml: string): string {
  let split = false;
  let entity = false;
  return xml
    .replace(/<a:off x="(\d+)" y="(\d+)"\/>/g, '<a:off y="$2" x="$1"/>')
    .replace(/<a:rPr\b/g, '<a:rPr dirty="0"')
    .replace(
      /<a:r>(<a:rPr\b[^>]*\/>|<a:rPr\b[^>]*>[\s\S]*?<\/a:rPr>)<a:t>([^<]{6,})<\/a:t><\/a:r>/,
      (m, pr: string, t: string) => {
        if (split) return m;
        split = true;
        return `<a:r>${pr}<a:t>${t.slice(0, 3)}</a:t></a:r><a:r>${pr}<a:t>${t.slice(3)}</a:t></a:r>`;
      }
    )
    .replace(/<a:t>([^<&]*?)e/, (m, before: string) => {
      if (entity) return m;
      entity = true;
      return `<a:t>${before}&#101;`;
    })
    .replace(/><(p:sp|p:pic|p:graphicFrame|a:p)\b/g, ">\n  <$1");
}

/** The deck saved in the editor: every slide written again, `hand` edits made, and the plan part gone. */
function editorSave(moe: Buffer, hand: Record<number, (xml: string) => string> = {}): Buffer {
  const zip = unzipSync(new Uint8Array(moe));
  slideParts(zip).forEach((part, i) => {
    const xml = savedAgain(strFromU8(zip[part]!));
    zip[part] = strToU8(hand[i + 1] ? hand[i + 1]!(xml) : xml);
  });
  delete zip["simplesurface/slide-plan.json"];
  return Buffer.from(zipSync(zip, { level: 6 }));
}

/** The analyst's own sentence typed over the slide's last run of text. */
const typed = (xml: string) => {
  const i = xml.lastIndexOf("<a:t>");
  const j = xml.indexOf("</a:t>", i);
  return `${xml.slice(0, i)}<a:t>${HAND}${xml.slice(j)}`;
};

/**
 * A slide the analyst added by hand: a copy of slide `from`'s layout and pictures, in their words, after the last slide
 * or, given `at`, as slide `at`.
 */
function addedByHand(file: Buffer, from: number, at?: number): Buffer {
  const zip: Zip = unzipSync(new Uint8Array(file));
  const parts = slideParts(zip);
  const src = parts[from - 1]!;
  let n = 0;
  zip["ppt/slides/slide99.xml"] = strToU8(
    strFromU8(zip[src]!).replace(/<a:t>[^<]*<\/a:t>/g, () => `<a:t>Handmade line ${++n}</a:t>`)
  );
  const rels = strFromU8(zip[src.replace(/([^/]+)$/, "_rels/$1.rels")]!).replace(
    /<Relationship\b[^>]*notesSlide[^>]*\/>/g,
    ""
  );
  zip["ppt/slides/_rels/slide99.xml.rels"] = strToU8(rels);
  const pres = strFromU8(zip["ppt/presentation.xml"]!);
  const id = '<p:sldId id="999" r:id="rId999"/>';
  let nth = 0;
  zip["ppt/presentation.xml"] = strToU8(
    at === undefined
      ? pres.replace("</p:sldIdLst>", `${id}</p:sldIdLst>`)
      : pres.replace(/<p:sldId\b[^>]*\/>/g, (m) => (++nth === at ? `${id}${m}` : m))
  );
  const presRels = strFromU8(zip["ppt/_rels/presentation.xml.rels"]!);
  zip["ppt/_rels/presentation.xml.rels"] = strToU8(
    presRels.replace(
      "</Relationships>",
      '<Relationship Id="rId999" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide99.xml"/></Relationships>'
    )
  );
  const types = strFromU8(zip["[Content_Types].xml"]!);
  zip["[Content_Types].xml"] = strToU8(
    types.replace(
      "</Types>",
      '<Override PartName="/ppt/slides/slide99.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>'
    )
  );
  return Buffer.from(zipSync(zip, { level: 6 }));
}

/** A filler for Moe's own slides (the fake), and for a slide's words alone: `words` answers that call. */
function modelWith(words: (paragraphs: string[]) => unknown, seen: string[] = []) {
  const inner = fakeModel();
  return {
    chatJSON: (async (o: CallOpts) => {
      const text = o.messages
        .filter((m) => m.role === "user")
        .map((m) => (typeof m.content === "string" ? m.content : ""))
        .join("\n");
      if (!text.includes("THE SLIDE'S PARAGRAPHS NOW"))
        return (inner.model.chatJSON as unknown as (o: CallOpts) => Promise<unknown>)(o);
      seen.push(text);
      const block = /THE SLIDE'S PARAGRAPHS NOW[^\n]*\n([\s\S]*?)\n\n/.exec(text)![1]!;
      const data = words(block.split("\n").map((l) => l.replace(/^\d+\. /, "")));
      return {
        data,
        calls: [
          {
            message: { role: "assistant", content: JSON.stringify(data) },
            finish: "stop",
            host: "together",
            model: "deepseek-v4-pro",
            ms: 1,
            inTok: 100,
            cachedTok: 0,
            outTok: 50,
            thinkTok: 0,
            usd: 0.001,
          },
        ],
      };
    }) as AgentDeps["model"]["chatJSON"],
  };
}

function deps(over: Partial<AgentDeps>): AgentDeps {
  return {
    onStep: () => {},
    onSpend: () => {},
    signal: new AbortController().signal,
    model: fakeModel().model,
    ...over,
  };
}

const xfrms = (xml: string) => xml.match(/<a:xfrm\b[\s\S]*?<\/a:xfrm>/g) ?? [];
const pics = (xml: string) => xml.match(/<p:pic\b[\s\S]*?<\/p:pic>/g) ?? [];

describe("what counts as changed by hand: what the analyst sees, never the file's bytes", () => {
  it("an editor's save that writes every slide again changes no slide's words, pictures or charts", async () => {
    const moe = await moesDeck();
    const before = deckSlides(moe);
    const after = deckSlides(editorSave(moe));
    after.forEach((s, i) => {
      // Every slide's bytes differ, and every slide reads the same.
      expect(s.hash).not.toBe(before[i]!.hash);
      expect(s.paragraphs).toEqual(before[i]!.paragraphs);
      expect([s.pictures, s.frames]).toEqual([before[i]!.pictures, before[i]!.frames]);
    });
  }, 60_000);

  it("after an editor's save, a fix to slides 3 and 4 names the sentence the analyst typed on slide 3 that the fill replaced, and says nothing of slide 4", async () => {
    const moe = await moesDeck();
    const current = editorSave(moe, { 3: typed });
    const res = await changeSlides(
      {
        fileId: FILE,
        changes: [
          { slide: 3, change: "Say it more plainly" },
          { slide: 4, change: "Lead with the margin" },
        ],
      },
      deps({ readDocument: async () => current, readVersions: async () => [async () => moe] })
    );
    // The fake's fill writes slide 3 afresh, so the analyst's sentence is not on it: never "starting from your edits".
    expect(res.resultLine).toBe(
      `Slides 3 and 4 changed; the other 4 are as they were. Slide 3 changed; your sentence “${HAND}” was replaced. The earlier version keeps it.`
    );
    expect(res.outcome?.changed).toEqual([3, 4]);
    // Every slide not asked about keeps the bytes the editor wrote.
    const was = unzipSync(new Uint8Array(current));
    const now = unzipSync(new Uint8Array(res.bytes));
    slideParts(was).forEach((part, i) => {
      if (i === 2 || i === 3) return;
      expect(Buffer.from(now[part]!).equals(Buffer.from(was[part]!))).toBe(true);
    });
  }, 60_000);

  it("the ask beats the keep: a hand-edited slide 6 asked to change changes, from the analyst's words, and keeps their sentence", async () => {
    const moe = await moesDeck(7);
    const current = editorSave(moe, { 6: typed });
    const seen: string[] = [];
    const inner = fakeModel({
      override: ({ edit, planned }) =>
        edit
          ? {
              skeleton: "full",
              headline: "Delivery got cheaper as stores got closer",
              blocks: [
                {
                  type: "points",
                  title: "What moved",
                  items: [
                    { icon: "target", heading: "Reach", text: HAND },
                    {
                      icon: "truck",
                      heading: "Delivery",
                      text: "Riders finished more runs each hour.",
                    },
                  ],
                },
              ],
              from: planned.from,
            }
          : undefined,
    });
    const res = await changeSlides(
      { fileId: FILE, changes: [{ slide: 6, change: "A sharper headline" }] },
      deps({
        model: {
          chatJSON: (async (o: CallOpts) => {
            for (const m of o.messages)
              if (m.role === "user" && typeof m.content === "string") seen.push(m.content);
            return (inner.model.chatJSON as unknown as (o: CallOpts) => Promise<unknown>)(o);
          }) as AgentDeps["model"]["chatJSON"],
        },
        readDocument: async () => current,
        readVersions: async () => [async () => moe],
      })
    );
    // The fill started from the analyst's words, and was told to make the change in full.
    const fill = seen.find((t) => t.includes("THE ANALYST ASKED FOR THIS CHANGE"))!;
    expect(fill).toContain(HAND);
    expect(fill).toMatch(/make the change asked in full/);
    const slide6 = deckSlides(res.bytes)[5]!.paragraphs;
    expect(slide6).toContain(HAND);
    expect(slide6).toContain("Delivery got cheaper as stores got closer");
    expect(res.resultLine).toBe(
      "Slide 6 changed; the other 6 are as they were. Slide 6 changed, starting from your edits."
    );
  }, 60_000);
});

describe('"changed" means the saved file changed', () => {
  it("a fill that comes back with the slide's own words changes nothing, and the card says so", async () => {
    const moe = await moesDeck();
    const plan = planOf(moe)!.plan;
    const echo = fakeModel({
      override: ({ index, edit }) => (edit ? plan.slides[index]!.slide : undefined),
    });
    const res = await changeSlides(
      { fileId: FILE, changes: [{ slide: 4, change: "Lead with the margin" }] },
      deps({ model: echo.model, readDocument: async () => moe })
    );
    expect(res.resultLine).toBe(
      "No slide changed. Slide 4 came out with the same words, so it is as it was."
    );
    expect(res.outcome?.changed).toEqual([]);
    expect(res.outcome?.same).toEqual([4]);
    // Not put in: slide 4 keeps its bytes.
    const was = unzipSync(new Uint8Array(moe));
    const now = unzipSync(new Uint8Array(res.bytes));
    const part = slideParts(was)[3]!;
    expect(Buffer.from(now[part]!).equals(Buffer.from(was[part]!))).toBe(true);
  }, 60_000);

  it("the preview draws only the page the change wrote, never the plan's words over the analyst's edits", async () => {
    const moe = await moesDeck();
    const current = editorSave(moe, { 2: typed, 3: typed });
    const drawn: number[][] = [];
    await changeSlides(
      { fileId: FILE, changes: [{ slide: 4, change: "Lead with the margin" }] },
      deps({
        readDocument: async () => current,
        readVersions: async () => [async () => moe],
        onPreview: (pages) => drawn.push((pages as { page: number }[]).map((p) => p.page)),
      })
    );
    expect(drawn.length).toBeGreaterThan(0);
    for (const pages of drawn) expect(pages).toEqual([4]);
  }, 60_000);
});

describe("a slide whose layout is the analyst's changes by its words alone", () => {
  it("a slide added by hand, with pictures: its words change in place, its pictures and positions stay", async () => {
    const moe = await moesDeck();
    const from = deckSlides(moe).findIndex((s, i) => i > 0 && s.pictures > 0) + 1;
    expect(from).toBeGreaterThan(1);
    const current = addedByHand(editorSave(moe), from);
    const page = deckSlides(current).length;
    // Before Start, the card says only its words can change.
    const ahead = await wordsOnlyAhead(
      {
        fileId: FILE,
        changes: [
          { slide: 2, change: "x" },
          { slide: page, change: "Say it is ours" },
        ],
      },
      { readDocument: async () => current, readVersions: async () => [async () => moe] }
    );
    expect([...ahead]).toEqual([
      [1, `Slide ${page} was added by hand: Moe can change its words, not its layout.`],
    ]);
    const res = await changeSlides(
      { fileId: FILE, changes: [{ slide: page, change: "Say it is ours" }] },
      deps({
        model: modelWith(() => ({ paragraphs: [{ n: 1, text: "Ours now" }] })),
        readDocument: async () => current,
        readVersions: async () => [async () => moe],
      })
    );
    const was = unzipSync(new Uint8Array(current));
    const now = unzipSync(new Uint8Array(res.bytes));
    const part = slideParts(was)[page - 1]!;
    const before = strFromU8(was[part]!);
    const after = strFromU8(now[part]!);
    expect(paragraphsOf(after)).toEqual(["Ours now", ...paragraphsOf(before).slice(1)]);
    expect(xfrms(after)).toEqual(xfrms(before));
    expect(pics(after)).toEqual(pics(before));
    const rels = "ppt/slides/_rels/slide99.xml.rels";
    expect(Buffer.from(now[rels]!).equals(Buffer.from(was[rels]!))).toBe(true);
    expect(res.resultLine).toBe(
      `Slide ${page} changed; the other ${page - 1} are as they were. Only the words of slide ${page} changed: its layout is yours, and it stays as you made it.`
    );
  }, 60_000);

  it("a figure on it comes from the facts as a ref, printed by code; a typed figure the facts don't give is declined", async () => {
    const moe = await moesDeck();
    const from = deckSlides(moe).findIndex((s, i) => i > 0 && s.pictures > 0) + 1;
    const current = addedByHand(editorSave(moe), from);
    const page = deckSlides(current).length;
    const fact = [...readFacts(sampleFacts()).figures.values()][0]!;
    const res = await changeSlides(
      { fileId: FILE, changes: [{ slide: page, change: "Give the size" }] },
      deps({
        model: modelWith(() => ({ paragraphs: [{ n: 1, text: `The market is {${fact.key}}` }] })),
        readDocument: async () => current,
        readVersions: async () => [async () => moe],
      })
    );
    expect(deckSlides(res.bytes)[page - 1]!.paragraphs[0]).toBe(`The market is ${fact.written}`);
    const declined = await changeSlides(
      { fileId: FILE, changes: [{ slide: page, change: "Give the size" }] },
      deps({
        model: modelWith(() => ({
          paragraphs: [{ n: 1, text: "The market grew 77.7% last year" }],
        })),
        readDocument: async () => current,
        readVersions: async () => [async () => moe],
      })
    );
    // Declined, the file left as it is: a finished outcome, with the reason (walk 5 Nov, Check B).
    expect(declined.replaces).toMatchObject({ documentId: FILE, unchanged: true });
    expect(declined.replaces!.line).toMatch(new RegExp(`so slide ${page} wasn't changed\\.`));
  }, 60_000);

  it("Moe's slide the analyst put a picture on: its words change in place, so the picture is not lost", async () => {
    const moe = await moesDeck();
    const page = deckSlides(moe).findIndex((s, i) => i > 0 && s.pictures > 0) + 1;
    const current = editorSave(moe, {
      [page]: (xml) => {
        const pic = pics(xml)[0]!;
        return xml.replace("</p:spTree>", `${pic}</p:spTree>`);
      },
    });
    const had = deckSlides(current)[page - 1]!;
    expect(had.pictures).toBe(deckSlides(moe)[page - 1]!.pictures + 1);
    const ahead = await wordsOnlyAhead(
      { fileId: FILE, changes: [{ slide: page, change: "Plainer" }] },
      { readDocument: async () => current, readVersions: async () => [async () => moe] }
    );
    expect(ahead.get(0)).toBe(
      `You added pictures or charts to slide ${page}: Moe can change its words, not its layout, so they stay.`
    );
    const res = await changeSlides(
      { fileId: FILE, changes: [{ slide: page, change: "Plainer" }] },
      deps({
        model: modelWith(() => ({ paragraphs: [{ n: 2, text: "Plainer words here" }] })),
        readDocument: async () => current,
        readVersions: async () => [async () => moe],
      })
    );
    const now = deckSlides(res.bytes)[page - 1]!;
    expect(now.pictures).toBe(had.pictures);
    expect(now.paragraphs[1]).toBe("Plainer words here");
    expect(res.resultLine).toMatch(new RegExp(`Only the words of slide ${page} changed`));
  }, 60_000);
});

describe("a figure's source line", () => {
  const facts = () =>
    readFacts({
      title: "India's cold-chain logistics market",
      sources: [
        {
          id: "A1",
          title: "The market",
          text: "The market grows at a 21.9% CAGR [1, 2].\n\nCold stores number 8,200 across the country.",
          publisher: "",
        },
      ],
      citations: [
        { n: 1, title: "Mordor Intelligence" },
        { n: 2, title: "IMARC Group" },
      ],
    });
  const keyOf = (f: ReturnType<typeof facts>, written: string) =>
    [...f.figures.values()].find((x) => x.written.startsWith(written))!.key;

  it("names both sources of a figure marked [1, 2]", () => {
    const f = facts();
    const key = keyOf(f, "21.9");
    expect(f.figures.get(key)!.cites).toEqual([1, 2]);
    const line = layoutContext(f, { section: "", page: 2, summary: false }).sourceFor([key]);
    expect(line).toBe("Sources: Mordor Intelligence; IMARC Group.");
  });

  it("names no source for a figure with no citation mark, and never the deck's title", () => {
    const f = facts();
    const line = layoutContext(f, { section: "", page: 2, summary: false }).sourceFor([
      keyOf(f, "8,200"),
    ]);
    expect(line).toBe("");
  });

  it("the deck's material gives Moe's own answers no publisher to fall back on", () => {
    const read = deckMaterial(
      { messages: DECK_CHAT, sessionSources: DECK_SOURCES, report: snapshotOf() },
      [{ title: "The market", from: { answers: [1], parts: ["Pricing"] } }],
      "Coffee pods"
    );
    expect(read.facts.sources.length).toBeGreaterThan(1);
    for (const s of read.facts.sources) expect(s.publisher).toBe("");
  });
});

/** The analyst's own picture put on a slide in the editor (a copy of one of its pictures, on top). */
const withPicture = (xml: string) => xml.replace("</p:spTree>", `${pics(xml)[0]!}</p:spTree>`);

/**
 * The 4 Nov edit walk, steps 4 to 7: Moe's deck; in the editor the analyst types on slide 2, puts a picture on one of
 * Moe's slides with pictures of its own (`pic`) and adds a slide; then Moe changes other slides; then the analyst asks
 * for a change to `pic`. Moe's own changes save files that hold the analyst's edits: what Moe drew is kept per slide, so
 * those edits never come to look like Moe's.
 */
describe("what Moe drew is kept per slide, so a later change still sees the analyst's edits", () => {
  async function walk() {
    const moe = await moesDeck();
    const pic = deckSlides(moe).findIndex((s, i) => i > 1 && s.pictures > 0) + 1;
    expect(pic).toBeGreaterThan(2);
    const edited = addedByHand(editorSave(moe, { 2: typed, [pic]: withPicture }), 2);
    const untouched = [3, 4, 5].find((p) => p !== pic)!;
    return { moe, pic, edited, untouched, added: deckSlides(edited).length };
  }
  const plainer = () => modelWith(() => ({ paragraphs: [{ n: 2, text: "Plainer words here" }] }));
  const ownLayout = (page: number) =>
    `You added pictures or charts to slide ${page}: Moe can change its words, not its layout, so they stay.`;

  it("after Moe changed the words of the slide added by hand, a change to the slide with the analyst's picture keeps it, and the card said so before Start", async () => {
    const { moe, pic, edited, untouched, added } = await walk();
    const versions = [async () => edited, async () => moe];
    const step6 = await changeSlides(
      { fileId: FILE, changes: [{ slide: added, change: "Say it is ours" }] },
      deps({
        model: modelWith(() => ({ paragraphs: [{ n: 1, text: "Ours now" }] })),
        readDocument: async () => edited,
        readVersions: async () => versions,
      })
    );
    const v6 = step6.bytes;
    // Moe's save kept the analyst's picture (the slide's bytes), and carries the plan again.
    expect(planOf(v6)).not.toBeNull();
    expect(deckSlides(v6)[pic - 1]!.pictures).toBe(deckSlides(edited)[pic - 1]!.pictures);

    const ahead = await wordsOnlyAhead(
      { fileId: FILE, changes: [{ slide: pic, change: "Plainer" }] },
      { readDocument: async () => v6, readVersions: async () => versions }
    );
    expect(ahead.get(0)).toBe(ownLayout(pic));
    const step7 = await changeSlides(
      { fileId: FILE, changes: [{ slide: pic, change: "Plainer" }] },
      deps({ model: plainer(), readDocument: async () => v6, readVersions: async () => versions })
    );
    const v7 = step7.bytes;
    expect(deckSlides(v7)[pic - 1]!.pictures).toBe(deckSlides(edited)[pic - 1]!.pictures);
    expect(deckSlides(v7)[pic - 1]!.paragraphs[1]).toBe("Plainer words here");
    expect(step7.resultLine).toMatch(new RegExp(`Only the words of slide ${pic} changed`));

    // Slide 2's words, typed by hand before both of Moe's changes, still read as the analyst's.
    const later = [async () => v6, ...versions];
    const step8 = await changeSlides(
      { fileId: FILE, changes: [{ slide: 2, change: "Say it more plainly" }] },
      deps({ readDocument: async () => v7, readVersions: async () => later })
    );
    // Still the analyst's: the fake's fill does not keep their sentence, and the card names it, and only it, as replaced.
    // (The fake's points slides read word for word alike: each is matched at its own place in the plan.)
    expect(step8.resultLine).toContain(`Slide 2 changed; your sentence “${HAND}” was replaced.`);
    expect(step8.resultLine).not.toContain("starting from your edits");
    // A slide nobody touched is filled again as Moe's own.
    const step9 = await changeSlides(
      { fileId: FILE, changes: [{ slide: untouched, change: "Lead with the margin" }] },
      deps({ readDocument: async () => v7, readVersions: async () => later })
    );
    expect(step9.resultLine).toBe(
      `Slide ${untouched} changed; the other ${added - 1} are as they were.`
    );
  }, 90_000);

  it("after Moe refilled another slide, the picture survives a change to its slide, twice, and an editor's save between", async () => {
    const { moe, pic, edited, untouched } = await walk();
    const had = deckSlides(edited)[pic - 1]!.pictures;
    let versions = [async () => edited, async () => moe];
    let file = (
      await changeSlides(
        { fileId: FILE, changes: [{ slide: untouched, change: "Lead with the margin" }] },
        deps({ readDocument: async () => edited, readVersions: async () => versions })
      )
    ).bytes;
    for (const round of [1, 2, 3]) {
      if (round === 3) {
        // The analyst opens the file in the editor again: the plan part goes, every slide is written again.
        const kept = file;
        versions = [async () => kept, ...versions];
        file = editorSave(file);
      }
      const now = file;
      const ahead = await wordsOnlyAhead(
        { fileId: FILE, changes: [{ slide: pic, change: "Plainer" }] },
        { readDocument: async () => now, readVersions: async () => versions }
      );
      expect(ahead.get(0)).toBe(ownLayout(pic));
      const res = await changeSlides(
        { fileId: FILE, changes: [{ slide: pic, change: "Plainer" }] },
        deps({
          model: plainer(),
          readDocument: async () => now,
          readVersions: async () => versions,
        })
      );
      expect(deckSlides(res.bytes)[pic - 1]!.pictures).toBe(had);
      versions = [async () => now, ...versions];
      file = res.bytes;
    }
  }, 90_000);

  it("Moe's own pictures on a slide it filled again are Moe's: after an editor's save it is filled again, not kept as the analyst's", async () => {
    const moe = await moesDeck();
    const pic = deckSlides(moe).findIndex((s, i) => i > 1 && s.pictures > 0) + 1;
    const refilled = (
      await changeSlides(
        { fileId: FILE, changes: [{ slide: pic, change: "Lead with the margin" }] },
        deps({ readDocument: async () => moe })
      )
    ).bytes;
    expect(deckSlides(refilled)[pic - 1]!.pictures).toBeGreaterThan(0);
    const saved = editorSave(refilled);
    const versions = async () => [async () => refilled, async () => moe];
    const ahead = await wordsOnlyAhead(
      { fileId: FILE, changes: [{ slide: pic, change: "Plainer" }] },
      { readDocument: async () => saved, readVersions: versions }
    );
    expect([...ahead]).toEqual([]);
    const res = await changeSlides(
      { fileId: FILE, changes: [{ slide: pic, change: "Plainer" }] },
      deps({ readDocument: async () => saved, readVersions: versions })
    );
    // Filled again as Moe's own slide (the fake fills it the same way twice, so it comes out the same): never a
    // words-only change, never "starting from your edits".
    expect(res.resultLine).toBe(
      `No slide changed. Slide ${pic} came out with the same words, so it is as it was.`
    );
  }, 90_000);

  it("a new title swapped in place leaves every untouched slide reading as Moe drew it", async () => {
    const moe = await moesDeck();
    // Slide 2 typed on, the plan part gone (runs not split: the in-place swap finds the title in one run).
    const zip = unzipSync(new Uint8Array(moe));
    const two = slideParts(zip)[1]!;
    zip[two] = strToU8(typed(strFromU8(zip[two]!)));
    delete zip["simplesurface/slide-plan.json"];
    const edited = Buffer.from(zipSync(zip, { level: 6 }));
    const retitled = (
      await changeSlides(
        { fileId: FILE, changes: [], title: "Dark stores, closer" },
        deps({ readDocument: async () => edited, readVersions: async () => [async () => moe] })
      )
    ).bytes;
    const versions = async () => [async () => edited, async () => moe];
    const four = await changeSlides(
      { fileId: FILE, changes: [{ slide: 4, change: "Lead with the margin" }] },
      deps({ readDocument: async () => retitled, readVersions: versions })
    );
    expect(four.resultLine).toBe("Slide 4 changed; the other 5 are as they were.");
    const second = await changeSlides(
      { fileId: FILE, changes: [{ slide: 2, change: "Say it more plainly" }] },
      deps({ readDocument: async () => retitled, readVersions: versions })
    );
    expect(second.resultLine).toContain(`Slide 2 changed; your sentence “${HAND}” was replaced.`);
  }, 90_000);
});

/**
 * Plan slides that read alike: the fake's points slides (plan rows 0, 2 and 4) read word for word alike. When a slide
 * added by hand puts the file's count off the plan's, a page is matched to the plan slide at its own place, never the
 * first that reads like it: a change lands on its own plan slide and only its record changes.
 */
describe("plan slides that read alike are matched at their own place in the plan", () => {
  async function changed(current: Buffer, moe: Buffer, slide: number) {
    const res = await changeSlides(
      { fileId: FILE, changes: [{ slide, change: "Lead with the margin" }] },
      deps({ readDocument: async () => current, readVersions: async () => [async () => moe] })
    );
    const was = planOf(moe)!.drawn!;
    const drawn = planOf(res.bytes)!.drawn!;
    return { res, was, drawn };
  }

  it("a slide added by hand after the last: a change to slide 6 is recorded on plan row 4, not row 0", async () => {
    const moe = await moesDeck();
    const current = addedByHand(editorSave(moe), 2);
    expect(deckSlides(current)).toHaveLength(7);
    const { res, was, drawn } = await changed(current, moe, 6);
    expect(res.resultLine).toBe("Slide 6 changed; the other 6 are as they were.");
    expect(drawn[4]).not.toEqual(was[4]);
    expect(drawn[4]!.paragraphs).toEqual(deckSlides(res.bytes)[5]!.paragraphs);
    for (const row of [0, 1, 2, 3]) expect(drawn[row], `row ${row}`).toEqual(was[row]);
  }, 60_000);

  it("a slide added by hand as slide 2: a change to slide 5 is recorded on plan row 2, and slide 2 reads as added by hand", async () => {
    const moe = await moesDeck();
    const current = addedByHand(editorSave(moe), 3, 2);
    expect(deckSlides(current)[1]!.paragraphs[0]).toMatch(/^Handmade line 1/);
    const ahead = await wordsOnlyAhead(
      {
        fileId: FILE,
        changes: [
          { slide: 2, change: "x" },
          { slide: 5, change: "x" },
        ],
      },
      { readDocument: async () => current, readVersions: async () => [async () => moe] }
    );
    expect([...ahead]).toEqual([
      [0, "Slide 2 was added by hand: Moe can change its words, not its layout."],
    ]);
    const { res, was, drawn } = await changed(current, moe, 5);
    expect(res.resultLine).toBe("Slide 5 changed; the other 6 are as they were.");
    expect(drawn[2]).not.toEqual(was[2]);
    expect(drawn[2]!.paragraphs).toEqual(deckSlides(res.bytes)[4]!.paragraphs);
    for (const row of [0, 1, 3, 4]) expect(drawn[row], `row ${row}`).toEqual(was[row]);
  }, 60_000);
});

/**
 * The real files from the 4 Nov walk: Moe's build (made before the record was kept, so its plan carries none) and the
 * OnlyOffice save after the analyst typed on slide 2, put a picture on slide 3 and added slide 5 (the picture shrunk to
 * one pixel, the editor's name taken out).
 */
describe("the 4 Nov walk's own files", () => {
  const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
  const built = fixture("walk-4nov-built.pptx");
  const saved = fixture("walk-4nov-editor-save.pptx");

  it("OnlyOffice's save keeps every untouched slide's words and Moe's own pictures; it shows the analyst's edits", () => {
    // What Moe drew on plan rows 0 to 4: the build's slides after the cover.
    expect(planOf(built)!.plan.slides).toHaveLength(5);
    const drawn = deckSlides(built).slice(1);
    const now = deckSlides(saved);
    expect(now).toHaveLength(7);
    // Slides 2, 3, 4, 6 and 7 are plan rows 0 to 4; slide 5 was added by hand.
    const rows: [number, number][] = [
      [2, 0],
      [3, 1],
      [4, 2],
      [6, 3],
      [7, 4],
    ];
    for (const [page, row] of rows) {
      const s = now[page - 1]!;
      const d = drawn[row]!;
      expect(sameWords(s.paragraphs, d.paragraphs), `slide ${page} words`).toBe(page !== 2);
      expect(sameObjects(s, d), `slide ${page} objects`).toBe(page !== 3);
    }
    expect([drawn[1]!.pictures, now[2]!.pictures]).toEqual([4, 5]);
  });

  it("after Moe changed the words of slide 5, the card before a change to slide 3 says its picture stays, and it does", async () => {
    const step6 = await changeSlides(
      { fileId: FILE, changes: [{ slide: 5, change: "Who runs the market" }] },
      deps({
        model: modelWith(() => ({ paragraphs: [{ n: 1, text: "Who runs the market" }] })),
        readDocument: async () => saved,
        readVersions: async () => [async () => built],
      })
    );
    const v6 = step6.bytes;
    expect(deckSlides(v6)[4]!.paragraphs[0]).toBe("Who runs the market");
    const versions = async () => [async () => saved, async () => built];
    const ahead = await wordsOnlyAhead(
      { fileId: FILE, changes: [{ slide: 3, change: "Change the headline" }] },
      { readDocument: async () => v6, readVersions: versions }
    );
    expect(ahead.get(0)).toBe(
      "You added pictures or charts to slide 3: Moe can change its words, not its layout, so they stay."
    );
    const step7 = await changeSlides(
      { fileId: FILE, changes: [{ slide: 3, change: "Change the headline" }] },
      deps({
        model: modelWith(() => ({
          paragraphs: [
            { n: 2, text: "A fragmented market, led by Snowman, ColdEX and Gati Kausar" },
          ],
        })),
        readDocument: async () => v6,
        readVersions: versions,
      })
    );
    const slide3 = deckSlides(step7.bytes)[2]!;
    expect(slide3.pictures).toBe(5);
    expect(slide3.paragraphs[1]).toBe(
      "A fragmented market, led by Snowman, ColdEX and Gati Kausar"
    );
  }, 60_000);
});

/**
 * The 5 Nov edit walk, step 6: the analyst typed " Hand edit one." on slide 2, then asked Moe to add the answer's second
 * estimate (USD 23.28 billion) there. The fill gave back Moe's old takeaways without the figure, and the card said
 * "Slide 2 changed, starting from your edits": the figure never landed and the typed sentence was gone. Now a change
 * lands or is declined, and the card names what the analyst typed that a change replaced.
 */
describe("walk 5 Nov: a change lands, or it is declined; the analyst's typed words are named when replaced", () => {
  const ONE = "Hand edit one.";
  const KEPT = "More stores per area shortened every trip.";
  const ASK = "Add the second estimate to the takeaways: USD 23.28 billion in 2025.";

  /** Moe's 6-slide deck whose slide 2 may also draw on a source giving the wider market's size (S4). */
  async function walkDeck() {
    const moe = await moesDeck();
    const file = planOf(moe)!;
    file.facts.sources.push({
      id: "S4",
      title: "Market estimate",
      url: "https://example.com/estimate",
      text: "The wider market was USD 23.28 billion in 2025.",
    });
    file.plan.slides[0]!.planned.from = [...file.plan.slides[0]!.planned.from, "S4.p1"];
    const built = withPlan(moe, file);
    const fig = [...readFacts(file.facts).figures.values()].find((f) => f.itemId === "S4.p1")!;
    expect(fig.written).toMatch(/23\.28/);
    // Saved in the editor with " Hand edit one." typed after one of slide 2's points.
    const current = editorSave(built, { 2: (xml) => xml.replace(KEPT, `${KEPT} ${ONE}`) });
    expect(deckSlides(current)[1]!.paragraphs).toContain(`${KEPT} ${ONE}`);
    return { built, current, fig, original: planOf(built)!.plan.slides[0]!.slide };
  }

  /** Slide 2 (plan row 0) as the fill returns it: the figure placed or not, the typed sentence kept or not. */
  const slideTwo = (o: { figure?: string; keep: boolean; from: string[]; headline?: string }) => ({
    skeleton: "full",
    headline: o.headline ?? "Point a explains what drove the change",
    blocks: [
      {
        type: "points",
        title: "What moved",
        items: [
          { icon: "target", heading: "Density", text: o.keep ? `${KEPT} ${ONE}` : KEPT },
          {
            icon: "truck",
            heading: "Market",
            text: o.figure
              ? `The wider market was {${o.figure}} in 2025.`
              : "Riders finished more runs each hour.",
          },
        ],
      },
    ],
    from: o.from,
  });

  /** A model whose slide-2 fill is `two` (every round), keeping slide 2's prompts, one per call. */
  function walkModel(two: (planned: { from: string[] }) => unknown) {
    const prompts: string[] = [];
    const inner = fakeModel({
      override: ({ index, edit, planned }) => (edit && index === 0 ? two(planned) : undefined),
    });
    const model = {
      chatJSON: (async (o: CallOpts) => {
        const users = o.messages.filter((m) => m.role === "user");
        const text = users.map((m) => (typeof m.content === "string" ? m.content : ""));
        if (text[0]!.includes("YOUR SLIDE, 1 of") && text[0]!.includes("THE ANALYST ASKED"))
          prompts.push(text.join("\n"));
        return (inner.model.chatJSON as unknown as (o: CallOpts) => Promise<unknown>)(o);
      }) as AgentDeps["model"]["chatJSON"],
    };
    return { model, prompts };
  }

  it("a fill that echoes Moe's takeaways without the figure: after one fix round slide 2 isn't changed, keeps its bytes, and still reads as hand-edited", async () => {
    const { built, current, original } = await walkDeck();
    const m = walkModel(() => original);
    const res = await changeSlides(
      {
        fileId: FILE,
        changes: [
          { slide: 2, change: ASK },
          { slide: 4, change: "Lead with the margin" },
        ],
      },
      deps({
        model: m.model,
        readDocument: async () => current,
        readVersions: async () => [async () => built],
      })
    );
    // The fill, then one fix round that asked for the figure: no more.
    expect(m.prompts).toHaveLength(2);
    expect(m.prompts[1]).toContain(
      "The change asks for USD 23.28 billion; show it from its fact, or say it can't be shown."
    );
    expect(res.resultLine).toContain("so slide 2 wasn't changed.");
    expect(res.resultLine).toContain("USD 23.28 billion");
    expect(res.resultLine).not.toContain("starting from your edits");
    expect(res.outcome?.changed).toEqual([4]);
    // Slide 2 keeps its bytes, the analyst's sentence included.
    const was = unzipSync(new Uint8Array(current));
    const now = unzipSync(new Uint8Array(res.bytes));
    const part = slideParts(was)[1]!;
    expect(Buffer.from(now[part]!).equals(Buffer.from(was[part]!))).toBe(true);
    // The record still holds what Moe drew there, so slide 2 still reads as hand-edited.
    const drawn = planOf(res.bytes)!.drawn![0]!;
    expect(drawn.paragraphs).toEqual(deckSlides(built)[1]!.paragraphs);
    expect(sameWords(deckSlides(res.bytes)[1]!.paragraphs, drawn.paragraphs)).toBe(false);
  }, 90_000);

  it("a fill that lands the figure but drops the typed sentence: slide 2 changed, and the card names the sentence replaced", async () => {
    const { built, current, fig } = await walkDeck();
    const m = walkModel((planned) =>
      slideTwo({ figure: fig.key, keep: false, from: planned.from })
    );
    const res = await changeSlides(
      { fileId: FILE, changes: [{ slide: 2, change: ASK }] },
      deps({
        model: m.model,
        readDocument: async () => current,
        readVersions: async () => [async () => built],
      })
    );
    expect(deckSlides(res.bytes)[1]!.paragraphs.join(" ")).toContain(fig.written);
    expect(res.resultLine).toBe(
      "Slide 2 changed; the other 5 are as they were. Slide 2 changed; your sentence “Hand edit one.” was replaced. The earlier version keeps it."
    );
  }, 90_000);

  it("a fill that lands the figure and keeps the typed sentence: changed, starting from the analyst's edits, and the fill was told to keep them", async () => {
    const { built, current, fig } = await walkDeck();
    const m = walkModel((planned) => slideTwo({ figure: fig.key, keep: true, from: planned.from }));
    const res = await changeSlides(
      { fileId: FILE, changes: [{ slide: 2, change: ASK }] },
      deps({
        model: m.model,
        readDocument: async () => current,
        readVersions: async () => [async () => built],
      })
    );
    expect(m.prompts[0]).toContain(
      `The analyst typed these sentences on the slide themselves: keep each, word for word, unless the change asks to change it.\n${ONE}`
    );
    expect(res.resultLine).toBe(
      "Slide 2 changed; the other 5 are as they were. Slide 2 changed, starting from your edits."
    );
  }, 90_000);

  it("after a refill that kept the typed sentence, the record holds Moe's words only: the next change still starts from the analyst's edits", async () => {
    const { built, current, fig } = await walkDeck();
    const keep = (planned: { from: string[] }) =>
      slideTwo({ figure: fig.key, keep: true, from: planned.from });
    const first = await changeSlides(
      { fileId: FILE, changes: [{ slide: 2, change: ASK }] },
      deps({
        model: walkModel(keep).model,
        readDocument: async () => current,
        readVersions: async () => [async () => built],
      })
    );
    const drawn = planOf(first.bytes)!.drawn![0]!;
    expect(drawn.paragraphs.join(" ")).not.toContain(ONE);
    expect(drawn.paragraphs.join(" ")).toContain(fig.written);
    const plainer = (planned: { from: string[] }) =>
      slideTwo({
        figure: fig.key,
        keep: true,
        from: planned.from,
        headline: "What drove it, plainly",
      });
    const next = await changeSlides(
      { fileId: FILE, changes: [{ slide: 2, change: "Say it more plainly" }] },
      deps({
        model: walkModel(plainer).model,
        readDocument: async () => first.bytes,
        readVersions: async () => [async () => current, async () => built],
      })
    );
    expect(next.resultLine).toMatch(/Slide 2 changed, starting from your edits\./);
  }, 90_000);

  it("a words-only change on Moe's slide with the analyst's picture records Moe's words, never the sentence they typed there", async () => {
    const moe = await moesDeck();
    const page = deckSlides(moe).findIndex((s, i) => i > 1 && s.pictures > 0) + 1;
    const current = editorSave(moe, { [page]: (xml) => typed(withPicture(xml)) });
    expect(deckSlides(current)[page - 1]!.paragraphs).toContain(HAND);
    const res = await changeSlides(
      { fileId: FILE, changes: [{ slide: page, change: "Plainer" }] },
      deps({
        model: modelWith(() => ({ paragraphs: [{ n: 2, text: "Plainer words here" }] })),
        readDocument: async () => current,
        readVersions: async () => [async () => moe],
      })
    );
    expect(deckSlides(res.bytes)[page - 1]!.paragraphs).toContain(HAND);
    const drawn = planOf(res.bytes)!.drawn![page - 2]!;
    expect(drawn.paragraphs).toContain("Plainer words here");
    expect(drawn.paragraphs).not.toContain(HAND);
  }, 90_000);
});
