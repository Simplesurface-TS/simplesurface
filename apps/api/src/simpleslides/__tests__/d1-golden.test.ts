/**
 * G2: the deck type "Board decision paper" (D1) is today's storyline moved into the Bench as is. Its planner, writer,
 * Editor and reviewer messages equal, byte for byte, what the code before G2 sent (captured on fix/g1-deck-cleanup at
 * 0d465c9c5 into fixtures/d1-golden.json, from the same calls as below).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { SimplePlan } from "@simplesurface/shared";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { planMessages, type PlanInputRow } from "../plan.js";
import { pageMessages, type Row } from "../make.js";
import { editMessages, type EditPage } from "../edit.js";
import { lookSystem } from "../look.js";
import * as bench from "./d1-golden-hooks.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN = path.join(here, "fixtures", "d1-golden.json");

const FACTS: Facts = readFacts({
  title: "UK rapid charging",
  sources: [
    {
      id: "A1",
      title: "Charge Point Census 2025",
      text: "Public charge points numbered 53,700 in 2023 and 73,300 in 2024. The network grew 37% in 2024.",
    },
    {
      id: "A2",
      title: "Rapid Charging Economics Review",
      text: "Average utilisation of rapid chargers was 11% in 2023 and 14% in 2024. A rapid site breaks even at about 12% utilisation.",
    },
  ],
  citations: [],
} as never);
const ref = (source: string) => [...FACTS.figures.values()].find((f) => f.sourceId === source)!.key;
const ROWS: PlanInputRow[] = [
  { title: "The network grew fast in 2024", sources: ["A1"], message: "change" },
  { title: "Utilisation passed break-even", sources: ["A2"] },
  { title: "Approve phase one now and gate phase two", sources: [] },
];
const PLAN: SimplePlan = {
  v: 1,
  cover: "Utilisation passed break-even in 2024.",
  rows: [
    {
      job: "Show growth",
      claim: `The network grew {${ref("A1")}} in 2024`,
      refs: [ref("A1")],
      example: "example-kpi-band",
      exhibit: "Tiles",
    },
    {
      job: "Show returns",
      claim: "Utilisation passed break-even",
      refs: [ref("A2")],
      example: "example-hero-exhibit",
      exhibit: "Hero and chart",
    },
    {
      job: "Ask for the decision",
      claim: "Approve phase one now",
      refs: [],
      example: "example-decision-gates",
      exhibit: "Gates table",
    },
  ],
};
const PAGE_ROWS: Row[] = ROWS.map((r) => ({
  title: r.title,
  settled: r.title,
  sources: [...r.sources],
  ...(r.message ? { message: r.message } : {}),
}));
const ENV = {
  label: "Network",
  title: `The network grew {${ref("A1")}}`,
  html: "<p>Grew <b>fast</b> {" + ref("A1") + "}</p>",
  charts: [],
};

/** Every message a D1 deck's calls send, as plain JSON. */
function capture(): Record<string, unknown> {
  return bench.inD1(() => ({
    plan: planMessages(FACTS, "The board", "Approve phase one.", ROWS),
    page1: pageMessages(FACTS, "The board", PAGE_ROWS, 0, PLAN, [null, null, null]),
    page3: pageMessages(FACTS, "The board", PAGE_ROWS, 2, PLAN, [
      { title: "a", html: "<p>b</p>" },
      { title: "c" },
      null,
    ]),
    edit: editMessages([{ i: 0, page: 2, env: ENV, built: null } as unknown as EditPage]),
    lookReview: lookSystem(),
  }));
}

describe("D1 Board decision paper reproduces today's prompts (G2)", () => {
  it("planner, writer, Editor and reviewer messages equal the pre-G2 capture byte for byte", () => {
    const now = JSON.parse(JSON.stringify(capture())) as Record<string, unknown>;
    // A deliberate prompt change rewrites the capture (WRITE_D1_GOLDEN=1), as it is held: the reviewer's prompt alone,
    // the planner's catalogue without the picture examples.
    if (process.env.WRITE_D1_GOLDEN === "1") {
      const held = JSON.parse(JSON.stringify(now)) as Record<string, unknown>;
      held.lookReview = (held.lookReview as string).split("\n\nReturn JSON only:")[0];
      const p = held.plan as { role: string; content: string }[];
      p[1]!.content = p[1]!.content
        .split("\n")
        .filter((l) => !/^- example-(?:text-picture|cover-picture):/.test(l))
        .join("\n");
      fs.writeFileSync(GOLDEN, `${JSON.stringify(held, null, 2)}\n`);
    }
    const golden = JSON.parse(fs.readFileSync(GOLDEN, "utf8")) as Record<string, unknown>;
    // The reviewer's system message is its Bench prompt, then the reply's shape (code's, unchanged): the capture holds
    // the prompt alone.
    expect(
      (now.lookReview as string).startsWith(`${golden.lookReview as string}\n\nReturn JSON only:`)
    ).toBe(true);
    now.lookReview = golden.lookReview;
    // The picture examples (23 Nov) are two more catalogue lines the planner reads; the rest stays byte for byte.
    const plan = now.plan as { role: string; content: string }[];
    plan[1]!.content = plan[1]!.content
      .split("\n")
      .filter((l) => !/^- example-(?:text-picture|cover-picture):/.test(l))
      .join("\n");
    for (const k of Object.keys(golden)) expect(now[k], k).toEqual(golden[k]);
    expect(Object.keys(now).sort()).toEqual(Object.keys(golden).sort());
  });
});
