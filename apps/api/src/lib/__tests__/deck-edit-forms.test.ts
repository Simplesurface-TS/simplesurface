/**
 * A change keeps the slide's exhibit unless the model itself draws another, and says when its kind changes; a change
 * that lands in part says what it left out (sprint 10–12 Nov, tester 10 Nov, job 597dc96c):
 *   - slides 2 and 7: the revision's bar_ranked replies used `groups` and `bars` instead of `items` (seq 11, 14). Code's
 *     mend drew the empty ranking as tiles with none, then as points of the takeaways (mend.ts), and the table and the
 *     chart were gone with nothing recorded. A changed slide never takes such a mend now: the failure goes to the fix
 *     round, and the change is declined if it still fails; the slide keeps its exhibit.
 *   - every slide's change was all or nothing: a slide that passes every check but leaves out one asked figure with no
 *     source now lands, and the card names the figure left out. One that shows none of what was asked is declined.
 */
import { describe, expect, it, vi } from "vitest";
import { fileJobSchema, fileOfferSchema } from "@simplesurface/shared";
import { createOffer, readJob, startJob, type FileServices } from "../file-jobs.js";
import { fakeServices, THREAD, USER, WS } from "../../document-agents/__tests__/helpers.js";
import { planOf, withPlan } from "../../slide-maker/plan-file.js";
import { blockTypesOf } from "../../slide-maker/edit.js";
import { fakeModel, makeDeck, sampleFacts } from "../../slide-maker/__tests__/fake-model.js";
import { readFacts } from "../../slide-maker/facts.js";

const FILE = "00000000-0000-4000-8000-00000000f11e";

async function deck() {
  const made = await makeDeck(
    sampleFacts(),
    { pages: 6, date: "13 October 2026" },
    { model: fakeModel().model, signal: new AbortController().signal }
  );
  return withPlan(made.pptx, { plan: made.plan, facts: sampleFacts() });
}

function services(bytes: Buffer, model: ReturnType<typeof fakeModel>["model"]) {
  const saved: Buffer[] = [];
  const made = fakeServices({
    model,
    readDocument: async () => bytes,
    readVersions: async () => [],
    fileOf: async () => ({ title: "India quick commerce.pptx", format: "pptx" }),
    heldBy: async () => null,
    editRunning: async () => false,
    checkOut: async () => ({ ok: true, took: true, release: async () => {} }),
    replaceDocument: async (_job, _id, m) => {
      saved.push(m.bytes);
      return { earlier: 1 };
    },
  });
  return { ...made, saved };
}

async function run(svc: FileServices, change: string, slide = 5) {
  const offer = fileOfferSchema.parse(
    await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: change },
      hints: { edit: { fileId: FILE, changes: [{ slide, change }] } as never },
    })
  );
  const job = fileJobSchema.parse(
    await startJob(svc, offer.offerId, { userId: USER, answers: {}, onlyPartsWithMaterial: false })
  );
  await vi.waitFor(
    async () => expect((await svc.store.getJob(job.id))!.status).not.toBe("running"),
    { timeout: 30_000, interval: 10 }
  );
  return fileJobSchema.parse(await readJob(svc, job.id));
}

/** Slide 5 of the fake deck (row 3) as a ranking of its three figures, items under `key` ("items" is the schema's). */
const ranking =
  (key: "items" | "groups") =>
  ({
    edit,
    index,
    planned,
    refs,
  }: {
    edit: boolean;
    index: number;
    planned: { from: string[] };
    refs: string[];
  }) => {
    if (!edit || index !== 3) return undefined;
    const bars = refs.slice(0, 3).map((ref, i) => ({ label: `Type ${"abc"[i]}`, value: { ref } }));
    return {
      skeleton: "panel",
      headline: "The analyst asked for this headline instead",
      takeaways: [
        { lead: "Largest", text: "The leading type is well ahead of the rest." },
        { lead: "Smallest", text: "The smallest type is still a real share." },
      ],
      blocks: [
        {
          type: "bar_ranked",
          title: "Share by type",
          ...(key === "items" ? { items: bars } : { groups: [{ label: "All", data: bars }] }),
        },
      ],
      from: planned.from,
    };
  };

