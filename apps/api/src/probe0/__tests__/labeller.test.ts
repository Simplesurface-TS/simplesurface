// The meaning check (labeller.ts): prompt, strict reply, verdict rules, ledger and the dry wire's
// scripted replies. The end-to-end runs (dry and replay) are in labeller-run.test.ts.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installDryWire, scriptDryLabels, uninstallDryWire } from "../dry/wire.js";
import { parseArgs } from "../cli.js";
import {
  buildLabelPrompt,
  Labeller,
  LABELLER_MODEL,
  parseLabel,
  withLabel,
  type LabelItem,
} from "../labeller.js";
import { Ledger } from "../ledger.js";
import { loadPlanById } from "../plan.js";
import { MODELS } from "../../moe-next/models.js";
import type { Candidate, Passage, Source } from "../types.js";

const fields = new Map(loadPlanById("section-b").fields.map((f) => [f.id, f]));
const BAL = fields.get("market.trade:balance:2024")!;
const HH = fields.get("market.financing:households:2024")!;

const source = {
  id: "S56",
  url: "https://www.ifrap.org/x",
  title: "Commerce extérieur 2024",
  host: "www.ifrap.org",
  pageDate: "2025-02-07",
} as Source;
const sentence: Passage = {
  id: "S56-p3",
  sourceId: "S56",
  kind: "sentence",
  text: "Le déficit commercial atteint -98,8 Mds € en 2024.",
  start: 0,
  end: 50,
  locator: "paragraph 3",
  heading: "Solde commercial de la France (biens)",
};
const at = sentence.text.indexOf("-98,8");
const candidate = {
  id: "S56-p3#n1",
  passageId: "S56-p3",
  raw: "-98,8",
  value: -98.8,
  start: at,
  end: at + 5,
} as Candidate;
const item: LabelItem = { passage: sentence, source, candidate, value: -98.8, unit: "EUR bn" };

describe("the labeller's prompt and reply", () => {
  it("is a different lab from the DeepSeek picker", () => {
    expect(MODELS[LABELLER_MODEL].lab).not.toBe(MODELS["deepseek-v4-flash"].lab);
  });

  it("gives the field's label, definition and look-alikes, the value, the marked passage, heading, title and date", () => {
    const user = buildLabelPrompt(BAL, item);
    expect(user).toContain(`Field: ${BAL.label}`);
    expect(user).toContain(`Definition: ${BAL.definition}`);
    expect(user).toContain("Not this: France's total goods trade balance (all products);");
    expect(user).toContain("Value: -98,8 as the page states it, recorded as -98.8 EUR bn");
    expect(user).toContain("Page: Commerce extérieur 2024 -- www.ifrap.org -- 2025-02-07");
    expect(user).toContain("Section heading: Solde commercial de la France (biens)");
    expect(user).toContain("atteint <v>-98,8</v> Mds €");
  });

  it("gives a table row with its caption and headers", () => {
    const row: Passage = {
      id: "S8-t3r5",
      sourceId: "S8",
      kind: "table_row",
      text: "Ménages | 4 333 | 12,5",
      start: 0,
      end: 22,
      locator: "table 3, row Ménages",
      caption: "Tableau 3 : financement des médicaments en ambulatoire",
      headers: ["", "M€", "Part (en %)"],
      rowLabel: "Ménages",
    };
    const c = {
      id: "S8-t3r5#n2",
      passageId: row.id,
      raw: "12,5",
      value: 12.5,
      start: 18,
      end: 22,
    } as Candidate;
    const user = buildLabelPrompt(HH, {
      passage: row,
      source,
      candidate: c,
      value: 12.5,
      unit: "%",
    });
    expect(user).toContain("Table caption: Tableau 3 : financement des médicaments en ambulatoire");
    expect(user).toContain("Column headers:  | M€ | Part (en %)");
    expect(user).toContain("<v>12,5</v>");
  });

  it("takes only the asked shape: a verdict of the three and a reason", () => {
    expect(parseLabel({ verdict: "No", reason: "Total goods balance." })).toEqual({
      verdict: "no",
      reason: "Total goods balance.",
    });
    expect(parseLabel({ verdict: "maybe", reason: "x" }).verdict).toBe("unchecked");
    expect(parseLabel({ verdict: "yes" }).verdict).toBe("unchecked");
    expect(parseLabel(null).verdict).toBe("unchecked");
  });
});

