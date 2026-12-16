// The Moe bench's sets, in process. A set is a TypeScript module validated at import by BenchSetSchema; this registry
// throws at import when a set repeats an id or an expectation holds a pattern that is not a valid expression, so a bad
// set fails the build's tests, never a paid run.
import { BenchSetSchema, type BenchSet } from "@simplesurface/shared";
import { z } from "zod";
import { defineJson } from "../../../moe-content/store.js";
import { coreSet } from "./core.js";
import { filesSet } from "./files.js";
import { decksSet } from "./decks.js";
import { reportSet } from "./report.js";
import { factsSet } from "./facts.js";
import { batchSet } from "./batch.js";
import { editSet } from "./edit.js";
import { imagesSet } from "./images.js";
import { chipsSet } from "./chips.js";
import { canvasSet } from "./canvas.js";
import { goldenSet } from "./golden.js";
import { decksDesignSet } from "./decks-design.js";
import { getBenchFixture } from "../fixtures/index.js";

function check(set: BenchSet): void {
  for (const c of set.cases) {
    for (const [i, turn] of c.turns.entries()) {
      const where = `${set.id}/${c.id}/turn ${i}`;
      if (turn.fileAnswers && !turn.startFile)
        throw new Error(`Bench set ${where}: fileAnswers without startFile`);
      if (turn.startOffer && !turn.startFile)
        throw new Error(`Bench set ${where}: startOffer without startFile`);
      if (turn.approveSignOff && !turn.startFile)
        throw new Error(`Bench set ${where}: approveSignOff without startFile`);
      if (turn.attach && !getBenchFixture(turn.attach))
        throw new Error(`Bench set ${where}: attach names no fixture: ${turn.attach}`);
      for (const e of turn.expect) {
        if (e.type === "mentions" || e.type === "not_mentions") {
          try {
            new RegExp(e.pattern, e.flags ?? "");
          } catch (err) {
            throw new Error(
              `Bench set ${where}: bad pattern ${JSON.stringify(e.pattern)}: ${String(err)}`
            );
          }
        }
        if (e.type === "chips" && e.notPattern !== undefined) {
          try {
            new RegExp(e.notPattern, "i");
          } catch (err) {
            throw new Error(
              `Bench set ${where}: bad chips pattern ${JSON.stringify(e.notPattern)}: ${String(err)}`
            );
          }
        }
        if (e.type === "card") {
          // `flagged` reads either kind: a new deck's rows or a change card's changes, as Start reads them (5 Nov).
          const wantsOutline = !!(e.rows || e.answers);
          const wantsChange = !!(e.changes || e.slides);
          if (e.rows?.min !== undefined && e.rows.max !== undefined && e.rows.max < e.rows.min)
            throw new Error(`Bench set ${where}: card rows max is below min`);
          if (e.kind === "change" && wantsOutline)
            throw new Error(`Bench set ${where}: card kind change with outline fields`);
          if (e.kind === "outline" && wantsChange)
            throw new Error(`Bench set ${where}: card kind outline with change fields`);
          if (wantsOutline && wantsChange)
            throw new Error(`Bench set ${where}: card mixes outline and change fields`);
        }
        if (e.type === "gap_or_cited_figure") {
          try {
            new RegExp(e.unit, "i");
          } catch (err) {
            throw new Error(
              `Bench set ${where}: bad unit ${JSON.stringify(e.unit)}: ${String(err)}`
            );
          }
        }
        if (e.type === "tool_call") {
          for (const pattern of [...Object.values(e.args ?? {}), ...(e.result ? [e.result] : [])]) {
            try {
              new RegExp(pattern, "i");
            } catch (err) {
              throw new Error(
                `Bench set ${where}: bad tool_call pattern ${JSON.stringify(pattern)}: ${String(err)}`
              );
            }
          }
          if (e.max !== undefined && e.max < (e.min ?? 1))
            throw new Error(`Bench set ${where}: tool_call max is below min`);
        }
        if (
          (e.type === "steps_include" || e.type === "steps_exclude") &&
          e.labelPattern !== undefined
        ) {
          try {
            new RegExp(e.labelPattern, "i");
          } catch (err) {
            throw new Error(
              `Bench set ${where}: bad label pattern ${JSON.stringify(e.labelPattern)}: ${String(err)}`
            );
          }
        }
      }
    }
  }
}

