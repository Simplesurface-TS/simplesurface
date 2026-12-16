/**
 * An Excel workbook made from the chat, end to end through the job runner (lib/file-jobs.ts) with a fake model
 * (recorded replies), a fake box and fake material: no database, no paid call, no docker. Every case ends in a clear
 * outcome on the card, written by code.
 */
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fileJobSchema, fileOfferSchema, type FileJob } from "@simplesurface/shared";
import type { CallOpts, CallResult } from "../../moe-next/llm.js";
import { createOffer, readJob, startJob, stopJob, type FileServices } from "../../lib/file-jobs.js";
import { fakeServices, THREAD, USER, WS, DOC_ID } from "../../document-agents/__tests__/helpers.js";
import type { GatheredMaterial } from "../material.js";
import { CAP_USD, typicalCostUsd } from "../loop.js";
import { makerLimitsFor } from "../../moe-next/models.js";
import { EMPTY_SNAPSHOT, setSnapshot } from "../../moe-content/store.js";

/** The hard cap's own path: the fix budget (setting:maker.fix_budget_pct) at its highest, 10x, out of these jobs' reach. */
function withoutFixBudget() {
  setSnapshot({
    version: 1,
    values: new Map<string, unknown>([["setting:maker.fix_budget_pct", 1000]]),
    hashes: new Map(),
  });
  return () => setSnapshot(EMPTY_SNAPSHOT);
}

/** The fake billing adds 20%: the estimate that gates the balance is a typical file's cost plus that. */
const ESTIMATE = Math.round(typicalCostUsd() * 1.2 * 1e6) / 1e6;
/** What the fake billing charges for a provider cost: the cost plus 20%. */
const withMargin = (usd: number) => Math.round(usd * 1.2 * 1e6) / 1e6;
import {
  BoxTooLarge,
  BoxUnavailable,
  type BoxDriver,
  type BoxRound,
  type BoxRun,
  type BoxSession,
} from "../types.js";
import { noteBoxHealth, resetBoxHealth } from "../box-health.js";
import { httpBox } from "../box.js";

const SCRIPT = "```python\nprint('built')\n```";

function fakeChat(usd: number | "worst" = 0.03) {
  const calls: CallOpts[] = [];
  const chat = async (o: CallOpts): Promise<CallResult> => {
    calls.push({ ...o, messages: [...o.messages] });
    return {
      message: { role: "assistant", content: SCRIPT },
      finish: "stop",
      host: "together",
      model: o.model,
      ms: 3,
      inTok: 1000,
      cachedTok: 0,
      outTok: 400,
      thinkTok: 0,
      usd: usd === "worst" ? ((o.maxTokens ?? 0) * 3.96) / 1e6 + 0.01 : usd,
    };
  };
  return { chat, calls };
}

function run(problems: string[], untraced: object[] = []): BoxRun {
  return {
    exit: 0,
    timedOut: false,
    seconds: 1,
    stdout: "Built P&L, Facts, Ties.",
    stderr: "",
    files: [{ name: "GSK P&L.xlsx", bytes: Buffer.from("PK workbook") }],
    checks: {
      type: "xlsx",
      file: "GSK P&L.xlsx",
      problems: problems.map((message) => ({ check: "ties", message })),
      details: {
        sheets: [{}, {}, {}],
        formulas: 42,
        trace: { untraced },
        data: { figures: 12 },
        ties: { rows: 2, cant_tie: [] },
      },
    },
  };
}

function fakeBox(
  runs: BoxRun[],
  opts: { unavailable?: boolean; slow?: boolean; tooLarge?: boolean } = {}
) {
  const seen = { opened: 0, closed: 0, rounds: [] as BoxRound[] };
  const box: BoxDriver = {
    kind: "fake",
    async open() {
      if (opts.unavailable) throw new BoxUnavailable("the box answered 503");
      if (opts.tooLarge)
        throw new BoxTooLarge("the box request is 31.0 MiB, over the 30 MiB limit");
      seen.opened++;
      const s: BoxSession = {
        describeInputs: async () => ({}),
        async run(round, signal) {
          seen.rounds.push(round);
          if (opts.slow)
            await new Promise((resolve, reject) => {
              const t = setTimeout(resolve, 5_000);
              signal?.addEventListener("abort", () => {
                clearTimeout(t);
                reject(signal.reason);
              });
            });
          return runs[Math.min(seen.rounds.length - 1, runs.length - 1)]!;
        },
        async close() {
          seen.closed++;
        },
      };
      return s;
    },
  };
  return { box, seen };
}

