// §2.5 item 3 "Values carry their evidence": a confirmed or amber value_settled event's detail
// carries the value as stored and the accepted passage/source (run.ts's logValueSettled). Same
// dry-wire pattern as run.test.ts/labeller-run.test.ts; the "unclear" meaning-check verdict is
// scripted onto one field so this corpus -- confirmed-or-gap only otherwise, per run.test.ts's
// own comment -- produces an amber to check too.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installDryWire, scriptDryLabels, uninstallDryWire } from "../dry/wire.js";
import { runPipeline } from "../run.js";
import type { EventEntry } from "../outputs.js";

function readJsonl<T>(path: string): T[] {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

type SettledDetail = {
  fieldId: string;
  stage: string;
  outcome: string;
  value?: number;
  unit?: string;
  currency?: string;
  sourceValueText?: string;
  passage?: {
    kind: string;
    text: string;
    locator: string;
    heading?: string;
    caption?: string;
    headers?: string[];
    rowLabel?: string;
  };
  source?: { url: string; title: string; host: string; pageDate: string | null };
};

describe("probe0 value_settled: confirmed and amber carry their evidence (§2.5 item 3)", () => {
  let events: EventEntry[];
  let runDir: string;

  beforeAll(async () => {
    installDryWire();
    scriptDryLabels({ "market.demand:demand:2022": "unclear" });
    runDir = mkdtempSync(join(tmpdir(), "probe0-evidence-test-"));
    await runPipeline({ mode: "dry", capUsd: 1.5, runDir, chase: true });
    uninstallDryWire();
    events = readJsonl<EventEntry>(join(runDir, "events.jsonl"));
  });
  afterAll(() => rmSync(runDir, { recursive: true, force: true }));

  function settledFor(fieldId: string): SettledDetail {
    const e = events.find((ev) => {
      const d = ev.detail as SettledDetail | undefined;
      return (
        ev.kind === "value_settled" &&
        d?.fieldId === fieldId &&
        (d.outcome === "confirmed" || d.outcome === "amber")
      );
    });
    if (!e) throw new Error(`no confirmed/amber value_settled for ${fieldId}`);
    return e.detail as SettledDetail;
  }

  it("a confirmed value carries its value/unit and the passage/source it came from", () => {
    const d = settledFor("market.demand:demand:2021");
    expect(d.outcome).toBe("confirmed");
    expect(d.value).toBe(195.9);
    expect(d.unit).toBe("Mt");
    expect(d.passage).toMatchObject({
      kind: "table_row",
      locator: "table 1, row 2021",
      rowLabel: "2021",
    });
    expect(d.passage!.text).toBeTruthy();
    expect(d.passage!.headers).toEqual(["Year", "Demand (Mt)"]);
    expect(d.passage!.text).toContain(d.sourceValueText!);
    expect(d.source).toMatchObject({
      url: "https://dry.probe0.invalid/s1-1-demand-statistics",
      host: "dry.probe0.invalid",
    });
    expect(d.source!.title).toBeTruthy();
  });

  it("an amber value (meaning check unclear) carries the same evidence shape", () => {
    const d = settledFor("market.demand:demand:2022");
    expect(d.outcome).toBe("amber");
    expect(typeof d.value).toBe("number");
    expect(d.passage?.kind).toBeTruthy();
    expect(d.passage?.locator).toBeTruthy();
    expect(d.source?.url).toBeTruthy();
  });

  it("a gap carries no evidence -- only fieldId/stage/outcome", () => {
    const gapEvent = events.find((e) => (e.detail as SettledDetail | undefined)?.outcome === "gap");
    expect(gapEvent).toBeDefined();
    const d = gapEvent!.detail as SettledDetail;
    expect(d.value).toBeUndefined();
    expect(d.passage).toBeUndefined();
    expect(d.source).toBeUndefined();
  });
});

describe("describeDoubts: a flag names its doubt in plain words", () => {
  it("keeps only what is not settled, in the review page's own words", async () => {
    const { describeDoubts } = await import("../plain.js");
    const { loadPlan } = await import("../plan.js");
    const field = loadPlan().fields.find((f) => f.id === "market.demand:demand:2021")!;
    const doubts = describeDoubts(
      {
        period: "ok",
        region: "absent",
        entity: "n/a",
        measure: "ambiguous",
        sign: "n/a",
        unit: "ok",
        currency: "n/a",
      },
      field
    );
    expect(doubts).toEqual([
      "region not stated in the sentence",
      "right kind of number (level, share, growth or price) unclear in the sentence",
    ]);
  });
});
