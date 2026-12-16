/** Review fixes on C1: dates and ranges are not signed or grouped numbers; dense text never stalls the loop. */
import { describe, expect, it } from "vitest";
import { BLOCK_MAX, extractFigures, extractFiguresAsync, readFigures } from "./index.js";

const values = (t: string) => readFigures(t).map((f) => f.value);

describe("a date is a day and a year, never a grouped number", () => {
  it("reads a date as the day and the year, not a grouped number", () => {
    expect(values("Filed on June 12 2025 by the company")).toEqual([]);
    expect(values("Sales on Dec 31 2024 were $5 million")).toEqual([5e6]);
    expect(values("In 3 2025 sales rose 12%")).toEqual([12]);
    expect(readFigures("Filed on June 12 2025", { every: true }).map((f) => f.shown)).toEqual([
      12, 2025,
    ]);
  });
  it("reads digits grouped with a plain space as one number (12 Nov)", () => {
    expect(values("600 000 homes")).toEqual([600_000]);
    expect(values("12 345 units")).toEqual([12_345]);
  });
});

describe("a hyphen is a sign only at the start or after a space or bracket", () => {
  it("leaves a range alone", () => {
    expect(values("between 2019-2024 sales doubled")).toEqual([]);
    expect(readFigures("a 10-15% rise").map((f) => [f.value, f.unit])).toEqual([
      [10, "%"],
      [15, "%"],
    ]);
    expect(values("from 10%-15% of sales")).toEqual([10, 15]);
    expect(values("rose 5%-8% in 2024")).toEqual([5, 8]);
  });
  it("still signs a figure that starts one", () => {
    expect(values("fell -5.2% in May")).toEqual([-5.2]);
    expect(values("(-3.5%) change")).toEqual([-3.5]);
    expect(values("change: −4%")).toEqual([-4]);
    expect(values("-$2.4 billion loss")).toEqual([-2.4e9]);
  });
  it("keeps 10x and 3× as multiples", () => {
    expect(readFigures("a 10x return and 3× the size").map((f) => [f.value, f.unit])).toEqual([
      [10, "x"],
      [3, "x"],
    ]);
  });
});