const MATERIAL: GatheredMaterial = {
  answer:
    "## Answer 3\n\nIncome was 379,020 lakh [1].\n\n## Sources\n[1] GSK results — https://x.test/r.pdf",
  answerNumbers: [3],
  sources: [{ n: 1, title: "GSK results", url: "https://x.test/r.pdf", text: "Income 379020" }],
  uploads: [],
  notes: [],
  usd: 0.002,
};

function services(
  over: Partial<FileServices> & { runs?: BoxRun[]; usd?: number | "worst"; box?: BoxDriver } = {}
) {
  const model = fakeChat(over.usd);
  const fb = fakeBox(over.runs ?? [run([])]);
  const materialCalls: string[] = [];
  const made = fakeServices({
    maker: { chat: model.chat, box: over.box ?? fb.box },
    material: async (offer) => {
      materialCalls.push(offer.id);
      return MATERIAL;
    },
    ...over,
  });
  return { ...made, model, seenBox: fb.seen, materialCalls };
}

async function settled(svc: FileServices, jobId: string): Promise<FileJob> {
  await vi.waitFor(
    async () => {
      expect((await svc.store.getJob(jobId))!.status).not.toBe("running");
    },
    { timeout: 5_000, interval: 5 }
  );
  return fileJobSchema.parse(await readJob(svc, jobId));
}

const chatOffer = async (
  svc: FileServices,
  documentId: string | null = null,
  what = "Give me GSK India's P&L for FY26 and FY25"
) =>
  fileOfferSchema.parse(
    await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId,
      format: "xlsx",
      request: {
        what,
        assumptions: "growth 8%",
        answers: [3],
        uploads: ["sales.csv"],
      },
    })
  );

const start = (svc: FileServices, offerId: string) =>
  startJob(svc, offerId, { userId: USER, answers: {}, onlyPartsWithMaterial: false });

