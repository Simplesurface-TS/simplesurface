/**
 * Every prompt, message and pick Moe composes from content-store keys, from fixed fixtures, by name. The golden test
 * compares these with golden/*.txt; the reach test drafts one key at a time and finds its sentinel in them.
 *
 * The caller mocks moe-next/llm.js chatJSON to push each call's messages onto `judged` (the judge's messages are
 * built inside judge()), so nothing here calls a model.
 */
import "../all-sites.js";
import { MOE, moeReach, systemPrompt, turnContext } from "../../moe-next/agent.js";
import { reachOf, renderReach } from "../../moe-next/situation.js";
import { voiceBrief, voiceStart, type VoiceMoment } from "../../moe-next/voice.js";
import { splitChips } from "../../moe-next/chips.js";
import { suggestionsBrief } from "../../moe-next/suggestions.js";
import { plannerSystem, writerSystem, type WriterKind } from "../../moe-next/update/prompts.js";
import {
  fillMessages,
  outlineMessages,
  repairMessages,
  type PlannedSlide,
} from "../../slide-maker/prompts.js";
import { designKit } from "../../slide-maker/skills.js";
import type { FactItem, Facts } from "../../slide-maker/facts.js";
import { formatSpec } from "../../file-maker/formats.js";
import { toolSpecs } from "../../moe-next/tools.js";
import { makeFileSpec } from "../../document-agents/make-file.js";
import { judge, quotingNote } from "../../moe-next/check.js";
import { newEvidence } from "../../moe-next/evidence.js";
import type { Claim } from "../../moe-next/cite.js";
import { openOffersBlock, type BriefingInput } from "../../moe-next/briefing.js";
import {
  checkModelFor,
  MODELS,
  modelFor,
  budgetFor,
  reportBudgetUsd,
  TIER_NAMES,
  turnAllowanceUsd,
  turnBoundaryUsd,
  type ModelKey,
  type TierStep,
} from "../../moe-next/models.js";
import { sizingFor } from "../../moe-next/plan.js";
import { BUDGET_DEPTHS } from "@simplesurface/shared";
import { characterBrief } from "../../moe-next/chat-kit.js";
import { agentKit } from "../../document-agents/skills.js";
import { historyFromMessages } from "../../routes/moe/harness-turn.js";
import { everydayModelFor } from "../../lib/tier-fallback.js";
import { content, currentScope, EMPTY_SNAPSHOT, withContentScope } from "../store.js";
import { readHelp } from "../../moe-next/help.js";
import { tierInfo } from "../../routes/moe/tiers.js";
import { defaultSlideModel } from "../../slide-maker/make.js";
import {
  defaultMakerModel,
  systemPrompt as makerSystemPrompt,
  typicalCostUsd,
} from "../../file-maker/loop.js";
import { defaultUpdateModel, writingStandard } from "../../moe-next/update/engine.js";
import { REVIEWER } from "../../moe-next/review.js";
import { exampleTexts } from "../../simpleslides/examples.js";

export const TODAY = "Tuesday, 20 October 2026";
const MOMENTS: VoiceMoment[] = ["start", "round", "sofar", "answer", "outcome"];
const KINDS: WriterKind[] = ["replace_section", "append_to_section", "add_section", "new_document"];
export const STEPS: TierStep[] = [
  "research",
  "planner",
  "update",
  "voice",
  "check",
  "slides",
  "maker",
  "slides_review",
  "slides_plan",
  "slides_write",
  "slides_fix",
  "slides_look",
  "slides_edit",
];
/** Read by code at their site (a closure or a job runner); the reach test also checks the site reads the getter. */
export const SETTINGS = [
  "setting:jobs.stale_ms",
  "setting:voice.sofar_every_ms",
  "setting:voice.sofar_min_rounds",
  "setting:voice.max_replies",
  "setting:quotes.history_chars",
] as const;

