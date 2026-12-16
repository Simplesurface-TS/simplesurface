// P9/§9: the ledger (PROBE-0-BRIEF-2026-09-24.md §9 "Ledger rules", §7 "Stops for the whole
// run", §12 step 3). Every paid call goes through reserve() -> provider -> settle(). The
// ledger also tracks the two whole-run stop conditions that are its business (wall clock,
// consecutive provider errors); the third stop condition -- the cap -- falls out naturally
// from reserve() refusing once committed + in-flight would exceed it.
import type { LedgerEntry } from "./types.js";
import type { Price } from "../moe-next/models.js";
import { MODELS, costUsd } from "../moe-next/models.js";

/** Component-wise max across a model's hosts ("the higher host price", §9). A small sibling of
 *  cost-model.ts's copy: ledger.ts is used on the live paid-call path and deliberately does not
 *  import the estimate module. */
export function higherHostPrice(model: keyof typeof MODELS): Price {
  // OpenRouter (the last-resort host, added 2026-10-16) is left out: the probe's cap and its pinned worst cases are
  // the Fireworks/Together prices; an OpenRouter call is metered at what OpenRouter charged (llm.ts).
  const prices = Object.entries(MODELS[model].hosts)
    .filter(([host]) => host !== "openrouter")
    .map(([, h]) => h!.price);
  return {
    in: Math.max(...prices.map((p) => p.in)),
    cached: Math.max(...prices.map((p) => p.cached)),
    out: Math.max(...prices.map((p) => p.out)),
  };
}

export const RESERVE_EXA_SEARCH_USD = 0.007; // 0.7c per attempt (§9 Ledger rules)
export const RESERVE_EXA_READ_USD_PER_URL = 0.003; // 0.3c per URL -- a 3x buffer over the ~0.1c actual (R7)

/** Model-call reservation: input = ceil(chars/3), output = maxTokens, at the higher host price,
 *  nothing cached; doubled (input 2I+M, output 2M) for a chatJSON call, which may need one
 *  repair retry (moe-next/llm.ts JSONReplyError). */
export function reserveModelUsd(
  model: keyof typeof MODELS,
  chars: number,
  maxTokens: number,
  json: boolean
): number {
  const price = higherHostPrice(model);
  const I = Math.ceil(chars / 3);
  const [inTok, outTok] = json ? [2 * I + maxTokens, 2 * maxTokens] : [I, maxTokens];
  return costUsd(price, inTok, 0, outTok);
}

export type ReserveResult =
  | { ok: true; entry: LedgerEntry }
  | { ok: false; entry: LedgerEntry; reason: string };

export type StopCheck =
  | { stop: false }
  | { stop: true; reason: "wall_clock" | "provider_errors"; detail: string };

export type LedgerOpts = {
  capUsd: number;
  wallClockMs?: number; // default 20 minutes (§7 "Stops for the whole run")
  maxConsecutiveErrors?: number; // default 3
  now?: () => number; // injectable clock, so tests never sleep for real (builder hygiene, §2.10)
};

export class Ledger {
  readonly capUsd: number;
  private readonly wallClockMs: number;
  private readonly maxConsecutiveErrors: number;
  private readonly now: () => number;
  private readonly startedAtMs: number;
  private seq = 0;
  private consecutiveErrors = 0;
  private readonly _entries: LedgerEntry[] = [];

  constructor(opts: LedgerOpts) {
    this.capUsd = opts.capUsd;
    this.wallClockMs = opts.wallClockMs ?? 20 * 60 * 1000;
    this.maxConsecutiveErrors = opts.maxConsecutiveErrors ?? 3;
    this.now = opts.now ?? Date.now;
    this.startedAtMs = this.now();
  }

  get entries(): readonly LedgerEntry[] {
    return this._entries;
  }

  /** Settled actuals + reserved-but-not-yet-settled + failed-settled-at-reserve. Never counts
   *  a refused reservation (it was never committed). */
  get committedUsd(): number {
    let sum = 0;
    for (const e of this._entries) {
      if (e.status === "settled") sum += e.actualUsd ?? 0;
      else if (e.status === "failed_settled_at_reserve") sum += e.reservedUsd;
      else if (e.status === "reserved") sum += e.reservedUsd;
    }
    return sum;
  }

  /** Reserve before every paid call (§9). Refuses -- and still logs a "refused" entry -- when
   *  committed + in-flight + this reservation would exceed the cap. */
  reserve(
    kind: LedgerEntry["kind"],
    stage: string,
    callId: string,
    reservedUsd: number
  ): ReserveResult {
    this.seq += 1;
    const wouldBe = this.committedUsd + reservedUsd;
    const at = new Date(this.now()).toISOString();
    if (wouldBe > this.capUsd) {
      const entry: LedgerEntry = {
        seq: this.seq,
        callId,
        kind,
        stage,
        reservedUsd,
        actualUsd: null,
        status: "refused",
        capUsd: this.capUsd,
        committedAfterUsd: this.committedUsd,
        at,
      };
      this._entries.push(entry);
      return {
        ok: false,
        entry,
        reason: `cap $${this.capUsd.toFixed(2)} would be exceeded ($${wouldBe.toFixed(4)})`,
      };
    }
    const entry: LedgerEntry = {
      seq: this.seq,
      callId,
      kind,
      stage,
      reservedUsd,
      actualUsd: null,
      status: "reserved",
      capUsd: this.capUsd,
      committedAfterUsd: wouldBe,
      at,
    };
    this._entries.push(entry);
    return { ok: true, entry };
  }

  private findReserved(seq: number): LedgerEntry {
    const entry = this._entries.find((e) => e.seq === seq && e.status === "reserved");
    if (!entry) throw new Error(`ledger: no reserved entry with seq ${seq}`);
    return entry;
  }

  /** Settle a reserved call at its real cost. */
  settle(seq: number, actualUsd: number): LedgerEntry {
    const entry = this.findReserved(seq);
    entry.actualUsd = actualUsd;
    entry.status = "settled";
    entry.committedAfterUsd = this.committedUsd; // recomputed: actual now counted instead of reserved
    entry.settledAt = new Date(this.now()).toISOString();
    this.recordProviderSuccess();
    return entry;
  }

  /** A call that fails with no reported cost settles at its reservation (§9). */
  settleAtReserve(seq: number): LedgerEntry {
    const entry = this.findReserved(seq);
    entry.actualUsd = entry.reservedUsd;
    entry.status = "failed_settled_at_reserve";
    entry.committedAfterUsd = this.committedUsd;
    entry.settledAt = new Date(this.now()).toISOString();
    this.recordProviderError();
    return entry;
  }

  recordProviderError(): void {
    this.consecutiveErrors += 1;
  }
  recordProviderSuccess(): void {
    this.consecutiveErrors = 0;
  }

  /** The two whole-run stop conditions that are the ledger's business (§7). The third --
   *  the cap -- is enforced per-call by reserve() itself refusing. */
  checkStop(): StopCheck {
    const elapsedMs = this.now() - this.startedAtMs;
    if (elapsedMs >= this.wallClockMs) {
      return {
        stop: true,
        reason: "wall_clock",
        detail: `${Math.round(elapsedMs / 1000)}s elapsed (limit ${Math.round(this.wallClockMs / 1000)}s)`,
      };
    }
    if (this.consecutiveErrors >= this.maxConsecutiveErrors) {
      return {
        stop: true,
        reason: "provider_errors",
        detail: `${this.consecutiveErrors} provider errors in a row (limit ${this.maxConsecutiveErrors})`,
      };
    }
    return { stop: false };
  }
}