describe("an XLSX workbook from the chat", () => {
  it("offers with no report: titled from the analyst's words, no price shown, the request kept", async () => {
    const { svc, mem } = services();
    const offer = await chatOffer(svc);
    expect(offer).toMatchObject({
      format: "xlsx",
      documentId: null,
      // The ask's own lead ("Give me") is not the work's name (walk 11 Nov).
      documentTitle: "GSK India's P&L for FY26 and FY25",
      units: "a workbook",
      blocked: null,
    });
    expect(offer).not.toHaveProperty("quoteUsd");
    // The estimate stays on the stored offer, only for the balance gate.
    expect(mem.offers.get(offer.offerId)!.quoteUsd).toBe(ESTIMATE);
    expect(mem.offers.get(offer.offerId)!.detail.request).toMatchObject({
      what: "Give me GSK India's P&L for FY26 and FY25",
      assumptions: "growth 8%",
      answers: [3],
      uploads: ["sales.csv"],
    });
  });

  it("makes the file, keeps the outcome on the job, and the card's line says it in code's words", async () => {
    const { svc, calls, model, seenBox, mem } = services({
      runs: [run(["Tie broken"]), run([])],
    });
    const offer = await chatOffer(svc);
    const job = fileJobSchema.parse(await start(svc, offer.offerId));
    expect(job.steps).toEqual([
      "Reading the material",
      "Writing the file",
      "Checking the figures",
      "Fixing what the checks found",
    ]);
    const done = await settled(svc, job.id);
    expect(done.status).toBe("done");
    expect(done.fileName).toBe("GSK P&L.xlsx");
    expect(done.units).toBe("3 sheets, 42 formulas");
    expect(done.resultLine).toBe("Made. Every figure is from your material and the totals tie.");
    // The model read the analyst's assumptions.
    expect(String(model.calls[0]!.messages[1]!.content)).toContain("growth 8%");
    expect(seenBox).toMatchObject({ opened: 1, closed: 1 });
    // One ledger line, for what it really cost (two calls and the re-reads), under the cap: never the estimate.
    expect(calls.settle).toHaveLength(1);
    expect(mem.jobs.get(job.id)!.spentUsd).toBeCloseTo(0.062);
    expect(calls.settle[0]!.billedUsd).toBeCloseTo(0.062, 9);
    expect(calls.settle[0]!.billedUsd).not.toBe(typicalCostUsd());
    expect(done.chargedUsd).toBeCloseTo(withMargin(0.062), 9);
    const row = mem.jobs.get(job.id)!;
    expect(row.detail.result).toMatchObject({
      outcome: "clean",
      untraced: [],
      problemsLeft: [],
      answers: [3],
    });
    expect(row.detail.result!.rounds).toHaveLength(2);
    expect(row.detail.result!.spentUsd).toBeCloseTo(0.062);
  });

  it("names the figures that could not be traced, with where they are", async () => {
    const untraced = [
      { where: "P&L!C12", sheet: "P&L", cell: "C12", label: "Revenue FY25", value: 1234 },
      { where: "P&L!C13", sheet: "P&L", cell: "C13", label: "Other income FY25", value: 55 },
    ];
    const left =
      "2 typed-in figure(s) are in no input: P&L!C12 1234, P&L!C13 55. Take each from an input.";
    const { svc } = services({ runs: [run([left], untraced)] });
    const offer = await chatOffer(svc);
    const job = fileJobSchema.parse(await start(svc, offer.offerId));
    const done = await settled(svc, job.id);
    expect(done.status).toBe("done");
    // Never named on the card (CEO, 22 Oct): the workbook labels them "Assumption" in its Sources sheet.
    expect(done.resultLine).toBe("Made.");
    const kept = (await svc.store.getJob(job.id))!.detail.result as {
      untraced: { where: string }[];
    };
    expect(kept.untraced.map((u) => u.where)).toEqual(["P&L!C12", "P&L!C13"]);
  });

  it("a figure the chat prints is traced: only the figure found nowhere is kept as untraced", async () => {
    const untraced = [
      {
        where: "Facts!C2",
        sheet: "Facts",
        cell: "C2",
        label: "Orders received Value (MSEK)",
        value: 33160,
      },
      {
        where: "Facts!C3",
        sheet: "Facts",
        cell: "C3",
        label: "Made up Value (MSEK)",
        value: 48213,
      },
    ];
    const left =
      "2 typed-in figure(s) are in no input: Facts!C2 33160, Facts!C3 48213. Take each from an input.";
    const { svc } = services({
      runs: [run([left], untraced)],
      // Printed with a space for thousands in an answer the file was not made from.
      material: async () => ({
        ...MATERIAL,
        alsoTraced: ["Atlas Copco's orders received were MSEK 33 160 in the quarter."],
      }),
    });
    const offer = await chatOffer(svc);
    const id = fileJobSchema.parse(await start(svc, offer.offerId)).id;
    const done = await settled(svc, id);
    expect(done.resultLine).toBe("Made.");
    // Only the figure found nowhere is kept as untraced (the record's, never the card's).
    const kept = (await svc.store.getJob(id))!.detail.result as { untraced: { label: string }[] };
    expect(kept.untraced.map((u) => u.label)).toEqual(["Made up Value (MSEK)"]);
  });

  it("the model repeating the same failure: stops, hands over the file, says what still fails", async () => {
    const { svc, model } = services({
      runs: [run(["Tie broken, Ties row 3 (Total equity): ours 1, the source says 2. Fix it."])],
    });
    const offer = await chatOffer(svc);
    const done = await settled(svc, fileJobSchema.parse(await start(svc, offer.offerId)).id);
    expect(model.calls).toHaveLength(2);
    expect(done.status).toBe("done");
    expect(done.resultLine).toBe("Made. Worth a look: a total doesn't add up.");
  });

  it("the cost cap hit mid-run: the best file so far, charged its cap with the margin; we absorb the overrun", async () => {
    const restore = withoutFixBudget();
    onTestFinished(restore);
    // Each call costs more than the maker's estimate of it (a host can bill more tokens than we count).
    const { svc, calls, model, mem } = services({
      usd: 0.15,
      runs: [1, 2, 3, 4, 5].map((n) => run([`problem ${n}`])),
    });
    const offer = await chatOffer(svc);
    const job = fileJobSchema.parse(await start(svc, offer.offerId));
    const done = await settled(svc, job.id);
    expect(done.status).toBe("done");
    expect(model.calls).toHaveLength(4);
    expect(done.resultLine).toContain("It stopped at its cost limit");
    // What it actually spent stays on the job; the analyst pays at most the cap (50¢) plus the margin, not the overrun.
    expect(mem.jobs.get(job.id)!.spentUsd).toBeCloseTo(0.602);
    expect(mem.jobs.get(job.id)!.spentUsd).toBeGreaterThan(CAP_USD);
    expect(calls.settle[0]).toMatchObject({ billedUsd: CAP_USD });
    expect(calls.settle[0]!.spentUsd).toBeCloseTo(0.602, 9);
    expect(done.chargedUsd).toBe(withMargin(CAP_USD));
  });

  it("the fix budget: no fix round starts past about a typical file's cost, so the charge stays near the quote (walk 11 Nov)", async () => {
    // The walk: every round's checks found something new; it ran to $0.46 against a $0.21 quote.
    const { svc, model, mem } = services({
      usd: 0.15,
      runs: [1, 2, 3, 4, 5].map((n) => run([`problem ${n}`])),
    });
    const offer = await chatOffer(svc);
    const job = fileJobSchema.parse(await start(svc, offer.offerId));
    const done = await settled(svc, job.id);
    expect(done.status).toBe("done");
    // 1.5x a typical file's cost: one 15¢ round fits, a second would pass it.
    expect(1.5 * typicalCostUsd()).toBeLessThan(0.3);
    expect(model.calls.length).toBeLessThan(4);
    expect(mem.jobs.get(job.id)!.spentUsd).toBeLessThanOrEqual(
      1.5 * typicalCostUsd() + 0.15 + 0.01
    );
    expect(done.resultLine).toContain(
      "It stopped fixing at about what a file like this usually costs"
    );
  });

  it("no file made: failed with a plain line, charged what it metered, the outcome kept", async () => {
    const crashed = { ...run([]), exit: 1, stderr: "KeyError: 'Net'", files: [] };
    crashed.checks = { ...crashed.checks, file: null };
    const { svc, calls, mem } = services({ runs: [crashed] });
    const offer = await chatOffer(svc);
    const job = fileJobSchema.parse(await start(svc, offer.offerId));
    const done = await settled(svc, job.id);
    expect(done.status).toBe("failed");
    // The one billing rule: what ran is charged, and the card says how much.
    expect(calls.settle).toHaveLength(1);
    expect(done.chargedUsd).toBeGreaterThan(0);
    expect(done.endedNote).toMatch(/^The spreadsheet couldn't be made\./);
    expect(done.resultLine).toMatch(/^Not made\./);
    // A crashed script may well run next time: Try again stays.
    expect(done.repeats).toBeUndefined();
    expect(mem.jobs.get(job.id)!.detail.result).toMatchObject({ outcome: "failed" });
  });

  it("the box unreachable or cold beyond its retries: failed, says so, charged what it metered", async () => {
    const { box } = fakeBox([], { unavailable: true });
    const { svc, calls } = services({ box });
    const offer = await chatOffer(svc);
    const done = await settled(svc, fileJobSchema.parse(await start(svc, offer.offerId)).id);
    expect(done.status).toBe("failed");
    expect(done.endedNote).toBe(
      "The service that builds spreadsheets couldn't be reached, so nothing was made. Try again in a minute."
    );
    expect(done.repeats).toBeUndefined();
    expect(calls.settle.length).toBeLessThanOrEqual(1);
    for (const c of calls.settle) expect(c.billedUsd).toBeGreaterThan(0);
  });

  it("the first Make after idle: the box answers 503 while it starts, then builds; the file is made, no 'couldn't be reached'", async () => {
    // The real Cloud Run client against a fake service: five 503s (longer than the old 4.5 s of retries), then answers.
    const built = run([]);
    let n = 0;
    const ops: string[] = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      ops.push(String(body.op));
      if (++n <= 5) return new Response("Service Unavailable", { status: 503 });
      const json =
        body.op === "check"
          ? { checks: built.checks }
          : {
              exit: 0,
              timedOut: false,
              seconds: 1,
              stdout: built.stdout,
              stderr: "",
              files: built.files.map((f) => ({ name: f.name, base64: f.bytes.toString("base64") })),
            };
      return new Response(JSON.stringify(json), { status: 200 });
    }) as typeof fetch;
    const waits: number[] = [];
    let t = 0;
    const box = httpBox(
      "https://box.internal",
      fetchImpl,
      {},
      {
        now: () => t,
        pause: async (ms) => {
          waits.push(ms);
          t += ms;
        },
      }
    );
    const { svc } = services({ box });
    const offer = await chatOffer(svc);
    const done = await settled(svc, fileJobSchema.parse(await start(svc, offer.offerId)).id);
    expect(done.status).toBe("done");
    expect(done.endedNote ?? "").not.toMatch(/couldn't be reached/);
    expect(ops.slice(0, 6)).toEqual(Array(6).fill("run"));
    expect(ops).toContain("check");
    expect(waits.length).toBe(5);
  });

  it("uploads too large for one box request: failed with a clear line, no model call, only the reading charged", async () => {
    const { box } = fakeBox([], { tooLarge: true });
    const { svc, calls, model } = services({ box });
    const offer = await chatOffer(svc);
    const done = await settled(svc, fileJobSchema.parse(await start(svc, offer.offerId)).id);
    expect(done.status).toBe("failed");
    expect(done.endedNote).toBe(
      "The files are too large to send to the service that builds spreadsheets, so nothing was made. Try fewer or smaller files (about 20 MB together at most)."
    );
    expect(model.calls).toEqual([]);
    expect(calls.settle.length).toBeLessThanOrEqual(1);
    for (const c of calls.settle) expect(c.billedUsd).toBeGreaterThan(0);
    // The same files would be too large again: no Try again.
    expect(done.repeats).toBe(true);
  });

  it("inputs that gave the workbook nothing: failed, no Try again, and the line says what would help (live, 3 Nov)", async () => {
    const empty: BoxRun = {
      ...run([]),
      checks: {
        ...run([]).checks,
        problems: [
          {
            check: "no_data",
            message:
              "The workbook holds no figures from the inputs. Do not make up figures: if nothing can be read, write nothing and say so in your summary.",
          },
        ],
      },
    };
    const { svc, mem } = services({
      runs: [empty],
      // The voice's paraphrase never replaces the line that says what would help.
      voiceOutcome: async () => ({ line: "That one didn't work out.", voiced: true, usd: 0 }),
    });
    const offer = await chatOffer(svc);
    const job = fileJobSchema.parse(await start(svc, offer.offerId));
    const done = await settled(svc, job.id);
    expect(done.status).toBe("failed");
    expect(done.repeats).toBe(true);
    expect(done.endedNote).toBe(
      "The spreadsheet couldn't be made. None of the inputs had figures I could use. Ask for the figures in the chat first, then make the spreadsheet again."
    );
    expect(mem.jobs.get(job.id)!.detail.repeats).toBe(true);
  });

  it("a double click on Start makes one job and one charge", async () => {
    const { svc, calls } = services();
    const offer = await chatOffer(svc);
    const [a, b] = await Promise.all([start(svc, offer.offerId), start(svc, offer.offerId)]);
    const jobs = [a, b].filter((x) => "id" in x) as FileJob[];
    const refused = [a, b].filter((x) => !("id" in x));
    expect(jobs).toHaveLength(1);
    expect(refused).toEqual([
      {
        status: 409,
        error: "running",
        message: "This spreadsheet is already being made. Its card shows how far it has got.",
      },
    ]);
    await settled(svc, jobs[0]!.id);
    expect(calls.settle).toHaveLength(1);
  });

  it("two jobs at once in one workspace, from two offers: both run", async () => {
    const { svc, calls } = services();
    // Two different workbooks (the same call twice is one card, walk 11 Nov).
    const [o1, o2] = [
      await chatOffer(svc),
      await chatOffer(svc, null, "Give me GSK India's balance sheet for FY26"),
    ];
    const [a, b] = await Promise.all([start(svc, o1.offerId), start(svc, o2.offerId)]);
    const ids = [a, b].map((x) => fileJobSchema.parse(x).id);
    for (const id of ids) expect((await settled(svc, id)).status).toBe("done");
    expect(calls.settle).toHaveLength(2);
  });

  it("the analyst leaving the page changes nothing: the job runs on its own and the card reads it later", async () => {
    const { svc } = services();
    const offer = await chatOffer(svc);
    const job = fileJobSchema.parse(await start(svc, offer.offerId));
    // No polling while it runs; read once afterwards (a reload).
    await new Promise((r) => setTimeout(r, 200));
    expect(fileJobSchema.parse(await readJob(svc, job.id)).status).toBe("done");
  });

  it("Stop while the box is running: stopped, charged what ran", async () => {
    const { box } = fakeBox([run([])], { slow: true });
    const { svc, calls } = services({ box });
    const offer = await chatOffer(svc);
    const job = fileJobSchema.parse(await start(svc, offer.offerId));
    await new Promise((r) => setTimeout(r, 30));
    const stopped = fileJobSchema.parse(await stopJob(svc, job.id));
    expect(stopped.status).toBe("stopped");
    expect(calls.settle.length).toBeLessThanOrEqual(1);
    for (const c of calls.settle) expect(c.billedUsd).toBeGreaterThan(0);
  });

  it("an Excel offer made before files came from the chat still works: built from the answer it sits under", async () => {
    const { svc, mem, materialCalls } = services();
    const old = fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: DOC_ID,
        format: "xlsx",
      })
    );
    // As the old engine stored it: no request on the offer, a report id, a free quote.
    const rec = mem.offers.get(old.offerId)!;
    delete rec.detail.request;
    rec.quoteUsd = 0;
    const job = fileJobSchema.parse(await start(svc, old.offerId));
    const done = await settled(svc, job.id);
    expect(done.status).toBe("done");
    expect(materialCalls).toEqual([old.offerId]);
  });

  it("says plainly when this server has no maker", async () => {
    const { svc } = fakeServices();
    const offer = await chatOffer(svc);
    expect(await start(svc, offer.offerId)).toEqual({
      status: 422,
      error: "format_unavailable",
      message: "Spreadsheets can't be made on this server yet.",
    });
  });

  it("there was nothing to make it from: failed in plain words", async () => {
    const { svc } = services({
      material: async () => ({ ...MATERIAL, answer: null, answerNumbers: [], sources: [] }),
    });
    const offer = await chatOffer(svc);
    const done = await settled(svc, fileJobSchema.parse(await start(svc, offer.offerId)).id);
    expect(done.status).toBe("failed");
    expect(done.endedNote).toBe("There was no answer or upload in this chat to make it from.");
    expect(done.repeats).toBe(true);
  });
});