const ITEMS: FactItem[] = [
  {
    id: "S1.p1",
    sourceId: "S1",
    heading: "Market",
    text: "S1.p1: The market reached USD 4.2 billion [S1:n1] in 2025, up from USD 3.1 billion [S1:n2] in 2022.",
    refs: ["S1:n1", "S1:n2"],
    plain: "the market reached usd 4.2 billion in 2025",
  },
  {
    id: "S2.p3",
    sourceId: "S2",
    heading: null,
    text: "S2.p3: Three firms hold 61% [S2:n4] of sales.",
    refs: ["S2:n4"],
    plain: "three firms hold 61% of sales",
  },
];
const FACTS = {
  title: "India cold chain",
  question: "How big is India's cold chain market, and who leads it?",
  answer: "The market is USD 4.2 billion [1] and three firms lead it [2].",
  sources: [
    { id: "S1", title: "Cold chain report", url: "https://example.com/a", text: "" },
    { id: "S2", title: "Industry note", text: "" },
  ],
  items: ITEMS,
} as unknown as Facts;
const SLIDE: PlannedSlide = {
  skeleton: "panel",
  blocks: ["column"],
  headline: "The market grew to {S1:n1} by 2025",
  focus: "2025",
  exhibit: "Market size 2022 to 2025",
  from: ["S1.p1"],
};
/** Runs `fn` in the composing scope with collaboration switched off (the scope's own drafts kept). */
function collabOff<T>(fn: () => T): T {
  const scope = currentScope();
  const drafts = new Map<string, unknown>(scope?.drafts ?? []);
  drafts.set("setting:collab.enabled", 0);
  return withContentScope(
    { snap: scope?.snap ?? EMPTY_SNAPSHOT, drafts, draftOf: scope?.draftOf ?? "golden" },
    fn
  );
}
const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

