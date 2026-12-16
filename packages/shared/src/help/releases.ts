/**
 * The release a help page's text shipped to live in (docs system, 23 Nov). Live is built from `main`, and every push
 * to `main` comes from a release branch, `release/live-YYYY-MM-DD`. When a release is cut, `pnpm help:stamp` records
 * in packages/shared/help/releases.json, for each page whose text changed since its last stamp, the release's name and
 * a hash of the file. The /docs page shows the release while the file still has that hash; a page edited since (on
 * staging, before the next release) has none yet.
 *
 * A check on every PR into `main` (scripts/help-docs.ts `stamp --check`, .github/workflows/docs.yml) fails while a
 * page's hash differs from its stamp, so live never shows a page without the release it shipped in.
 */

/** The stamps' file, beside the pages. */
export const HELP_RELEASES_FILE = "releases.json";

/** A release's name from its branch: `release/live-2026-11-23` → `live-2026-11-23`. Null for any other branch. */
export function releaseOfBranch(branch: string): string | null {
  const m = /^(?:refs\/heads\/)?release\/(live-\d{4}-\d{2}-\d{2}(?:-[a-z0-9]+)?)$/.exec(
    branch.trim()
  );
  return m ? m[1]! : null;
}

/** A release name is `live-YYYY-MM-DD`, with an optional `-<suffix>` for a second release the same day. */
export const RELEASE_NAME = /^live-(\d{4}-\d{2}-\d{2})(?:-[a-z0-9]+)?$/;

/** The day a release is named for, `YYYY-MM-DD`. */
export function releaseDay(release: string): string | null {
  return RELEASE_NAME.exec(release)?.[1] ?? null;
}

/**
 * A page file's hash: FNV-1a (32 bits, hex) of its text with line endings made `\n` and its `updated:` line left out
 * (moving the day is not new text). Not for security: it only tells whether a page is the text that was stamped.
 */
export function helpSourceHash(source: string): string {
  const text = source.replace(/\r\n?/g, "\n").replace(/^updated:[^\n]*\n/m, "");
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export type HelpStamp = { release: string; hash: string };
export type HelpReleases = Readonly<Record<string, HelpStamp>>;

/** releases.json's text to stamps; an entry without a release name or a hash is passed over. */
export function parseHelpReleases(json: string): HelpReleases {
  const raw = JSON.parse(json) as Record<string, unknown>;
  const out: Record<string, HelpStamp> = {};
  for (const [slug, v] of Object.entries(raw)) {
    if (slug.startsWith("$") || !v || typeof v !== "object") continue;
    const { release, hash } = v as Record<string, unknown>;
    if (typeof release === "string" && RELEASE_NAME.test(release) && typeof hash === "string")
      out[slug] = { release, hash };
  }
  return out;
}

/** The release a page shipped in: its stamp's, while its file is the text stamped; else null. */
export function helpReleaseOf(slug: string, source: string, releases: HelpReleases): string | null {
  const s = releases[slug];
  return s && s.hash === helpSourceHash(source) ? s.release : null;
}

/** Pages whose file is not the text stamped (new, or changed since): what a release still has to stamp. */
export function unstampedPages(
  files: readonly { slug: string; source: string }[],
  releases: HelpReleases
): string[] {
  return files.filter((f) => helpReleaseOf(f.slug, f.source, releases) === null).map((f) => f.slug);
}

/**
 * The stamps after a release: each unstamped page gets `release` and its hash, the rest keep theirs, and a page no
 * longer in the folder loses its stamp. Keys in file order, so the file's diff is one line per page that shipped.
 */
export function stampHelpReleases(
  files: readonly { slug: string; source: string }[],
  releases: HelpReleases,
  release: string
): Record<string, HelpStamp> {
  if (!RELEASE_NAME.test(release))
    throw new Error(`"${release}" is not a release name (live-YYYY-MM-DD)`);
  const out: Record<string, HelpStamp> = {};
  for (const f of files)
    out[f.slug] =
      helpReleaseOf(f.slug, f.source, releases) !== null
        ? releases[f.slug]!
        : { release, hash: helpSourceHash(f.source) };
  return out;
}