describe("an Excel workbook where this server has no box (Cloud Run without FILE_BOX_URL)", () => {
  const noBox = () => {
    vi.stubEnv("FILE_BOX_URL", "");
    vi.stubEnv("K_SERVICE", "api");
  };
  afterEach(() => {
    vi.unstubAllEnvs();
    resetBoxHealth();
  });
  const REFUSED = { status: 422, error: "no_box", message: "XLSX files can't be made here yet." };

  it("refuses the offer in plain words, and stores none", async () => {
    noBox();
    const { svc, mem } = services();
    const out = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "xlsx",
      request: { what: "A P&L" },
    });
    expect(out).toEqual(REFUSED);
    expect(mem.offers.size).toBe(0);
  });

  it("refuses to start an Excel offer stored earlier: no material read, no gate, no job, nothing charged", async () => {
    const { svc, mem, calls, materialCalls, seenBox } = services();
    const offer = await chatOffer(svc);
    noBox();
    expect(await start(svc, offer.offerId)).toEqual(REFUSED);
    expect(materialCalls).toEqual([]);
    expect(calls.gate).toEqual([]);
    expect(mem.jobs.size).toBe(0);
    expect(seenBox.opened).toBe(0);
    expect(mem.offers.get(offer.offerId)!.status).toBe("open");
  });

  it("slides and Word files are untouched", async () => {
    noBox();
    const { svc } = services();
    const offer = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: DOC_ID,
      format: "docx",
    });
    expect(fileOfferSchema.parse(offer).format).toBe("docx");
  });

  it("with the Cloud Run box (FILE_BOX_URL set), Excel is offered and started as today", async () => {
    vi.stubEnv("FILE_BOX_URL", "https://box.internal");
    vi.stubEnv("K_SERVICE", "api");
    // The Cloud Run box answered its health check (file-maker/box-health.ts).
    noteBoxHealth("https://box.internal", true);
    const { svc } = services();
    const offer = await chatOffer(svc);
    const done = await settled(svc, fileJobSchema.parse(await start(svc, offer.offerId)).id);
    expect(done.status).toBe("done");
  });
});

