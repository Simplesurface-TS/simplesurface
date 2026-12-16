// P1: load a plan by id (PROBE-0-BRIEF-2026-09-24.md §7 "P1. Load plan"; ids since 2026-09-25).
// In: data/<id>.plan.json and data/<id>.registry.json (section-a is the default). Out: Plan.
// No answer key is imported here or anywhere outside dry/ -- dry/answer-key.json is read only by
// dry/wire.ts (§7, §12 step 0/1).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FieldDefinition, Plan } from "./types.js";
import { checkSourceGroups, type SourceEntry } from "./sources.js";
import { fiscalYearLabel, type LangId } from "./lang.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLAN_PATH = join(HERE, "data", "section-a.plan.json");
const REGISTRY_PATH = join(HERE, "data", "section-a.registry.json");

/** A concept's component (cost_share's "fibre"): its own cue words tell a target's fields apart
 *  (IDENT). `residual` marks the "everything else" component: a table row labelled with one of
 *  `rowLabels`, or a bare "other(s)" used as a list item (lang.ts), also states it. */
export type ComponentEntry = { cueWords: string[]; residual?: { rowLabels: string[] } };
export type ConceptEntry = {
  cueWords: string[];
  confusables: string[];
  /** Other products: in the number's sentence or column header, the value is not this concept's. */
  otherProducts?: string[];
  /** This concept's own product: named in the number's own clause, other products elsewhere in
   *  the sentence do not count against it (substring, case-insensitive). */
  ownProduct?: string[];
  components?: Record<string, ComponentEntry>;
};
/** How a field's unit is checked (check.ts checkUnit), by kind:
 *  - percent/price: `accept` token -> 1 (percent) or the per-unit it prices ("MWh");
 *  - mass: `accept` token -> factor in one common base (t = 1, kt = 1000); `shortTons` words are
 *    refused on a US page and otherwise read as `readAs`; a bound scale word multiplies a
 *    `scalable` token ("192 million tons");
 *  - amount: a currency amount; the token is a scale word (lang.ts + registry.scaleWords) and
 *    `scale` is the field's own ("bn" for "EUR bn"); the currency is its own dimension.
 *  `refuse` names tokens recognised but never accepted, with the reason; `otherwise` is the reason
 *  for any other token. Reasons may use {token} and {canonical}. */
export type UnitFamily = {
  kind: "percent" | "mass" | "price" | "amount";
  for: string[];
  accept?: Record<string, number | string>;
  refuse?: Record<string, string>;
  otherwise: string;
  shortTons?: { words: string[]; readAs: string; reason: string };
  scalable?: string[];
  scalablePrefixes?: string[];
  scale?: string;
};

export type Registry = {
  /** The languages this topic's sources are read in (lang.ts packs; "en-in": Indian English). */
  languages: LangId[];
  regions: Record<string, string[]>;
  otherRegions: string[];
  concepts: Record<string, ConceptEntry>;
  /** Plain words for a field's concept on the audit page ("containerboard demand"). */
  conceptPhrases?: Record<string, string>;
  units: Record<string, UnitFamily>;
  /** A unit word whose casing decides the unit ("Mt" megatonnes vs "MT" metric tonnes): the word
   *  in one of `forms` binds as written; any other casing binds as unclear and is refused. */
  unitCase?: Record<string, { forms: string[]; reason: string }>;
  scaleWords: Record<string, number>;
  currencies: Record<string, string[]>;
  /** Topic sign words, added to the language's sign verbs ("déficit" for a trade balance). */
  signWords?: { up?: string[]; down?: string[] };
  /** Clause patterns (regex source) that make every number in the clause a share. */
  measurePatterns?: { shareInClause?: string[] };
  usPageRule: { hostSuffixes: string[]; textMarkers: string[] };
  sourceTiers: Record<string, { label: string; hostPatterns: string[] }>;
  /** This topic's own additions to data/sources.json's trust groups (sources.ts): domains the
   *  global list does not name, e.g. section B's LEEM and EFPIA. Never a domain already listed. */
  sourceGroups?: SourceEntry[];
  queryTemplates: Record<string, { A: string; B: string }>;
  knownUrls: string[];
};

/** Keys the plan must never carry (dropped from the fixture per brief §5). */
const FORBIDDEN_FIELD_KEYS = ["value", "evidencePlan", "passagePlan", "provenance"] as const;

export function loadPlan(planPath: string = PLAN_PATH): Plan {
  const raw = JSON.parse(readFileSync(planPath, "utf8")) as Plan;
  for (const field of raw.fields) {
    if (field.granularity === "fiscal_year" && !fiscalYearLabel(field.period)) {
      throw new Error(
        `plan field ${field.id}: fiscal_year period '${field.period}' is not one fiscal year (e.g. FY2025)`
      );
    }
    for (const key of FORBIDDEN_FIELD_KEYS) {
      if (key in (field as unknown as Record<string, unknown>)) {
        throw new Error(`plan field ${field.id} carries a forbidden key: ${key}`);
      }
    }
  }
  resolveDefinitions(raw, planPath);
  return raw;
}

