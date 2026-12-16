// Source trust groups (CEO ruling 2026-09-25, "Source trust and suggested methods"). Our customers
// are research firms like Ken Research, so a report seller's number is never taken at face value:
// every accepted value carries the group of the page it came from, a seller's value is flagged for
// a suggested method (needsMethod), and where accepted candidates compete the best group wins
// (rank.ts, series.ts). The global list is data/sources.json; a topic's registry may add domains of
// its own (Registry.sourceGroups, e.g. section B's LEEM and EFPIA), never re-list a global one.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type SourceGroup = "official" | "trusted" | "unknown" | "seller";
export type SourceEntry = { domain: string; group: SourceGroup; note: string };

/** Best first: when accepted candidates compete for one field, an earlier group wins. "unknown"
 *  (news, blogs, anything unlisted) sits between trusted analysts and report sellers. */
export const GROUP_ORDER: readonly SourceGroup[] = ["official", "trusted", "unknown", "seller"];

/** The review page's plain words for each group. */
export const GROUP_WORDS: Record<SourceGroup, string> = {
  official: "Official source",
  trusted: "Trusted analyst",
  unknown: "Other source",
  seller: "Report seller: estimate, needs a check",
};

export function groupRank(group: SourceGroup): number {
  return GROUP_ORDER.indexOf(group);
}

const SOURCES_PATH = join(dirname(fileURLToPath(import.meta.url)), "data", "sources.json");
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;

/** Shape errors that would otherwise surface as a silent "unknown" mid-run. */
function validated(entries: unknown, where: string): SourceEntry[] {
  if (!Array.isArray(entries)) throw new Error(`${where}: sources must be a list`);
  const seen = new Set<string>();
  for (const e of entries as SourceEntry[]) {
    if (typeof e?.domain !== "string" || !DOMAIN.test(e.domain))
      throw new Error(`${where}: '${e?.domain}' is not a bare lowercase domain`);
    if (!GROUP_ORDER.includes(e.group))
      throw new Error(
        `${where}: ${e.domain} has group '${e.group}', not one of ${GROUP_ORDER.join(", ")}`
      );
    if (typeof e.note !== "string" || !e.note.trim())
      throw new Error(`${where}: ${e.domain} needs a note saying why`);
    if (seen.has(e.domain)) throw new Error(`${where}: ${e.domain} is listed twice`);
    seen.add(e.domain);
  }
  return entries as SourceEntry[];
}

let globalList: SourceEntry[] | null = null;
/** data/sources.json's entries, read and checked once. */
export function globalSources(): SourceEntry[] {
  globalList ??= validated(
    (JSON.parse(readFileSync(SOURCES_PATH, "utf8")) as { sources?: unknown }).sources,
    "data/sources.json"
  );
  return globalList;
}

/** What a lookup needs from a registry: its own additions, if any. */
export type GroupSource = { sourceGroups?: readonly SourceEntry[] };

const NO_ADDITIONS: GroupSource = {};
const tables = new WeakMap<GroupSource, Map<string, SourceGroup>>();
function tableFor(registry: GroupSource): Map<string, SourceGroup> {
  const hit = tables.get(registry);
  if (hit) return hit;
  const table = new Map(globalSources().map((e) => [e.domain, e.group]));
  for (const e of validated(registry.sourceGroups ?? [], "registry sourceGroups")) {
    if (table.has(e.domain))
      throw new Error(
        `registry sourceGroups: ${e.domain} is already in data/sources.json -- a topic adds domains, it never re-lists one`
      );
    table.set(e.domain, e.group);
  }
  tables.set(registry, table);
  return table;
}

/** Checks a registry's additions against the global list up front (plan.ts loadRegistry), so a bad
 *  entry stops the run before any paid call instead of at the first ranking. */
export function checkSourceGroups(registry: GroupSource): void {
  tableFor(registry);
}

/** The group of a page's host: its most specific listed domain, matched on whole labels -- the host
 *  itself, then each parent domain ("www.kenresearch.com" -> "kenresearch.com"; "comtrade.un.org"
 *  -> "un.org"; "www.census.gov" -> "gov"), so every subdomain of a listed domain is covered and
 *  "notkenresearch.com" is not. "unknown" when nothing is listed. */
export function groupForHost(host: string, registry: GroupSource = NO_ADDITIONS): SourceGroup {
  const table = tableFor(registry);
  let rest = host.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  for (;;) {
    const group = table.get(rest);
    if (group) return group;
    const dot = rest.indexOf(".");
    if (dot < 0) return "unknown";
    rest = rest.slice(dot + 1);
  }
}

/** groupForHost for a full URL ("unknown" when it does not parse). */
export function groupForUrl(url: string, registry: GroupSource = NO_ADDITIONS): SourceGroup {
  try {
    return groupForHost(new URL(url).hostname, registry);
  } catch {
    return "unknown";
  }
}
