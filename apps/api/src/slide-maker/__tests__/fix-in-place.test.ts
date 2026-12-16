/**
 * Decks S4 (amended 3 Nov): "fix slides 3 and 4" on a deck changed by hand since Moe made it. Moe continues from the
 * file as it is now: the slides not named keep their bytes (hand edits and all), the named slides start from their
 * words as the file holds them, and only the named slides change.
 */
import { describe, expect, it } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { changeSlides } from "../../document-agents/pptx.js";
import { editDeck } from "../../document-agents/deck-edit.js";
import type { AgentDeps } from "../../document-agents/types.js";
import type { CallOpts } from "../../moe-next/llm.js";
import { planOf, withPlan } from "../plan-file.js";
import { deckSlides, paragraphsOf, slideParts, spliceSlides } from "../splice.js";
import { fakeModel, sampleFacts, makeDeck } from "./fake-model.js";

const DATE = "13 October 2026";
const FILE = "00000000-0000-4000-8000-00000000f11e";
/** The analyst's own sentence, typed into slide 3 in the editor. */
const HAND = "Dark stores now sit within two kilometres of most buyers.";

const relsOf = (part: string) => part.replace(/([^/]+)$/, "_rels/$1.rels");

/** Moe's deck, as stored: the plan inside it. */
async function moesDeck(pages = 6) {
  const made = await makeDeck(
    sampleFacts(),
    { pages, date: DATE },
    { model: fakeModel().model, signal: new AbortController().signal }
  );
  return withPlan(made.pptx, { plan: made.plan, facts: sampleFacts() });
}

/** The deck saved in the editor: one sentence typed on slides 3 and 5, and the plan part gone (the editor drops it). */
function handEdited(moe: Buffer): Buffer {
  const zip = unzipSync(new Uint8Array(moe));
  const parts = slideParts(zip);
  for (const at of [3, 5]) {
    const xml = strFromU8(zip[parts[at - 1]!]!);
    // The slide's last run of text becomes the analyst's sentence.
    const i = xml.lastIndexOf("<a:t>");
    const j = xml.indexOf("</a:t>", i);
    zip[parts[at - 1]!] = strToU8(`${xml.slice(0, i)}<a:t>${HAND}${xml.slice(j)}`);
  }
  delete zip["simplesurface/slide-plan.json"];
  return Buffer.from(zipSync(zip, { level: 6 }));
}

