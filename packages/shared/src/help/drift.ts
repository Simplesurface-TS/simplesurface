/**
 * The docs drift guard (docs system, 23 Nov; docs/DOCS-SYSTEM.md): a PR into `staging` that changes a user-facing
 * feature must change the help page about it, or carry the `no-docs` label. Which folders are which feature, and which
 * pages cover it, is packages/shared/help/features.json. Run by scripts/help-docs.ts `drift` (`pnpm help:drift`), as a
 * builder and reviewer gate on PRs into `staging`.
 *
 * Two rules:
 *   1. A feature's folder changed (any file but a test) → one of that feature's pages changed too.
 *   2. A help page changed → its `updated:` day changed too, to a later day (the /docs stamp and the sitemap read it).
 */

/** The label that lets a PR change a feature without a help page: a refactor, a fix the pages don't describe. */
export const NO_DOCS_LABEL = "no-docs";

export type HelpFeature = { name: string; paths: readonly string[]; pages: readonly string[] };

/** features.json's text to its features; refuses a feature without a name, a path or a page. */
export function parseHelpFeatures(json: string): HelpFeature[] {
  const raw = JSON.parse(json) as { features?: unknown };
  if (!Array.isArray(raw.features)) throw new Error("features.json: no features list");
  return raw.features.map((f: Record<string, unknown>, i) => {
    const ok = (v: unknown): v is string[] =>
      Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && x.length > 0);
    if (typeof f.name !== "string" || !ok(f.paths) || !ok(f.pages))
      throw new Error(`features.json: feature ${i} needs a name, paths and pages`);
    return { name: f.name, paths: f.paths, pages: f.pages };
  });
}

/** A test, a story or a fixture: changing it changes no feature. */
export function isTestPath(path: string): boolean {
  return (
    /(^|\/)(__tests__|__mocks__|__fixtures__|e2e)\//.test(path) ||
    /\.(test|spec|stories)\.[cm]?[jt]sx?$/.test(path)
  );
}

/** A help page's file under packages/shared/help to its slug; null for any other path. */
export function helpSlugOfPath(path: string): string | null {
  return /^packages\/shared\/help\/\d+-([a-z0-9-]+)\.md$/.exec(path)?.[1] ?? null;
}

export type DriftMiss = { feature: string; files: string[]; pages: readonly string[] };

/**
 * The features a PR changed without changing a page about them. Empty when every changed feature has one of its pages
 * changed, or the PR carries the `no-docs` label.
 */
export function docsDrift(input: {
  changed: readonly string[];
  labels: readonly string[];
  features: readonly HelpFeature[];
}): DriftMiss[] {
  if (input.labels.includes(NO_DOCS_LABEL)) return [];
  const pagesChanged = new Set(
    input.changed.map(helpSlugOfPath).filter((s): s is string => s !== null)
  );
  const code = input.changed.filter((p) => !isTestPath(p));
  const misses: DriftMiss[] = [];
  for (const f of input.features) {
    const files = code.filter((p) => f.paths.some((prefix) => p.startsWith(prefix)));
    if (files.length && !f.pages.some((s) => pagesChanged.has(s)))
      misses.push({ feature: f.name, files, pages: f.pages });
  }
  return misses;
}

/** A page's `updated:` day, or null. */
function updatedOf(source: string): string | null {
  return /^updated:\s*(\d{4}-\d{2}-\d{2})\s*$/m.exec(source)?.[1] ?? null;
}

/**
 * Pages whose text changed while their `updated:` day did not move forward. `before` is null for a new page, which
 * only needs a day.
 */
export function staleUpdatedDays(
  pages: readonly { slug: string; before: string | null; after: string }[]
): string[] {
  return pages
    .filter(({ before, after }) => {
      if (before === after) return false;
      const now = updatedOf(after);
      if (!now) return true;
      if (before === null) return false;
      const was = updatedOf(before);
      return was !== null && now <= was;
    })
    .map((p) => p.slug);
}