describe("withLabel: no rejects, unclear ambers, yes never upgrades", () => {
  const confirmed = { outcome: "confirmed" as const, reasons: [] as string[] };
  const amber = { outcome: "amber" as const, reasons: ["unit absent"] };
  it("no", () => {
    expect(withLabel(confirmed, { verdict: "no", reason: "all goods" })).toMatchObject({
      outcome: "rejected",
      reasons: ["meaning check: all goods"],
    });
  });
  it("unclear", () => {
    expect(withLabel(confirmed, { verdict: "unclear", reason: "scope unstated" })).toMatchObject({
      outcome: "amber",
      reasons: ["meaning check unclear: scope unstated"],
    });
  });
  it("yes and unchecked leave the outcome", () => {
    expect(withLabel(amber, { verdict: "yes", reason: "ok" }).outcome).toBe("amber");
    expect(withLabel(confirmed, { verdict: "unchecked", reason: "failed" }).outcome).toBe(
      "confirmed"
    );
    expect(
      withLabel(
        { outcome: "rejected" as const, reasons: ["period"] },
        { verdict: "yes", reason: "ok" }
      ).outcome
    ).toBe("rejected");
  });
});

describe("Labeller over the dry wire", () => {
  beforeEach(() => installDryWire());
  afterEach(() => uninstallDryWire());

  function newLabeller(capUsd = 1.5) {
    const ledger = new Ledger({ capUsd });
    const calls: { callId: string; n: number; fieldId: string }[] = [];
    const verdicts: { verdict: string; stage: string }[] = [];
    const labeller = new Labeller(
      ledger,
      (c) => calls.push({ callId: c.callId, n: c.calls.length, fieldId: c.fieldId }),
      (d) => verdicts.push({ verdict: d.verdict, stage: d.stage })
    );
    return { ledger, labeller, calls, verdicts };
  }

  it("reserves, calls the labeller model once per field and candidate, and logs the call and the verdict", async () => {
    scriptDryLabels({ [BAL.id]: "no" });
    const { ledger, labeller, calls, verdicts } = newLabeller();
    expect(await labeller.label(BAL, item, "lap1")).toEqual({
      verdict: "no",
      reason: "dry: scripted no",
    });
    expect(await labeller.label(BAL, item, "repick")).toEqual({
      verdict: "no",
      reason: "dry: scripted no",
    }); // the same pair: no second call
    expect(calls).toEqual([{ callId: `${BAL.id}:label:1`, n: 1, fieldId: BAL.id }]);
    expect(verdicts).toEqual([{ verdict: "no", stage: "lap1" }]);
    expect(ledger.entries.filter((e) => e.stage === "label").map((e) => e.status)).toEqual([
      "settled",
    ]);
    expect(labeller.labelled(BAL.id, candidate.id)?.verdict).toBe("no");
  });

  it("answers yes by default, and unchecked for a reply not in the asked shape", async () => {
    scriptDryLabels({ [HH.id]: "malformed" });
    const { labeller } = newLabeller();
    expect((await labeller.label(BAL, item, "lap1")).verdict).toBe("yes");
    expect((await labeller.label(HH, item, "lap1")).verdict).toBe("unchecked");
  });

  it("a ledger refusal sends nothing and leaves the value unchecked", async () => {
    const { labeller, calls, ledger } = newLabeller(0.000001);
    const label = await labeller.label(BAL, item, "lap1");
    expect(label.verdict).toBe("unchecked");
    expect(label.reason).toMatch(/^not sent: cap/);
    expect(calls).toHaveLength(0);
    expect(ledger.entries.map((e) => e.status)).toEqual(["refused"]);
  });
});

describe("--labeller on|off", () => {
  it("is on unless turned off, and takes only on or off", () => {
    expect(parseArgs(["run"]).labeller).toBe(true);
    expect(parseArgs(["run", "--labeller", "off"]).labeller).toBe(false);
    expect(parseArgs(["plan-cost", "--labeller", "on"]).labeller).toBe(true);
    expect(() => parseArgs(["run", "--labeller", "no"])).toThrow(/--labeller needs on or off/);
  });
});