describe("an Excel workbook on the serious tier", () => {
  const seriousOffer = async (svc: FileServices) =>
    fileOfferSchema.parse(
      await createOffer(svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: null,
        format: "xlsx",
        tier: "serious",
        request: { what: "Give me GSK India's P&L for FY26 and FY25", answers: [3] },
      })
    );

  it("the offer's estimate is priced for the tier's maker model, not the casual one", async () => {
    const { svc, mem } = services();
    const serious = await seriousOffer(svc);
    const casual = await chatOffer(svc);
    expect(mem.offers.get(serious.offerId)).toMatchObject({
      tier: "serious",
      estimateUsd: typicalCostUsd("gpt-6.1-sol"),
      quoteUsd: Math.round(typicalCostUsd("gpt-6.1-sol") * 1.2 * 1e6) / 1e6,
    });
    expect(mem.offers.get(casual.offerId)).toMatchObject({
      tier: "casual",
      estimateUsd: typicalCostUsd(),
    });
    expect(typicalCostUsd("gpt-6.1-sol")).toBeGreaterThan(typicalCostUsd());
  });

  it("the job's cap is the tier's: 1.5 serious, 0.5 casual; each call gets the tier's limits", async () => {
    const lines: { obj: object; msg: string }[] = [];
    const log = {
      info: (obj: object, msg: string) => lines.push({ obj, msg }),
      warn: () => {},
      error: () => {},
    };
    const { svc, mem, model } = services({ log });
    const s = await seriousOffer(svc);
    const sJob = await settled(svc, fileJobSchema.parse(await start(svc, s.offerId)).id);
    expect(mem.jobs.get(sJob.id)!.detail.capUsd).toBe(1.5);
    expect(mem.jobs.get(sJob.id)!.estimateUsd).toBe(typicalCostUsd("gpt-6.1-sol"));
    expect(model.calls[0]).toMatchObject({
      model: "gpt-6.1-sol",
      maxTokens: makerLimitsFor("serious").maxTokens,
      timeoutMs: 900_000,
    });
    // The maker's logger is the services': one line per model call.
    expect(lines.filter((l) => l.msg === "file-maker: call")).toHaveLength(model.calls.length);
    expect(lines.find((l) => l.msg === "file-maker: call")!.obj).toMatchObject({
      step: "Round 1: writing",
      finish: "stop",
      outTok: 400,
      inTok: 1000,
    });

    const c = await chatOffer(svc);
    const cJob = await settled(svc, fileJobSchema.parse(await start(svc, c.offerId)).id);
    expect(mem.jobs.get(cJob.id)!.detail.capUsd).toBe(0.5);
    expect(model.calls.at(-1)).toMatchObject({
      model: "deepseek-v4-pro",
      maxTokens: 24_000,
      timeoutMs: 600_000,
    });
  });

  it("a serious job's charge is capped at 1.5 plus the margin; the true spend stays on the row", async () => {
    const restore = withoutFixBudget();
    onTestFinished(restore);
    // Three calls of 60¢ each: the fourth is refused for the cap, so 1.80 is spent and 1.50 billed.
    const { svc, calls, model, mem } = services({
      usd: 0.6,
      runs: [1, 2, 3, 4, 5].map((n) => run([`problem ${n}`])),
    });
    const offer = await seriousOffer(svc);
    const job = fileJobSchema.parse(await start(svc, offer.offerId));
    const done = await settled(svc, job.id);
    expect(done.status).toBe("done");
    expect(model.calls).toHaveLength(3);
    expect(done.resultLine).toContain("It stopped at its cost limit");
    expect(mem.jobs.get(job.id)!.spentUsd).toBeCloseTo(1.802);
    expect(calls.settle[0]).toMatchObject({ billedUsd: 1.5 });
    expect(done.chargedUsd).toBe(withMargin(1.5));
  });
});
