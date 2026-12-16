// Free-form mode, slice 1B: one section brief from a template plan (probe0/data/<id>.plan.json),
// in the shape slice 1A wrote its recorded requests by hand (services/research-loop/fixtures/
// *.request.json): the plan's title, its fields as "must include" lines grouped by what they
// measure (periods listed after a colon), and region / period / currency hints read off the
// fields. The plan decides what the section must cover; the research loop decides how to write it.
import type { Registry } from "../probe0/plan.js";
import type { Plan, PlanField } from "../probe0/types.js";
import type { SectionRequest } from "./section.js";

/** Words a written section may run to. 1A's recorded runs asked for 900 and wrote 693 and 932. */
export const SECTION_MAX_WORDS = 900;
/** Tables the brief asks for: the plan's largest exhibits, at most this many. */
const MAX_TABLES = 2;
const TABLE_MIN_FIELDS = 5;

/** "India electric two-wheeler market · Sales volume (units) · FY2022" -> head and tail. */
function splitLabel(label: string): { head: string; tail: string | null } {
  const parts = label.split(" · ");
  if (parts.length < 2) return { head: label, tail: null };
  return { head: parts.slice(0, -1).join(" · "), tail: parts[parts.length - 1]! };
}

/** Fields that measure the same thing, their periods (or other last parts) after a colon, in plan
 *  order: "India electric two-wheeler market · Sales volume (units): FY2022, FY2023, FY2024". */
export function mustIncludeLines(fields: readonly PlanField[]): string[] {
  const groups = new Map<string, string[]>();
  for (const f of fields) {
    const { head, tail } = splitLabel(f.label);
    const tails = groups.get(head) ?? [];
    if (tail && !tails.includes(tail)) tails.push(tail);
    groups.set(head, tails);
  }
  return [...groups].map(([head, tails]) => (tails.length ? `${head}: ${tails.join(", ")}` : head));
}

/** An exhibit's subject: its fields' first label part ("OEM shares of E2W sales"). */
function subjectOf(fields: readonly PlanField[]): string {
  return fields[0]!.label.split(" · ")[0]!;
}

const titleCase = (key: string) =>
  key
    .split(/[_\s]+/)
    .map((w) => (w.length <= 2 ? w.toUpperCase() : w[0]!.toUpperCase() + w.slice(1)))
    .join(" ");

function regionHint(fields: readonly PlanField[], registry?: Registry): string | undefined {
  const keys = [...new Set(fields.map((f) => f.region))];
  if (!keys.length) return undefined;
  return keys.map((k) => registry?.regions[k]?.[0] ?? titleCase(k)).join(", ");
}

/** "FY2022 to FY2026; 2019 to 2025": one range per kind of period the plan uses. */
export function periodHint(fields: readonly PlanField[]): string | undefined {
  const kinds: { test: RegExp; key: (p: string) => number; found: string[] }[] = [
    { test: /^FY\d{4}$/, key: (p) => Number(p.slice(2)), found: [] },
    { test: /^\d{4}$/, key: Number, found: [] },
    { test: /^Q[1-4] \d{4}$/, key: (p) => Number(p.slice(3)) * 10 + Number(p[1]), found: [] },
  ];
  const other: string[] = [];
  for (const p of new Set(fields.map((f) => f.period.trim()))) {
    const kind = kinds.find((k) => k.test.test(p));
    if (kind) kind.found.push(p);
    else if (other.length < 3) other.push(p);
  }
  const ranges = kinds
    .filter((k) => k.found.length)
    .map((k) => {
      const sorted = [...k.found].sort((a, b) => k.key(a) - k.key(b));
      const [first, last] = [sorted[0]!, sorted[sorted.length - 1]!];
      return first === last ? first : `${first} to ${last}`;
    });
  const all = [...ranges, ...other];
  return all.length ? all.join("; ") : undefined;
}

function currencyHint(fields: readonly PlanField[]): string | undefined {
  const codes = [...new Set(fields.flatMap((f) => f.currencies))];
  return codes.length ? codes.join(", ") : undefined;
}

/** The section request for a plan: one section covering every field the plan names. */
export function sectionRequestFromPlan(plan: Plan, registry?: Registry): SectionRequest {
  const byExhibit = plan.exhibits
    .map((id) => plan.fields.filter((f) => f.exhibitId === id))
    .filter((fs) => fs.length > 0);
  const subjects = [...new Set(byExhibit.map(subjectOf))];
  const sectionTitle = titleCase(plan.section);
  const fiscal = plan.fields.some((f) => /^FY\d{4}$/.test(f.period));
  const brief = [
    `A report on ${plan.title} for business readers.`,
    `This section, ${sectionTitle}, covers: ${subjects.join("; ")}.`,
    fiscal ? "Periods written FY2025 are fiscal years, as this market's sources count them." : "",
  ]
    .filter(Boolean)
    .join(" ");
  const tables = [...byExhibit]
    .filter((fs) => fs.length >= TABLE_MIN_FIELDS)
    .sort((a, b) => b.length - a.length)
    .slice(0, MAX_TABLES)
    .map(subjectOf);
  const region = regionHint(plan.fields, registry);
  const period = periodHint(plan.fields);
  const currency = currencyHint(plan.fields);
  return {
    brief,
    section_title: sectionTitle,
    section_spec: {
      covers: subjects.join("; "),
      tables_wanted: tables,
      must_include: mustIncludeLines(plan.fields),
    },
    report_title: plan.title,
    ...(region ? { region } : {}),
    ...(period ? { period } : {}),
    ...(currency ? { currency } : {}),
    max_words: SECTION_MAX_WORDS,
    include_pages: true,
  };
}
