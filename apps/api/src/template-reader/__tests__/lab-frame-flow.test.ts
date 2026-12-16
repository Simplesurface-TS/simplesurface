/**
 * The template's FRAME reaches the deck, end to end: a lab record carrying the frame tokens beside the look's (and each
 * slide's own label) survives Research's replacement card and Start; the planner's picks give each slide its section
 * label; the plan, the pages and the .pptx are drawn in the template's frame (its title type, its label, its rule, its
 * footer and page number, its cover), with no "simplesurface" on them; a dark template stays readable on every text;
 * and the look check reads the frame back from the file. A deck with no record keeps classic furniture and is not
 * "carried" against the template. Fake model, in-memory store; no database, no paid call.
 */
import { describe, expect, it, vi } from "vitest";
import { fileJobSchema, fileOfferSchema } from "@simplesurface/shared";
import { contrast, type El, type SlideLayout } from "@simplesurface/shared/design";
import { createOffer, startJob, type FileServices } from "../../lib/file-jobs.js";
import { planOf } from "../../slide-maker/plan-file.js";
import { pagesOf } from "../../slide-maker/make.js";
import { readFacts } from "../../slide-maker/facts.js";
import { fakeModel } from "../../slide-maker/__tests__/fake-model.js";
import type { OutlineIn } from "../../document-agents/deck-material.js";
import { fakeServices, THREAD, USER, WS } from "../../document-agents/__tests__/helpers.js";
import { checkLookCarried } from "../lab-look-check.js";
import { labTemplateFromCompile } from "../lab-template.js";
import { readTemplateFrame } from "../template-frame.js";
import { readTemplateLook } from "../template-look.js";
import { DARK, framedTemplate, LIGHT, type FramedColours } from "./fixtures/framed-template.js";

const OUTLINE: OutlineIn[] = [
  { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
  { title: "Launch with one discounter first", from: { answers: [3] } },
];

function services(files: Map<string, Buffer>): FileServices {
  return fakeServices({
    model: fakeModel({
      // The planner picks the template's market slide for row 1 and its outlook slide for row 2.
      planExtra: (at) => (at === 0 ? { tpl: "t3", why: "" } : { tpl: "t4", why: "" }),
    }).model,
    material: async () => {
      throw new Error("a deck never reads the chat file material");
    },
    putFile: async (path, bytes) => {
      files.set(path, bytes);
    },
  }).svc;
}

function recordOf(bytes: Uint8Array) {
  const frame = readTemplateFrame(bytes);
  const look = readTemplateLook(bytes, frame.tokens.paper);
  const record = labTemplateFromCompile({
    name: "Framed",
    slots: [
      {
        n: 1,
        title: "Cover",
        sourceFile: "slide1.xml",
        fit: "supported",
        classic: { note: "Cover/title treated as Classic cover chrome." },
      },
      ...[2, 3, 4].map((n) => ({
        n,
        title: ["Executive summary", "Market size", "Outlook"][n - 2]!,
        sourceFile: `slide${n}.xml`,
        fit: "supported" as const,
        eyebrow: frame.labels[String(n)],
        classic: { note: "x" },
      })),
    ],
    themeTokens: look.tokens,
    frameTokens: frame.tokens,
  });
  return { record, look: look.tokens, frame: frame.tokens };
}

async function made(
  svc: FileServices,
  files: Map<string, Buffer>,
  labTemplate?: ReturnType<typeof labTemplateFromCompile>
) {
  const offer = (hints: Record<string, unknown>) =>
    createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "slides" },
      hints: { title: "Pod market entry", skillClear: true, ...hints },
    });
  fileOfferSchema.parse(
    await offer({
      outline: OUTLINE.map((r) => ({ title: r.title, from: {} })),
      firstOutline: true,
      ...(labTemplate ? { labTemplate } : {}),
    })
  );
  // Research's make_file: researched rows, no labTemplate (the record rides over from the card it replaces).
  const next = fileOfferSchema.parse(await offer({ outline: OUTLINE }));
  const job = fileJobSchema.parse(
    await startJob(svc, next.offerId, { userId: USER, answers: {}, onlyPartsWithMaterial: false })
  );
  await vi.waitFor(
    async () => expect((await svc.store.getJob(job.id))!.status).not.toBe("running"),
    { timeout: 30_000, interval: 10 }
  );
  expect((await svc.store.getJob(job.id))!.status).toBe("done");
  const pptx = [...files.entries()].find(([p]) => p.endsWith(".pptx"))![1];
  return { pptx, file: planOf(pptx)! };
}

const texts = (els: El[]) =>
  els.filter((e): e is Extract<El, { kind: "text" }> => e.kind === "text");
const words = (l: SlideLayout) => texts(l.elements).map((t) => t.runs.map((r) => r.text).join(""));