describe("job 597dc96c, slides 2 and 7: a change keeps its exhibit, and says when its kind changes", () => {
  it("tiles drawn again as a ranking: the change lands, and the card says the slide's form changed", async () => {
    const s = services(await deck(), fakeModel({ override: ranking("items") }).model);
    const done = await run(s.svc, "Show the three as a ranked bar chart");
    expect(done.edited?.line).toBe(
      "Slide 5 changed; the other 5 are as they were. Slide 5 now shows a chart, not figure tiles."
    );
    expect(blockTypesOf(planOf(s.saved[0]!)!.plan.slides[3]!.slide)).toEqual(["bar_ranked"]);
  }, 60_000);

  it("a ranking written with `groups` (the revision's reply) is never mended into text: declined, the chart stays", async () => {
    // The deck as the first change left it: slide 5 a ranked bar chart.
    const first = services(await deck(), fakeModel({ override: ranking("items") }).model);
    await run(first.svc, "Show the three as a ranked bar chart");
    const charted = first.saved[0]!;
    const s = services(charted, fakeModel({ override: ranking("groups") }).model);
    const done = await run(s.svc, "Group the bars by type");
    expect(s.saved).toEqual([]);
    expect(done.edited?.unchanged).toBe(true);
    expect(done.edited?.line).toMatch(/so slide 5 wasn't changed\.$/);
    expect(done.edited?.line).toMatch(/ranked bars take 2 to 12 items/i);
    expect(blockTypesOf(planOf(charted)!.plan.slides[3]!.slide)).toEqual(["bar_ranked"]);
  }, 60_000);
});

describe("job 597dc96c: a change lands in part, and says what it left out", () => {
  const facts = readFacts(sampleFacts());
  const count = [...facts.figures.values()].find((f) => f.written === "8,500")!;

  it("one asked figure shown, one with no source: the slide changes and the card names the one left out", async () => {
    // Slide 3 shows no figure now; the change asks for 8,500 (a fact) and 77.7 million (in no source).
    const s = services(
      await deck(),
      fakeModel({
        override: ({ edit, index, planned }) =>
          edit && index === 1
            ? {
                skeleton: "full",
                headline: `Blinkit had {${count.key}} stores`,
                blocks: [
                  {
                    type: "points",
                    title: "What moved",
                    items: [
                      {
                        icon: "target",
                        heading: "Density",
                        text: "More stores per area shortened every trip.",
                      },
                      {
                        icon: "truck",
                        heading: "Delivery",
                        text: "Riders finished more runs each hour.",
                      },
                    ],
                  },
                ],
                from: [...planned.from, count.itemId],
              }
            : undefined,
      }).model
    );
    const done = await run(s.svc, "Lead with 8,500 and 77.7 million", 3);
    expect(s.saved).toHaveLength(1);
    expect(done.edited?.line).toBe(
      // Its tiles became the points the fill wrote, and the card says that too.
      "Slide 3 changed; the other 5 are as they were. Slide 3 now shows text only, not figure tiles. Slide 3 left out part of the change: the change asks for 77.7 million, which Moe couldn't show from a source."
    );
  }, 60_000);

  /** Slide 3's first fill: it shows 8,500 and leaves out 77.7 million; `fix` is what its fix rounds answer. */
  const partialThen = (fix: (planned: { from: string[] }) => unknown) =>
    fakeModel({
      override: ({ edit, index, planned, repair }) =>
        edit && index === 1
          ? repair
            ? fix(planned)
            : {
                skeleton: "full",
                headline: `Blinkit had {${count.key}} stores`,
                blocks: [
                  {
                    type: "points",
                    title: "What moved",
                    items: [
                      {
                        icon: "target",
                        heading: "Density",
                        text: "More stores per area shortened every trip.",
                      },
                      {
                        icon: "truck",
                        heading: "Delivery",
                        text: "Riders finished more runs each hour.",
                      },
                    ],
                  },
                ],
                from: [...planned.from, count.itemId],
              }
          : undefined,
    }).model;
  const PARTIAL =
    "Slide 3 changed; the other 5 are as they were. Slide 3 now shows text only, not figure tiles. Slide 3 left out part of the change: the change asks for 77.7 million, which Moe couldn't show from a source.";

  it("review must-fix: the fix round declines; the draft that landed in part stands", async () => {
    const s = services(
      await deck(),
      partialThen(() => ({ decline: "the sources don't give 77.7 million" }))
    );
    const done = await run(s.svc, "Lead with 8,500 and 77.7 million", 3);
    expect(s.saved).toHaveLength(1);
    expect(done.edited?.line).toBe(PARTIAL);
  }, 60_000);

  it("review must-fix: the last round fails a check; the draft that landed in part stands", async () => {
    const s = services(
      await deck(),
      partialThen((planned) => ({
        skeleton: "full",
        // A figure typed that no fact states: refused in every fix round.
        headline: "Blinkit had 77.7 million stores",
        blocks: [
          {
            type: "points",
            title: "What moved",
            items: [
              {
                icon: "target",
                heading: "Density",
                text: "More stores per area shortened every trip.",
              },
              { icon: "truck", heading: "Delivery", text: "Riders finished more runs each hour." },
            ],
          },
        ],
        from: planned.from,
      }))
    );
    const done = await run(s.svc, "Lead with 8,500 and 77.7 million", 3);
    expect(s.saved).toHaveLength(1);
    expect(done.edited?.line).toBe(PARTIAL);
  }, 60_000);

  it("none of what was asked shown: declined, as before (walk 5 Nov, Check B)", async () => {
    const s = services(await deck(), fakeModel().model);
    const done = await run(s.svc, "Lead with 77.7 million", 3);
    expect(s.saved).toEqual([]);
    expect(done.edited?.line).toBe(
      "The change asks for 77.7 million, which Moe couldn't show from a source, so slide 3 wasn't changed."
    );
  }, 60_000);
});