const isPhrase = (x: unknown): x is string => typeof x === "string" && x.trim().length > 0;
function isDefinition(d: Partial<FieldDefinition> | undefined): d is FieldDefinition {
  return (
    isPhrase(d?.definition) &&
    Array.isArray(d.notThis) &&
    d.notThis.length > 0 &&
    d.notThis.every(isPhrase)
  );
}

/** Every field gets its definition and notThis: its own, else definitions["concept:measure"], else
 *  definitions["concept"]. A field left without both, or a definitions key no field uses, refuses
 *  the plan -- the meaning check (labeller.ts) never runs on a field with no definition. */
function resolveDefinitions(plan: Plan, planPath: string): void {
  const shared = plan.definitions ?? {};
  const used = new Set<string>();
  for (const field of plan.fields) {
    const own = field as Partial<FieldDefinition>;
    const key = [`${field.concept}:${field.measure}`, field.concept].find((k) => k in shared);
    const def =
      own.definition !== undefined || own.notThis !== undefined
        ? own
        : key
          ? shared[key]
          : undefined;
    if (!isDefinition(def)) {
      throw new Error(
        `${planPath}: plan field ${field.id} needs a definition sentence and notThis phrases (its own, or definitions["${field.concept}:${field.measure}"] or definitions["${field.concept}"])`
      );
    }
    if (def !== own && key) used.add(key);
    field.definition = def.definition;
    field.notThis = def.notThis;
  }
  const unused = Object.keys(shared).filter((k) => !used.has(k));
  if (unused.length)
    throw new Error(`${planPath}: definitions no field uses: ${unused.join(", ")}`);
}

/** The plan every command runs when none is named (`--plan <id>`). */
export const DEFAULT_PLAN_ID = "section-a";
const DATA_DIR = join(HERE, "data");

/** The ids with a plan and a registry in data/ ("section-a", "section-b"). */
export function knownPlanIds(): string[] {
  return readdirSync(DATA_DIR)
    .filter((f) => f.endsWith(".plan.json"))
    .map((f) => f.slice(0, -".plan.json".length))
    .filter((id) => existsSync(join(DATA_DIR, `${id}.registry.json`)))
    .sort();
}

/** knownPlanIds() with each plan's own short title (e.g. "Containerboard market"), for a caller
 *  outside the CLI (the app's plan picker, §2.5 "The seam") that wants a name to show, not just
 *  an id. A plain JSON.parse of the plan file -- no need for loadPlan()'s full definitions pass
 *  just to read one field. */
export function listPlans(): { id: string; title: string }[] {
  return knownPlanIds().map((id) => {
    const raw = JSON.parse(readFileSync(join(DATA_DIR, `${id}.plan.json`), "utf8")) as Plan;
    return { id, title: raw.title };
  });
}

function planFile(id: string, kind: "plan" | "registry"): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || !knownPlanIds().includes(id)) {
    throw new Error(`unknown plan '${id}': data/ has ${knownPlanIds().join(", ")}`);
  }
  return join(DATA_DIR, `${id}.${kind}.json`);
}

export function loadPlanById(id: string = DEFAULT_PLAN_ID): Plan {
  return loadPlan(planFile(id, "plan"));
}

export function loadRegistryById(id: string = DEFAULT_PLAN_ID): Registry {
  return loadRegistry(planFile(id, "registry"));
}

const LANGUAGES = ["en", "fr", "en-in"];
const UNIT_KINDS = ["percent", "mass", "price", "amount"];

export function loadRegistry(registryPath: string = REGISTRY_PATH): Registry {
  const registry = JSON.parse(readFileSync(registryPath, "utf8")) as Registry;
  // Shape errors that would otherwise surface as a silent "no unit" or "no cue" mid-run.
  if (
    !Array.isArray(registry.languages) ||
    !registry.languages.length ||
    registry.languages.some((l) => !LANGUAGES.includes(l))
  ) {
    throw new Error(`${registryPath}: languages must list some of ${LANGUAGES.join(", ")}`);
  }
  for (const [name, family] of Object.entries(registry.units ?? {})) {
    if (
      !UNIT_KINDS.includes(family.kind) ||
      !Array.isArray(family.for) ||
      typeof family.otherwise !== "string"
    ) {
      throw new Error(
        `${registryPath}: unit family '${name}' needs kind (${UNIT_KINDS.join("/")}), for[] and otherwise`
      );
    }
    if (family.kind === "amount" && !family.scale)
      throw new Error(`${registryPath}: amount family '${name}' needs its scale`);
  }
  checkSourceGroups(registry);
  return registry;
}

/** The plan a run folder was run with: `--plan` if given (refused when the run recorded another),
 *  else the plan results.json recorded, else the default (runs from before plans had ids). */
export function planIdForRun(runDir: string, flag?: string | null): string {
  const resultsPath = join(runDir, "results.json");
  const recorded = existsSync(resultsPath)
    ? (JSON.parse(readFileSync(resultsPath, "utf8")) as { planId?: string }).planId
    : undefined;
  if (flag && recorded && flag !== recorded)
    throw new Error(`--plan ${flag} refused: ${runDir} was run with plan ${recorded}`);
  return flag ?? recorded ?? DEFAULT_PLAN_ID;
}

export { PLAN_PATH, REGISTRY_PATH };