/** What a text sits on: the last filled rect drawn before it that holds its centre, else the page. */
function groundOf(l: SlideLayout, i: number): string {
  const t = l.elements[i]!;
  if (t.kind !== "text") throw new Error("not text");
  const cx = t.box.x + t.box.w / 2;
  const cy = t.box.y + Math.min(t.box.h, t.lines.length * t.lineHeight) / 2;
  for (let k = i - 1; k >= 0; k--) {
    const e = l.elements[k]!;
    if (
      e.kind === "rect" &&
      e.fill &&
      cx >= e.box.x &&
      cx <= e.box.x + e.box.w &&
      cy >= e.box.y &&
      cy <= e.box.y + e.box.h
    )
      return e.fill;
  }
  return l.paper ?? "#FFFFFF";
}

async function framedDeck(c: FramedColours) {
  const files = new Map<string, Buffer>();
  const { record, look, frame } = recordOf(framedTemplate(c));
  const { pptx, file } = await made(services(files), files, record);
  return { pptx, file, look, frame, pages: pagesOf(file.plan, readFacts(file.facts)) };
}

describe("the template's frame reaches the deck (lab record, end to end)", () => {
  it("light: the frame is on the plan and every page; labels by pick; its footer, not ours; the check reads it back", async () => {
    const { pptx, file, look, frame, pages } = await framedDeck(LIGHT);
    // The plan keeps the frame (every later edit draws in it) and each slide's section label from its pick.
    expect(file.plan.labPalette?.frame).toMatchObject({
      rule: "top",
      title: { font: "Calibri Light" },
    });
    expect(file.plan.slides.map((s) => s.section)).toEqual(["01 · MARKET", "02 · OUTLOOK"]);

    const [cover, ...content] = pages;
    // The cover: the template's dark ground, its side bar, no Simplesurface mark.
    expect(cover!.layout.paper).toBe("#0F3D49");
    expect(words(cover!.layout).join(" ")).not.toMatch(/simplesurface/i);
    for (const p of content) {
      const w = words(p.layout);
      // The label is the slide's section, tracked in capitals; the footer is the deck's title and "02 / 03".
      expect(w.some((x) => /^0\d · (MARKET|OUTLOOK)$/.test(x))).toBe(true);
      expect(w).toContain("Pod market entry");
      expect(w).toContain(`${String(p.page).padStart(2, "0")} / 03`);
      expect(w.join(" ")).not.toMatch(/simplesurface/i);
      // The headline in the template's title type: Calibri Light, not bold, 24 points.
      const headline = texts(p.layout.elements).find((t) => t.font === "Calibri Light")!;
      expect(headline).toMatchObject({ size: 24 });
      expect(headline.runs.every((r) => !r.bold)).toBe(true);
      // The bar across the top edge, in the template's title colour.
      expect(
        p.layout.elements.some(
          (e) => e.kind === "rect" && e.box.y === 0 && e.box.w === 960 && e.fill === "#0F3D49"
        )
      ).toBe(true);
    }

    // The file: read with the template's own reader, every frame field matches; the look is carried.
    const check = checkLookCarried(new Uint8Array(pptx), look, frame)!;
    for (const [k, v] of Object.entries(check.frame!)) expect(v.verdict, k).not.toBe("not");
    expect(check.carried).toBe("yes");
  }, 60_000);

  it("dark: the pages are dark and every text reads on what it sits on (AA)", async () => {
    const { pptx, look, frame, pages } = await framedDeck(DARK);
    for (const p of pages) {
      expect(p.layout.paper).toMatch(/^#(0B1320|050A12)$/);
      p.layout.elements.forEach((e, i) => {
        if (e.kind !== "text" || !e.runs.some((r) => r.text.trim())) return;
        const ground = groundOf(p.layout, i);
        for (const r of e.runs)
          expect(
            contrast(r.color ?? e.color, ground),
            `page ${p.page}: "${r.text.slice(0, 40)}" ${r.color ?? e.color} on ${ground}`
          ).toBeGreaterThanOrEqual(4.5);
      });
    }
    const check = checkLookCarried(new Uint8Array(pptx), look, frame)!;
    expect(check.frame!.background).toMatchObject({
      want: "#0B1320",
      got: "#0B1320",
      verdict: "match",
    });
  }, 60_000);

  it("no record: classic furniture, and against the template's frame the look is not carried", async () => {
    const files = new Map<string, Buffer>();
    const { look, frame } = recordOf(framedTemplate(LIGHT));
    const { pptx, file } = await made(services(files), files);
    expect(file.plan).not.toHaveProperty("labPalette");
    expect(file.plan.slides.every((s) => s.section === "")).toBe(true);
    const check = checkLookCarried(new Uint8Array(pptx), look, frame)!;
    expect(check.frame!.rule).toMatchObject({ want: "top", got: "dash", verdict: "not" });
    expect(check.frame!.titleWeight).toMatchObject({ want: "light", got: "bold", verdict: "not" });
    expect(check.frame!.branding.verdict).toBe("not");
    expect(check.carried).not.toBe("yes");
  }, 60_000);
});
