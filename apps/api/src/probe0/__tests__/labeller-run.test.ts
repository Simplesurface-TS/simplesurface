// The meaning check end to end: the real pipeline over the dry wire, and a dry replay of a saved
// run, with scripted labeller replies (dry/wire.ts scriptDryLabels).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installDryWire, scriptDryLabels, uninstallDryWire } from "../dry/wire.js";
import { installReplayWire, uninstallReplayWire } from "../replay/wire.js";
import { runPipeline } from "../run.js";
import { readJsonl } from "../score.js";
import type { CallLogEntry, FieldResult, LedgerEntry } from "../types.js";
import type { EventEntry } from "../outputs.js";

const D = (year: number) => `market.demand:demand:${year}`;
type Out = {
  fields: Map<string, FieldResult>;
  calls: CallLogEntry[];
  events: EventEntry[];
  ledger: LedgerEntry[];
};
function readRun(dir: string): Out {
  const results = JSON.parse(readFileSync(join(dir, "results.json"), "utf8")) as {
    fields: FieldResult[];
  };
  return {
    fields: new Map(results.fields.map((f) => [f.fieldId, f])),
    calls: readJsonl<CallLogEntry>(join(dir, "calls.jsonl")),
    events: readJsonl<EventEntry>(join(dir, "events.jsonl")),
    ledger: readJsonl<LedgerEntry>(join(dir, "ledger.jsonl")),
  };
}
const checked = (o: Out, fieldId: string) =>
  o.events.filter((e) => e.kind === "meaning_checked" && e.detail?.fieldId === fieldId);

describe("labeller in a dry run: no rejects and the flow goes on, unclear ambers, yes stays", () => {
  const dirs: string[] = [];
  let on: Out;
  let off: Out;
  beforeAll(async () => {
    installDryWire();
    scriptDryLabels({ [D(2021)]: "no", [D(2022)]: "unclear" });
    dirs.push(mkdtempSync(join(tmpdir(), "probe0-label-on-")));
    await runPipeline({ mode: "dry", capUsd: 1.5, runDir: dirs[0]!, chase: true });
    dirs.push(mkdtempSync(join(tmpdir(), "probe0-label-off-")));
    await runPipeline({ mode: "dry", capUsd: 1.5, runDir: dirs[1]!, labeller: false, chase: true });
    uninstallDryWire();
    on = readRun(dirs[0]!);
    off = readRun(dirs[1]!);
  });
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

  it("no: the lap-1 value is rejected, re-pick and 2a try again, the field ends a gap with the reason", () => {
    expect(off.fields.get(D(2021))).toMatchObject({ final: "confirmed", filledAt: "lap1" });
    expect(on.fields.get(D(2021))).toMatchObject({
      final: "gap",
      nearest: { reason: "meaning check: dry: scripted no" },
    });
    const settled = on.events
      .filter((e) => e.kind === "value_settled" && e.detail?.fieldId === D(2021))
      .map((e) => `${e.detail?.stage}:${e.detail?.outcome}`);
    expect(settled.slice(0, 3)).toEqual(["lap1:rejected", "repick:rejected", "lap2a:rejected"]);
    expect(checked(on, D(2021))).toHaveLength(1); // one call for the pair; re-pick and 2a reuse it
  });

  it("unclear: the value is amber and carries the label", () => {
    expect(off.fields.get(D(2022))!.final).toBe("confirmed");
    expect(on.fields.get(D(2022))).toMatchObject({
      final: "amber",
      value: off.fields.get(D(2022))!.value,
      label: { verdict: "unclear", reason: "dry: scripted unclear" },
    });
  });

  it("yes: the value is as code left it, with its label", () => {
    const { label, ...rest } = on.fields.get(D(2023))!;
    expect(label).toEqual({ verdict: "yes", reason: "dry: scripted yes" });
    expect(rest).toEqual(off.fields.get(D(2023)));
  });

  it("every label call is reserved on the ledger, logged to calls.jsonl, and its verdict to events", () => {
    const labelCalls = on.calls.filter((c) => c.stage === "label");
    expect(labelCalls.length).toBe(on.events.filter((e) => e.kind === "meaning_checked").length); // one verdict per call
    expect(labelCalls.every((c) => c.model === "glm-5.3-flash" && c.fieldIds?.length === 1)).toBe(
      true
    );
    const ledgerLabels = on.ledger.filter((e) => e.stage === "label");
    expect(ledgerLabels.map((e) => e.callId).sort()).toEqual(
      labelCalls.map((c) => c.callId).sort()
    );
    expect(ledgerLabels.every((e) => e.status === "settled" && e.reservedUsd > 0)).toBe(true);
  });

  it("--labeller off: no label call, no label on any value", () => {
    expect(off.calls.some((c) => c.stage === "label")).toBe(false);
    expect([...off.fields.values()].some((f) => f.label)).toBe(false);
  });
});

describe("labeller in a dry replay of a saved run", () => {
  let saved: string;
  let replay: string;
  let out: Out;
  beforeAll(async () => {
    installDryWire();
    saved = mkdtempSync(join(tmpdir(), "probe0-label-saved-"));
    await runPipeline({ mode: "dry", capUsd: 1.5, runDir: saved, labeller: false, chase: true });
    uninstallDryWire();
    installReplayWire(saved, { mode: "dry" });
    scriptDryLabels({ [D(2024)]: "no" });
    replay = mkdtempSync(join(tmpdir(), "probe0-label-replay-"));
    await runPipeline({ mode: "dry", capUsd: 1.5, runDir: replay, replayOf: saved });
    scriptDryLabels({});
    uninstallReplayWire();
    out = readRun(replay);
  });
  afterAll(() => {
    rmSync(saved, { recursive: true, force: true });
    rmSync(replay, { recursive: true, force: true });
  });

  it("labels the replay's values and rejects the scripted one", () => {
    expect(out.fields.get(D(2024))).toMatchObject({
      final: "gap",
      nearest: { reason: "meaning check: dry: scripted no" },
    });
    expect(out.fields.get(D(2023))!.label?.verdict).toBe("yes");
    expect(out.calls.filter((c) => c.stage === "label").length).toBeGreaterThan(0);
  });
});