describe("dense text does not stall the event loop", () => {
  const READ = { sourceId: "s1", how: "read" } as const;
  const ones = "1 ".repeat(100_000);
  const csv = Array.from(
    { length: 16_000 },
    (_, i) => `${i % 90},${(i * 7) % 1000},${i % 13}.5,x`
  ).join("\n");
  const table = [
    "| Item | Units | Share | Sales (USD m) |",
    "|---|---|---|---|",
    ...Array.from(
      { length: 5_500 },
      (_, i) => `| Row ${i} | ${i * 3 + 100} | ${i % 90}.5% | ${i + 1},200 |`
    ),
  ].join("\n");

  /**
   * The async reader's promise is counted in characters, not milliseconds: it lets go after about `slice` characters
   * (8,000 by default) and a block is at most BLOCK_MAX, so it never reads more than slice + BLOCK_MAX between two
   * yields. A text of n characters read to its end lets the loop run at least floor(n / (slice + BLOCK_MAX)) times.
   * Counting a timer that runs beside the read checks that on any machine, however busy.
   */
  const SLICE = 8_000;
  const leastYields = (n: number) => Math.floor(n / (SLICE + BLOCK_MAX));
  /**
   * Wall-clock bounds never run in CI: a shared runner's speed is not the code's (they failed there at 155-182 ms on a
   * 100 ms bound and at 1.7-1.9 s on a 1.5 s one, 21 Oct). They are a local tripwire for the slow reads the fix
   * replaced (seconds), on only with PERF_TIMING=1, e.g. `PERF_TIMING=1 npx vitest run src/figures` in
   * packages/shared. Turbo's strict env mode strips the variable, so `turbo test` never turns them on.
   */
  const TIMING = process.env.PERF_TIMING === "1";
  const STALL_MS = 100;

  /** Runs `job` with a timer beside it: how many times the timer ran during the job, and the longest it waited. */
  async function beside(job: () => Promise<unknown>): Promise<{ ticks: number; worst: number }> {
    let last = performance.now();
    let worst = 0;
    let ticks = 0;
    let done = false;
    const tick = () => {
      if (done) return;
      const now = performance.now();
      worst = Math.max(worst, now - last);
      last = now;
      ticks++;
      setImmediate(tick);
    };
    setImmediate(tick);
    await job();
    done = true;
    // The stretch after the last tick counts too: a read that never lets go is one long wait.
    worst = Math.max(worst, performance.now() - last);
    return { ticks, worst };
  }

  it("reads a 200k block of '1 ' in slices that yield", async () => {
    expect(ones.length).toBe(200_000);
    expect(readFigures(ones)).toEqual([]);
    const read = await beside(() => extractFiguresAsync(ones, READ));
    expect(read.ticks).toBeGreaterThanOrEqual(leastYields(ones.length));
  }, 60_000);

  it("reads a 200k csv-like block in slices that yield", async () => {
    expect(csv.length).toBeGreaterThan(200_000 * 0.9);
    // Read to the end (no figure cap), it lets the loop run every slice.
    const whole = await beside(() =>
      extractFiguresAsync(csv, { ...READ, cap: Number.POSITIVE_INFINITY })
    );
    expect(whole.ticks).toBeGreaterThanOrEqual(leastYields(csv.length));
  }, 60_000);

  it("reads a 200k markdown table in slices that yield", async () => {
    expect(table.length).toBeGreaterThan(150_000);
    const whole = await beside(() =>
      extractFiguresAsync(table, { ...READ, cap: Number.POSITIVE_INFINITY })
    );
    expect(whole.ticks).toBeGreaterThanOrEqual(leastYields(table.length));
  }, 60_000);

  it("stops reading past the cap", async () => {
    const r = extractFigures(csv, READ);
    expect(r.figures).toHaveLength(1500);
    expect(r.truncated).toBe(true);
    // Stopping is shown by count, not by the clock. As the evidence reader calls it (1,500-figure cap), the cap is met
    // in the first slice and the read lets go at most once; read to its end, the same text lets go once a slice.
    for (const text of [csv, table]) {
      const capped = await beside(() => extractFiguresAsync(text, READ));
      expect(capped.ticks).toBeLessThanOrEqual(1);
    }
  });

  it.runIf(TIMING)(
    "timing (local only): linear read, and no slice holds the loop long",
    async () => {
      // Linear: a quarter of a second or so; the quadratic read it replaces took ten seconds.
      const t0 = performance.now();
      readFigures(ones);
      expect(performance.now() - t0).toBeLessThan(1_500);
      // Best of three, so a pause that is not the code's (a GC, another suite) is not a failure.
      const bestOfThree = async (job: () => Promise<unknown>) =>
        Math.min((await beside(job)).worst, (await beside(job)).worst, (await beside(job)).worst);
      expect(await bestOfThree(() => extractFiguresAsync(ones, READ))).toBeLessThan(STALL_MS);
      expect(await bestOfThree(() => extractFiguresAsync(csv, READ))).toBeLessThan(STALL_MS);
      expect(await bestOfThree(() => extractFiguresAsync(table, READ))).toBeLessThan(STALL_MS);
    },
    60_000
  );
});

describe("a long table is read in pieces that keep their header and place", () => {
  it("gives every row's figure its column unit, its offset, and one table number", () => {
    const rows = Array.from(
      { length: 1_400 },
      (_, i) => `| Region ${i} with a long descriptive name for the row | ${(i % 99) + 1},500 |`
    );
    const table = ["| Region | Sales (INR crore) |", "|---|---|", ...rows].join("\n");
    expect(table.length).toBeGreaterThan(40_000);
    const { figures } = extractFigures(table, { sourceId: "s1", how: "read" });
    expect(figures).toHaveLength(1_400);
    const last = figures.at(-1)!;
    expect(last).toMatchObject({
      unit: "₹",
      cell: {
        table: 0,
        row: "Region 1399 with a long descriptive name for the row",
        column: "Sales (INR crore)",
      },
    });
    expect(table.slice(last.at, last.end)).toBe("14,500");
    expect(new Set(figures.map((f) => f.cell!.table))).toEqual(new Set([0]));
  });
});