/** A filler that, given the slide's current words, keeps the analyst's sentence as one of its points. */
function keepingModel(seen: string[]) {
  const inner = fakeModel({
    override: ({ edit, planned }) =>
      edit
        ? {
            skeleton: "full",
            headline: planned.headline,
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
  return {
    chatJSON: (async (o: CallOpts) => {
      for (const m of o.messages)
        if (m.role === "user" && typeof m.content === "string") seen.push(m.content);
      return (inner.model.chatJSON as unknown as (o: CallOpts) => Promise<unknown>)(o);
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

describe("fixing slides in place on a deck changed by hand", () => {
  it("changes the two named slides and leaves every other slide's XML as the hand-edited file has it", async () => {
    const moe = await moesDeck();
    const current = handEdited(moe);
    const seen: string[] = [];
    const res = await changeSlides(
      {
        fileId: FILE,
        changes: [
          { slide: 3, change: "Say it more plainly" },
          { slide: 4, change: "Lead with the margin" },
        ],
      },
      deps({
        model: keepingModel(seen),
        readDocument: async () => current,
        // The plan is read from the version Moe made (the editor's save dropped it from the file).
        readVersions: async () => [async () => moe],
      })
    );
    const before = unzipSync(new Uint8Array(current));
    const after = unzipSync(new Uint8Array(res.bytes));
    const parts = slideParts(before);
    expect(slideParts(after)).toEqual(parts);
    for (const [i, part] of parts.entries()) {
      const page = i + 1;
      if (page === 3 || page === 4) {
        expect(Buffer.from(after[part]!).equals(Buffer.from(before[part]!))).toBe(false);
        continue;
      }
      // Byte for byte: the slide, its relationships, and what they point at.
      expect(Buffer.from(after[part]!).equals(Buffer.from(before[part]!))).toBe(true);
      expect(Buffer.from(after[relsOf(part)]!).equals(Buffer.from(before[relsOf(part)]!))).toBe(
        true
      );
    }
    // The hand-edited sentence on slide 5 (not named) is still there, as typed.
    expect(paragraphsOf(strFromU8(after[parts[4]!]!)).join(" ")).toContain(HAND);
    // The same file comes back: replaced in place, with the card's line from code.
    expect(res.replaces?.documentId).toBe(FILE);
    expect(res.resultLine).toMatch(/^Slides 3 and 4 changed; the other 4 are as they were\./);
    // Slide 3 had been changed by hand, slide 4 had not: the card says so for slide 3 alone.
    // Its tiles came back as the filler's points, and the card says that too (job 597dc96c: a form change is said).
    expect(res.resultLine).toMatch(
      / Slide 3 changed, starting from your edits\. Slide 3 now shows text only, not figure tiles\.$/
    );
    // The plan travels in the file again, for the next change.
    expect(planOf(res.bytes)?.plan.slides.length).toBe(5);
  }, 60_000);

  it("a hand-edited sentence on a named slide reaches its fill as the starting point and survives into it", async () => {
    const moe = await moesDeck();
    const current = handEdited(moe);
    const seen: string[] = [];
    const res = await changeSlides(
      { fileId: FILE, changes: [{ slide: 3, change: "Tighten the headline" }] },
      deps({
        model: keepingModel(seen),
        readDocument: async () => current,
        readVersions: async () => [async () => moe],
      })
    );
    const fills = seen.filter((t) => t.includes("THE ANALYST ASKED FOR THIS CHANGE"));
    expect(fills.length).toBeGreaterThan(0);
    expect(fills[0]).toContain(HAND);
    const slide3 = deckSlides(res.bytes)[2]!;
    expect(slide3.paragraphs).toContain(HAND);
  }, 60_000);

  it("on Moe's own file the other slides keep their bytes too, and nothing is said about hand layout", async () => {
    const moe = await moesDeck();
    const res = await changeSlides(
      { fileId: FILE, changes: [{ slide: 2, change: "Plainer" }] },
      deps({ readDocument: async () => moe })
    );
    const before = deckSlides(moe);
    const after = deckSlides(res.bytes);
    expect(after.length).toBe(before.length);
    after.forEach((s, i) => {
      if (i === 1) return;
      expect(s.hash).toBe(before[i]!.hash);
    });
    expect(res.resultLine).toBe("Slide 2 changed; the other 5 are as they were.");
  }, 60_000);

  it("a new title alone re-lays every page with no model call, and renames the file", async () => {
    const moe = await moesDeck();
    let calls = 0;
    const counting = fakeModel();
    const res = await changeSlides(
      { fileId: FILE, changes: [], title: "Quick commerce in 2027" },
      deps({
        model: {
          chatJSON: (async (o: CallOpts) => {
            calls++;
            return (counting.model.chatJSON as unknown as (o: CallOpts) => Promise<unknown>)(o);
          }) as AgentDeps["model"]["chatJSON"],
        },
        readDocument: async () => moe,
      })
    );
    expect(calls).toBe(0);
    const pages = deckSlides(res.bytes);
    expect(pages[0]!.paragraphs.join(" ")).toContain("Quick commerce in 2027");
    expect(pages.every((p) => !p.paragraphs.join(" ").includes("India quick commerce"))).toBe(true);
    expect(res.replaces?.rename).toBe("Quick commerce in 2027.pptx");
  }, 60_000);

  it("a new title on a deck changed by hand swaps the words in place: the hand edits stay", async () => {
    const moe = await moesDeck();
    const current = handEdited(moe);
    const res = await changeSlides(
      { fileId: FILE, changes: [], title: "Quick commerce in 2027" },
      deps({ readDocument: async () => current, readVersions: async () => [async () => moe] })
    );
    const pages = deckSlides(res.bytes);
    expect(pages[4]!.paragraphs.join(" ")).toContain(HAND);
    expect(pages.some((p) => p.paragraphs.join(" ").includes("Quick commerce in 2027"))).toBe(true);
  }, 60_000);

  it("a file with no plan anywhere is refused in plain words, and the cover is not a slide to refill", async () => {
    const moe = await moesDeck();
    const stripped = handEdited(moe);
    await expect(
      changeSlides(
        { fileId: FILE, changes: [{ slide: 3, change: "x" }] },
        deps({ readDocument: async () => stripped, readVersions: async () => [] })
      )
    ).rejects.toThrow(/has no slide plan in it/);
    // The cover is declined, not a failure (walk 5 Nov, Check B): the job ends with the reason, the file as it was.
    const cover = await changeSlides(
      { fileId: FILE, changes: [{ slide: 1, change: "x" }] },
      deps({ readDocument: async () => moe })
    );
    expect(cover.replaces).toMatchObject({ documentId: FILE, unchanged: true });
    expect(cover.replaces!.line).toMatch(/^Slide 1 is the cover/);
  }, 60_000);
});

describe("adding and removing slides in the deck as it is now", () => {
  const same = (a: Uint8Array | undefined, b: Uint8Array | undefined) =>
    !!a && !!b && Buffer.from(a).equals(Buffer.from(b));

  it("adds one slide after 4 in a 5-slide hand-edited deck: 6 slides, 1–4 and the old 5 as they were, the new one at 5", async () => {
    const moe = await moesDeck(5);
    const current = handEdited(moe);
    const res = await changeSlides(
      {
        fileId: FILE,
        changes: [{ kind: "add", slide: 4, change: "Top players in the market" }],
      },
      deps({ readDocument: async () => current, readVersions: async () => [async () => moe] })
    );
    const before = unzipSync(new Uint8Array(current));
    const after = unzipSync(new Uint8Array(res.bytes));
    const old = slideParts(before);
    const now = slideParts(after);
    expect(now).toHaveLength(6);
    // Slides 1–4 and the old 5 (now 6): the same parts, byte for byte, with their relationships.
    expect(now.slice(0, 4)).toEqual(old.slice(0, 4));
    expect(now[5]).toBe(old[4]);
    for (const part of old) {
      expect(same(after[part], before[part])).toBe(true);
      expect(same(after[relsOf(part)], before[relsOf(part)])).toBe(true);
    }
    // The new slide is a part of its own at position 5, drawn from the plan's new row.
    expect(old).not.toContain(now[4]);
    expect(paragraphsOf(strFromU8(after[now[4]!]!)).length).toBeGreaterThan(0);
    expect(res.resultLine).toMatch(/^A new slide added after 4; the other 5 are as they were\./);
    expect(planOf(res.bytes)?.plan.slides.length).toBe(5);
    expect(res.units).toBe("6 slides");
  }, 60_000);

  it("removes slide 3: the others are the same parts byte for byte, and its own parts go", async () => {
    const moe = await moesDeck();
    const current = handEdited(moe);
    const res = await changeSlides(
      { fileId: FILE, changes: [{ kind: "remove", slide: 3, change: "" }] },
      deps({ readDocument: async () => current, readVersions: async () => [async () => moe] })
    );
    const before = unzipSync(new Uint8Array(current));
    const after = unzipSync(new Uint8Array(res.bytes));
    const old = slideParts(before);
    const now = slideParts(after);
    expect(now).toEqual([old[0], old[1], old[3], old[4], old[5]]);
    for (const part of now) {
      expect(same(after[part], before[part])).toBe(true);
      expect(same(after[relsOf(part)], before[relsOf(part)])).toBe(true);
    }
    expect(after[old[2]!]).toBeUndefined();
    expect(res.resultLine).toBe("Slide 3 removed; the other 5 are as they were.");
    expect(planOf(res.bytes)?.plan.slides.length).toBe(4);
  }, 60_000);

  it("changes, adds and removes in one card", async () => {
    const moe = await moesDeck();
    const current = handEdited(moe);
    const res = await changeSlides(
      {
        fileId: FILE,
        changes: [
          { slide: 2, change: "Plainer" },
          { kind: "add", slide: 4, change: "Top players in the market" },
          { kind: "remove", slide: 6, change: "" },
        ],
      },
      deps({ readDocument: async () => current, readVersions: async () => [async () => moe] })
    );
    const before = unzipSync(new Uint8Array(current));
    const after = unzipSync(new Uint8Array(res.bytes));
    const old = slideParts(before);
    const now = slideParts(after);
    expect(now).toHaveLength(6);
    expect([now[0], now[1], now[2], now[3], now[5]]).toEqual([
      old[0],
      old[1],
      old[2],
      old[3],
      old[4],
    ]);
    for (const page of [1, 3, 4, 5]) {
      const part = old[page - 1]!;
      expect(same(after[part], before[part])).toBe(true);
    }
    expect(same(after[old[1]!], before[old[1]!])).toBe(false);
    expect(after[old[5]!]).toBeUndefined();
    expect(res.resultLine).toBe(
      "Slide 2 changed; a new slide added after 4; slide 6 removed; the other 4 are as they were."
    );
  }, 60_000);

  it("an add past the ceiling is declined with its reason; the rest of the card is made", async () => {
    const moe = await moesDeck();
    const r = await editDeck(
      {
        fileId: FILE,
        changes: [
          { slide: 2, change: "Plainer" },
          { kind: "add", slide: 4, change: "Top players in the market" },
        ],
      },
      deps({ readDocument: async () => moe }),
      { model: fakeModel().model, signal: new AbortController().signal },
      // The ceiling (setting:slides.max_slides, 40 live) set to the deck's own count here.
      { maxSlides: 6 }
    );
    expect(r.added).toEqual([]);
    expect(r.changed).toEqual([2]);
    expect(r.total).toBe(6);
    expect(r.line).toBe(
      "Slide 2 changed; the other 5 are as they were. A deck holds 6 slides at most, so the slide after 4 wasn't added."
    );
    // Nothing else on the card: nothing lands, and the file is left as it is, the reason its line.
    const none = await editDeck(
      { fileId: FILE, changes: [{ kind: "add", slide: 4, change: "Top players" }] },
      deps({ readDocument: async () => moe }),
      { model: fakeModel().model, signal: new AbortController().signal },
      { maxSlides: 6 }
    );
    expect(none.unchanged).toBe(true);
    expect(none.bytes).toBe(moe);
    expect(none.changed).toEqual([]);
    expect(none.line).toBe("A deck holds 6 slides at most, so the slide after 4 wasn't added.");
  }, 60_000);
});

describe("the splice keeps the file whole", () => {
  it("every relationship still points at a part the file holds, and the replaced slide's old parts are gone", async () => {
    const moe = await moesDeck();
    const other = await moesDeck();
    const out = unzipSync(
      new Uint8Array(
        spliceSlides(moe, other, [{ at: 2, from: 3 }, { after: 4, from: 5 }, { remove: 3 }])
      )
    );
    expect(slideParts(out)).toHaveLength(6);
    for (const name of Object.keys(out)) {
      if (!name.endsWith(".rels")) continue;
      const dir = name.replace(/_rels\/[^/]+$/, "");
      for (const m of strFromU8(out[name]!).matchAll(
        /Target="([^"]+)"(?! TargetMode="External")/g
      )) {
        const target = m[1]!.startsWith("/")
          ? m[1]!.slice(1)
          : new URL(m[1]!, `file:///${dir}`).pathname.slice(1);
        expect(out[decodeURIComponent(target)], `${name} → ${m[1]}`).toBeDefined();
      }
    }
    // Every content type the splice added names a part the file holds (pptxgenjs's own list is carried as it was).
    const had = strFromU8(unzipSync(new Uint8Array(moe))["[Content_Types].xml"]!);
    const types = strFromU8(out["[Content_Types].xml"]!);
    for (const m of types.matchAll(/PartName="\/([^"]+)"/g))
      if (!had.includes(`PartName="/${m[1]}"`))
        expect(out[m[1]!], `content type for a missing ${m[1]}`).toBeDefined();
  }, 60_000);
});
