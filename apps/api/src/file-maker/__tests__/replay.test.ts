/**
 * The paid re-proof's REAL model replies (13 Oct, integ 43eddaf6), replayed through a fake model into the real box,
 * with the real inputs: free iterations on the cases that failed. Skipped cleanly without docker and the image.
 *
 *   x6  scanned PDF          → failed with the scan reason (it was reported clean and would have been charged)
 *   x1  GSK P&L from the PDF → #NAME? named with its cause (unquoted sheet names); these replies predate rule 8a, so
 *                              the file still has them and is handed over with them named (Joshua, 14 Oct, point 4)
 *   x2  messy order register → the subtotal left inside the table is a hard error, found mechanically (no label), and
 *                              named on the file that is handed over
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CallOpts, CallResult } from "../../moe-next/llm.js";
import { dockerBox } from "../box.js";
import { makeFile } from "../loop.js";
import type { BoxDriver, BoxRun, MakeFileResult } from "../types.js";

const IMAGE = process.env.FILE_BOX_IMAGE || "ss-file-box:dev";
const hasDocker = (() => {
  const r = spawnSync("docker", ["image", "inspect", IMAGE], {
    windowsHide: true,
    timeout: 20_000,
  });
  return r.status === 0;
})();
const INPUTS = join(__dirname, "../../../../file-box/tests/fixtures");
const REPLAYS = join(__dirname, "fixtures/replays");

type Replay = { what: string; title: string; uploads: string[]; replies: string[] };

async function replay(
  id: string
): Promise<{ out: MakeFileResult; runs: BoxRun[]; calls: CallOpts[] }> {
  const r = JSON.parse(readFileSync(join(REPLAYS, `${id}.json`), "utf8")) as Replay;
  const calls: CallOpts[] = [];
  const chat = async (o: CallOpts): Promise<CallResult> => {
    calls.push(o);
    const i = calls.length - 1;
    // The recorded replies in order; after them the model "confirms" (the logic review).
    const text = i < r.replies.length ? r.replies[i]! : "CONFIRMED";
    return {
      message: { role: "assistant", content: text },
      finish: text ? "stop" : "length",
      host: "together",
      model: o.model,
      ms: 1,
      inTok: 1000,
      cachedTok: 0,
      outTok: 1000,
      thinkTok: 0,
      usd: 0,
    };
  };
  const real = dockerBox(IMAGE);
  const runs: BoxRun[] = [];
  const box: BoxDriver = {
    kind: "replay",
    async open(inputs, signal) {
      const s = await real.open(inputs, signal);
      return {
        describeInputs: () => s.describeInputs(),
        close: () => s.close(),
        async run(round, sig) {
          const x = await s.run(round, sig);
          runs.push(x);
          return x;
        },
      };
    },
  };
  const out = await makeFile(
    {
      format: "xlsx",
      request: r.what,
      title: r.title,
      uploads: r.uploads.map((name) => ({ name, bytes: readFileSync(join(INPUTS, name)) })),
    },
    { chat, box },
    { maxRounds: 5, timeMs: 15 * 60_000 }
  );
  return { out, runs, calls };
}

const messages = (run: BoxRun) => run.checks.problems.map((p) => p.message);

describe.skipIf(!hasDocker)("replays of the paid re-proof (real replies, real box)", () => {
  it("x6: an unreadable sole input fails with the reason, whatever the sheet holds", async () => {
    const { out, runs } = await replay("x6");
    expect(runs[0]!.checks.problems.some((p) => p.check === "no_data")).toBe(true);
    expect(out.outcome).toBe("failed");
    expect(out.file).toBeNull();
    expect(out.stopNote).toBe(
      "The PDF GSK-results-scanned.pdf has no readable text; it looks like a scan."
    );
  }, 600_000);

  it("x1: the #NAME? cells are fed back with their cause; the file is handed over with what is open named", async () => {
    const { out, runs } = await replay("x1");
    const named = runs.flatMap(messages).find((m) => m.includes("without quotes"));
    expect(named).toMatch(/formula\(s\) refer to the sheet P&L without quotes.*='P&L'!B4/);
    expect(out.outcome).toBe("problems-left");
    expect(out.file).not.toBeNull();
    expect(out.stopNote).toBe("Some problems were still there after the last fix.");
    expect(out.problemsLeft.some((m) => m.includes("refer to the sheet P&L without quotes"))).toBe(
      true
    );
  }, 900_000);

  it("x2: the subtotal the model kept inside the table is a hard error, found without reading a label", async () => {
    const { out, runs } = await replay("x2");
    const first = messages(runs[0]!);
    expect(
      first.some((m) => /holds the sum of the rows above it inside the data table/.test(m))
    ).toBe(true);
    // Handed over (point 4), with the subtotal named as what is still open.
    expect(out.file).not.toBeNull();
    expect(out.outcome).toBe("repeated");
    expect(
      out.problemsLeft.some((m) =>
        /holds the sum of the rows above it inside the data table/.test(m)
      )
    ).toBe(true);
  }, 600_000);
});
