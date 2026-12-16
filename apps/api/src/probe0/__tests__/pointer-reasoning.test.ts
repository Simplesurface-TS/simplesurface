// --pointer-reasoning off|on (default off): what the pointer and re-pick calls send to each host.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  dryModelHandler,
  installDryWire,
  registerDryHandler,
  uninstallDryWire,
} from "../dry/wire.js";
import { Ledger } from "../ledger.js";
import { loadPlanById } from "../plan.js";
import { parseArgs } from "../cli.js";
import { reasoningOff, runLap1Pointer, runRepick } from "../pointer.js";
import { runPipeline } from "../run.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Target } from "../types.js";

const field = loadPlanById("section-a").fields[0]!;
const target: Target = { id: "T1", fieldIds: [field.id], queries: ["a", "b"], highlightQuery: "c" };
type Sent = { host: "fireworks" | "together"; body: Record<string, unknown> };

describe("reasoningOff", () => {
  it("V4 Flash: none on Fireworks, reasoning.enabled false on Together (measured to honour it, 2026-09-26)", () => {
    expect(reasoningOff("deepseek-v4-flash", "off")).toEqual({
      fireworks: { reasoning_effort: "none" },
      together: {
        reasoning_effort: undefined,
        reasoning: { enabled: false },
        chat_template_kwargs: { thinking: false },
      },
      // The last-resort host (llm.ts chat()): reasoning off there too.
      openrouter: { reasoning: { enabled: false } },
    });
  });
  it("V4 Pro: none on Fireworks; on Together reasoning.enabled false and chat_template_kwargs.thinking false (the switch V4 Pro honours)", () => {
    expect(reasoningOff("deepseek-v4-pro", "off")).toEqual({
      fireworks: { reasoning_effort: "none" },
      together: {
        reasoning_effort: undefined,
        reasoning: { enabled: false },
        chat_template_kwargs: { thinking: false },
      },
      // The last-resort host (llm.ts chat()): reasoning off there too.
      openrouter: { reasoning: { enabled: false } },
    });
  });
  it("on: nothing added, the calls reason at effort low as before", () => {
    expect(reasoningOff("deepseek-v4-pro", "on")).toBeUndefined();
  });
  it("the flag is off unless turned on", () => {
    expect(parseArgs(["run"]).pointerReasoning).toBe("off");
    expect(parseArgs(["run", "--pointer-reasoning", "on"]).pointerReasoning).toBe("on");
    expect(() => parseArgs(["run", "--pointer-reasoning", "low"])).toThrow(/needs on or off/);
  });
});

describe("the request bodies, over the dry wire", () => {
  let sent: Sent[];
  let togetherDownOnce: boolean;
  beforeEach(() => {
    installDryWire();
    sent = [];
    togetherDownOnce = false;
    const capture = (host: Sent["host"]) => async (url: string, init: RequestInit | undefined) => {
      sent.push({ host, body: JSON.parse(init!.body as string) as Record<string, unknown> });
      if (host === "together" && togetherDownOnce) {
        togetherDownOnce = false;
        return new Response("{}", { status: 503 });
      }
      return dryModelHandler(url, init);
    };
    registerDryHandler("api.fireworks.ai", capture("fireworks"));
    registerDryHandler("api.together.xyz", capture("together"));
  });
  afterEach(() => uninstallDryWire());

  it("pointer, off (the default): Together (primary) gets reasoning.enabled false and no reasoning_effort", async () => {
    await runLap1Pointer(target, [field], [], new Ledger({ capUsd: 1.5 }));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.host).toBe("together");
    expect("reasoning_effort" in sent[0]!.body).toBe(false);
    expect(sent[0]!.body.reasoning).toEqual({ enabled: false });
    expect(sent[0]!.body.chat_template_kwargs).toEqual({ thinking: false });
  });

  it("pointer, on: Together gets effort low, as before", async () => {
    await runLap1Pointer(target, [field], [], new Ledger({ capUsd: 1.5 }), { reasoning: "on" });
    expect(sent.map((s) => [s.host, s.body.reasoning_effort])).toEqual([["together", "low"]]);
  });

  it("pointer retried on Together after a 503 (Fireworks withdrew V4 Flash): the retry is off the same way", async () => {
    togetherDownOnce = true;
    await runLap1Pointer(target, [field], [], new Ledger({ capUsd: 1.5 }));
    expect(sent.map((s) => s.host)).toEqual(["together", "together"]);
    expect("reasoning_effort" in sent[1]!.body).toBe(false);
    expect(sent[1]!.body.reasoning).toEqual({ enabled: false });
    expect(sent[1]!.body.chat_template_kwargs).toEqual({ thinking: false });
  });

  it("re-pick on Together (primary): V4 Pro gets reasoning.enabled false and no reasoning_effort", async () => {
    await runRepick(
      "market.demand",
      [{ field, reason: "period" }],
      [],
      [],
      new Ledger({ capUsd: 1.5 })
    );
    const together = sent.filter((s) => s.host === "together");
    expect(together).toHaveLength(1);
    expect("reasoning_effort" in together[0]!.body).toBe(false);
    expect(together[0]!.body.reasoning).toEqual({ enabled: false });
    expect(together[0]!.body.chat_template_kwargs).toEqual({ thinking: false });
  });

  it("a whole dry run: lap 1, re-pick and 2a turn reasoning off; the chase and the labeller keep effort low", async () => {
    const dir = mkdtempSync(join(tmpdir(), "probe0-reasoning-"));
    try {
      await runPipeline({ mode: "dry", capUsd: 1.5, runDir: dir, chase: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const effortBy = (re: RegExp, host: Sent["host"] = "together") => [
      ...new Set(
        sent
          .filter((s) => s.host === host && re.test(String(s.body.user ?? "")))
          .map((s) => s.body.reasoning_effort)
      ),
    ];
    // Together (primary for V4): reasoning.enabled false, so no reasoning_effort at all.
    expect(effortBy(/:lap1$/)).toEqual([undefined]);
    expect(effortBy(/:repick$/)).toEqual([undefined]);
    expect(effortBy(/:lap2a$/)).toEqual([undefined]);
    const offOnTogether = sent.filter(
      (s) => s.host === "together" && /:(lap1|repick|lap2a)$/.test(String(s.body.user ?? ""))
    );
    expect(offOnTogether.length).toBeGreaterThan(0);
    expect(
      offOnTogether.every((s) => (s.body.reasoning as { enabled?: boolean })?.enabled === false)
    ).toBe(true);
    expect(
      offOnTogether.every(
        (s) => (s.body.chat_template_kwargs as { thinking?: boolean })?.thinking === false
      )
    ).toBe(true);
    expect(effortBy(/:lap1$/, "fireworks")).toEqual([]); // the dry run's scripted 503 on T4:lap1 is retried on Together
    expect(effortBy(/:chase:\d+$/)).toEqual(["low"]); // V4 Pro on Together, reasoning kept
    expect(effortBy(/:label:\d+$/, "fireworks")).toEqual(["low"]); // GLM-5.3 Flash: Fireworks first
  });
});