/** The golden outputs, by fixture name (golden/<name>). */
export async function composeGolden(judged: unknown[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  // What the model reads of the agent: the system prompt, then the turn's context, which heads its question (run.ts).
  const reads = (agent: typeof MOE) =>
    [systemPrompt(agent, TODAY), turnContext(agent)].filter(Boolean).join("\n\n");
  out["agent/system-prompt.txt"] = reads(MOE);
  out["agent/system-prompt-briefing.txt"] = reads({
    ...MOE,
    briefing: "WORKSPACE\n- a fixture briefing",
  });
  // H3: what Moe can do this turn (MOE_REACH filled with every tool offered) rides in the turn's context.
  out["agent/system-prompt-reach.txt"] = reads({
    ...MOE,
    reachText: renderReach(moeReach(), reachOf({ tools: MOE.tools, has: () => true })),
    briefing: "WORKSPACE\n- a fixture briefing",
  });
  // 23 Nov (docs system): with the turn's question, read_help's line lists the pages it is about in full and names the
  // rest; a question about no page names them all.
  out["agent/reach-help-asked.txt"] = [
    "How do I share a deck with a colleague?",
    "What was Tesla's revenue in 2024?",
  ]
    .map((ask) => renderReach(moeReach(), reachOf({ tools: ["read_help"], has: () => true, ask })))
    .join("\n\n=====\n\n");
  for (const m of MOMENTS) out[`voice/brief-${m}.txt`] = voiceBrief(m);
  for (const s of ["full", "voice", "makers"] as const)
    out[`chat/character-${s}.txt`] = characterBrief(s);
  out["update/planner-update.txt"] = plannerSystem("update");
  out["update/planner-filing.txt"] = plannerSystem("filing");
  const standard = await writingStandard();
  for (const k of KINDS) out[`update/writer-${k}.txt`] = writerSystem(k, standard);

  const kit = await designKit();
  const rows = [
    { title: "Executive summary", sources: ["S1"] },
    { title: "The market doubled since 2022", sources: ["S1"], message: "change" as const },
    { title: "Two leaders hold half the market", sources: ["S1", "R2"] },
  ];
  out["slides/outline-first.txt"] = json(
    outlineMessages(FACTS, ITEMS, kit, { reader: "the board", rows, first: 1, last: 3 })
  );
  out["slides/outline-later.txt"] = json(
    outlineMessages(FACTS, ITEMS, kit, { reader: null, rows, first: 2, last: 3 })
  );
  const fills = {
    panel: SLIDE,
    two: { ...SLIDE, skeleton: "two", blocks: ["kpi_tiles", "points"] } as PlannedSlide,
    summary: { ...SLIDE, skeleton: "summary", blocks: ["kpi_tiles"] } as PlannedSlide,
    full: { ...SLIDE, skeleton: "full", blocks: ["table"] } as PlannedSlide,
  };
  for (const [name, slide] of Object.entries(fills))
    out[`slides/fill-${name}.txt`] = json(
      fillMessages(FACTS, kit, {
        reader: "the board",
        slide,
        index: 1,
        total: 6,
        others: ["1. Executive summary"],
        items: ITEMS,
        ...(name === "summary" ? { shown: ["S1:n1 = USD 4.2 billion"] } : {}),
        ...(name === "two" ? { edit: "Make the headline shorter" } : {}),
      })
    );
  // Every block's body reaches a fill: one fill per block.
  const blocks = Object.keys(kit.blocks) as PlannedSlide["blocks"];
  out["slides/fill-every-block.txt"] = blocks
    .map((b) =>
      json(
        fillMessages(FACTS, kit, {
          reader: null,
          slide: { ...SLIDE, blocks: [b] },
          index: 0,
          total: 1,
          others: [],
          items: ITEMS,
        })[0]
      )
    )
    .join("");
  out["slides/repair.txt"] = json(
    repairMessages([{ role: "user", content: "x" }], "{}", ["headline too long", "bad ref"])
  );

  out["file-maker/system-prompt.txt"] = makerSystemPrompt(formatSpec("xlsx")!);
  out["tools/specs.txt"] = json(
    toolSpecs([
      "search",
      "read",
      "calculate",
      "read_help",
      "place_on_canvas",
      "change_on_canvas",
      "put_in_report",
      "edit_simpledoc",
    ])
  );
  // 13 Nov: what read_help hands back besides the page (the page itself is the shared file, never copied here).
  out["tools/read-help.txt"] = [
    readHelp({ page: "the-canvas" }).split("\n")[0],
    readHelp({ page: "no-such-page" }),
    collabOff(() => readHelp({ page: "people-and-roles" })),
  ].join("\n");
  out["tools/make-file-excel.txt"] = json(makeFileSpec(["xlsx", "pptx", "docx"]));
  out["tools/make-file-no-excel.txt"] = json(makeFileSpec(["pptx", "docx"]));

  const claim = (): Claim => ({
    i: 1,
    raw: "The market reached USD 4.2 billion [S1.1].",
    text: "The market reached USD 4.2 billion [S1.1].",
    cites: ["S1.1"],
    missingNumbers: [],
    uncitedNumbers: [],
  });
  judged.length = 0;
  await judge([claim()], newEvidence(), "glm-5.3-flash" as ModelKey, () => {});
  await judge([claim()], newEvidence(), "glm-5.3-flash" as ModelKey, () => {}, quotingNote());
  out["check/judge.txt"] = json(judged);

  out["briefing/open-offers.txt"] = openOffersBlock({
    openOffers: [
      { id: "o1", kind: "slides", title: "Market deck" },
      { id: "o2", kind: "XLSX workbook", title: "Cold chain model" },
    ],
  } as BriefingInput)!;

  const picks = Object.fromEntries(
    TIER_NAMES.map((t) => [t, Object.fromEntries(STEPS.map((s) => [s, modelFor(t, s)]))])
  );
  const checkers = Object.fromEntries(
    TIER_NAMES.map((t) => [
      t,
      Object.fromEntries((Object.keys(MODELS) as ModelKey[]).map((m) => [m, checkModelFor(t, m)])),
    ])
  );
  out["models.txt"] = json({ picks, checkers });
  // Added 21 Oct, after the switch (review of B, minor 1): the picks' other consumers, the plain ack and the
  // reviewer's brief. Their code paths did not change in the switch beyond reading the getters.
  out["models-consumers.txt"] = json({
    tiers: TIER_NAMES.map((t) => tierInfo(t)),
    fallback: Object.fromEntries(
      (Object.keys(MODELS) as ModelKey[]).map((m) => [m, everydayModelFor("serious", m)])
    ),
    defaults: {
      slides: defaultSlideModel(),
      maker: defaultMakerModel(),
      update: defaultUpdateModel(),
      typicalExcelUsd: typicalCostUsd(),
    },
  });
  out["copy/plain-ack.txt"] = (
    await voiceStart({
      question: "How big is the market?",
      summary: "",
      call: async () => {
        throw new Error("scripted: no voice here");
      },
    })
  ).ack!.text;
  out["review/reviewer-brief.txt"] = REVIEWER.brief;
  out["settings.txt"] = json(Object.fromEntries(SETTINGS.map((k) => [k, content.get(k)])));
  // Added 21 Oct (content/budgets), taken on the code before the budgets moved to the store (TIERS and the constants
  // then): every budget number and money boundary a turn reads, and the planners' prompts (serious states the budgets).
  out["budgets.txt"] = json({
    budgets: Object.fromEntries(
      TIER_NAMES.map((t) => [t, Object.fromEntries(BUDGET_DEPTHS.map((d) => [d, budgetFor(t, d)]))])
    ),
    allowanceUsd: Object.fromEntries(TIER_NAMES.map((t) => [t, turnAllowanceUsd(t)])),
    boundaryUsd: Object.fromEntries(TIER_NAMES.map((t) => [t, turnBoundaryUsd(t)])),
    reportCeilingUsd: reportBudgetUsd(),
  });
  for (const t of TIER_NAMES) out[`plan/sizing-${t}.txt`] = sizingFor(t);

  for (const folder of ["design", "report", "word"]) {
    const k = await agentKit(folder);
    out[`kits/${folder}.txt`] = json({
      agent: { name: k.agent.name, metadata: k.agent.metadata, body: k.agent.body },
      skills: k.skills.map((s) => ({
        folder: s.folder,
        name: s.name,
        description: s.description,
        metadata: s.metadata,
        body: s.body,
      })),
    });
  }
  return out;
}

/** Outputs with no golden fixture (added with the store): composed through their real read sites. */
export async function composeMore(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  // The plain ack, as voiceStart gives it when the voice call fails (a scripted call: no model is called).
  const started = await voiceStart({
    question: "How big is the market?",
    summary: "",
    call: async () => {
      throw new Error("scripted: no voice here");
    },
  });
  out["copy/plain-ack"] = started.ack?.text ?? "";
  // The suggestion chips' briefs (Home, the workspace): the suggestions skill alone, as the scope has it.
  for (const where of ["home", "workspace"] as const)
    out[`voice/suggestions-${where}`] = suggestionsBrief(where);
  // The chips Moe wrote under its answer, as the parser keeps them (moe-next/chips.ts).
  const five = JSON.stringify({ next_questions: ["One?", "Two?", "Three?", "Four?", "Five?"] });
  out["setting/max-replies"] = String(
    splitChips(["Answer.", "", "```chips", five, "```"].join("\n")).chips?.items.length ?? 0
  );
  const quote = "q".repeat(3_000);
  out["setting/history-quote"] = String(
    historyFromMessages([
      {
        role: "user",
        segments: [
          { type: "text", text: "Which matters more?" },
          { type: "quote", text: quote } as never,
        ],
      },
    ])[0]!.text.match(/q+/)![0].length
  );
  // simpleslides step B: the example slides, as the scope resolves each file (simpleslides/examples.ts).
  out["slides/examples"] = exampleTexts()
    .map((e) => e.text)
    .join("\n\n");
  out["models/fallback"] = json(
    Object.fromEntries(
      (Object.keys(MODELS) as ModelKey[]).map((m) => [m, everydayModelFor("serious", m)])
    )
  );
  return out;
}