export function buildRegistry(sets: BenchSet[]): Map<string, BenchSet> {
  const registry = new Map<string, BenchSet>();
  for (const set of sets) {
    if (registry.has(set.id)) throw new Error(`Bench set id ${set.id} is registered twice`);
    check(set);
    registry.set(set.id, set);
  }
  return registry;
}

/**
 * Sets stored as bench content (22 Oct, the CEO: the golden conversations are edited on the bench, not only in code).
 * Each is a content-store key `rule:evalset.<setId>` holding the set as JSON; the TypeScript module is the seed (the
 * default an empty store returns). A save is checked by `STORED_SET_SCHEMA` (moe-content/contract.ts ruleSchemas), so
 * a set that does not parse never publishes. The other sets stay code (later candidates).
 */
export const STORED_SET_KEY_PREFIX = "rule:evalset.";
export const storedSetKey = (setId: string): string => `${STORED_SET_KEY_PREFIX}${setId}`;
const STORED_SETS: ReadonlyMap<string, () => unknown> = new Map([
  [goldenSet.id, defineJson<unknown>(storedSetKey(goldenSet.id), goldenSet)],
  [decksDesignSet.id, defineJson<unknown>(storedSetKey(decksDesignSet.id), decksDesignSet)],
]);
const SEEDS: ReadonlyMap<string, BenchSet> = new Map([
  [goldenSet.id, goldenSet],
  [decksDesignSet.id, decksDesignSet],
]);

/** A stored set's value as a set: the schema plus the registry's own checks, the set id held to its key. */
export function storedSetSchema(setId: string) {
  return BenchSetSchema.superRefine((set, ctx) => {
    if (set.id !== setId)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["id"],
        message: `must stay "${setId}"`,
      });
    try {
      check(set);
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: (err instanceof Error ? err.message : String(err)).replace(/^Bench set /, ""),
      });
    }
  });
}

/** Every set the bench offers, by id (a stored set as its seed: read it through getBenchSet). */
export const BENCH_SETS: ReadonlyMap<string, BenchSet> = buildRegistry([
  coreSet,
  filesSet,
  decksSet,
  reportSet,
  factsSet,
  batchSet,
  editSet,
  imagesSet,
  chipsSet,
  canvasSet,
  goldenSet,
  decksDesignSet,
]);

/**
 * One set, in the current content scope: a stored set resolves to the published value, or the admin's draft inside a
 * draft scope. A stored value that no longer parses (it passed its contract when saved, so only a schema change since
 * can do this) gives the seed.
 */
export function getBenchSet(id: string): BenchSet | undefined {
  const stored = STORED_SETS.get(id);
  if (!stored) return BENCH_SETS.get(id);
  const value = stored();
  if (value === SEEDS.get(id)) return SEEDS.get(id);
  const parsed = storedSetSchema(id).safeParse(value);
  return parsed.success ? parsed.data : SEEDS.get(id);
}

/** True when the set is stored as bench content (editable on the bench). */
const isStoredSet = (id: string): boolean => STORED_SETS.has(id);

/** The sets as the list route shows them: no expectations, just what a picker needs. */
export function listBenchSets(): {
  id: string;
  version: number;
  title: string;
  cases: number;
  turns: number;
  /** The content key that holds the set, when it is edited on the bench. */
  contentKey?: string;
}[] {
  return [...BENCH_SETS.keys()]
    .map((id) => getBenchSet(id)!)
    .map((s) => ({
      id: s.id,
      version: s.version,
      title: s.title,
      cases: s.cases.length,
      turns: s.cases.reduce((n, c) => n + c.turns.length, 0),
      ...(isStoredSet(s.id) ? { contentKey: storedSetKey(s.id) } : {}),
    }));
}
