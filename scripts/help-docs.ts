/**
 * The docs system's commands (docs/DOCS-SYSTEM.md). The help pages in packages/shared/help are the one source; these
 * keep what is made from them in step. Run from the repository root:
 *
 *   pnpm help:readme            write the README's docs list from the pages      (--check: fail if it is stale)
 *   pnpm help:stamp <release>   stamp the pages a release ships (live-YYYY-MM-DD, or the release branch's name)
 *   pnpm help:stamp --check     fail while a page has no stamp for its text (PRs into main, .github/workflows/docs.yml)
 *   pnpm help:drift <base-ref>  the drift guard: a changed feature needs its help page (PRs into staging)
 *                               --labels a,b gives the PR's labels (`no-docs` lets it pass)
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  docsDrift,
  HELP_FILE,
  HELP_RELEASES_FILE,
  helpReadmeList,
  NO_DOCS_LABEL,
  parseHelpFeatures,
  parseHelpPage,
  parseHelpReleases,
  releaseOfBranch,
  RELEASE_NAME,
  stampHelpReleases,
  staleUpdatedDays,
  unstampedPages,
  withHelpReadmeList,
} from "../packages/shared/src/help/index.js";

const DIR = "packages/shared/help";
const README = "README.md";

function pageFiles(): { file: string; slug: string; source: string }[] {
  return readdirSync(DIR)
    .filter((f) => HELP_FILE.test(f))
    .sort()
    .map((file) => ({
      file,
      slug: HELP_FILE.exec(file)![1]!,
      source: readFileSync(join(DIR, file), "utf8"),
    }));
}

const fail = (lines: string[]): never => {
  for (const l of lines) console.error(`::error::${l}`);
  process.exit(1);
};

function readme(check: boolean): void {
  const list = helpReadmeList(
    pageFiles().map((f) => ({ file: f.file, page: parseHelpPage(f.slug, f.source) }))
  );
  const was = readFileSync(README, "utf8");
  const now = withHelpReadmeList(was, list);
  if (now === was) return console.log("README docs list is up to date. ✓");
  if (check) fail(["README.md's docs list is not the help pages'. Run `pnpm help:readme`."]);
  writeFileSync(README, now);
  console.log("README docs list written.");
}

function releasesPath(): string {
  return join(DIR, HELP_RELEASES_FILE);
}

function stamp(arg: string | undefined): void {
  const releases = parseHelpReleases(readFileSync(releasesPath(), "utf8"));
  const files = pageFiles();
  if (arg === "--check") {
    const missing = unstampedPages(files, releases);
    if (missing.length)
      fail([
        `These help pages have text no release has stamped: ${missing.join(", ")}.`,
        "On the release branch, run `pnpm help:stamp <release branch name>` and commit packages/shared/help/releases.json.",
      ]);
    return console.log("Every help page carries the release its text shipped in. ✓");
  }
  const release = arg && (RELEASE_NAME.test(arg) ? arg : releaseOfBranch(arg));
  if (!release)
    fail([`Give a release name (live-YYYY-MM-DD) or a release/live-… branch, not "${arg ?? ""}".`]);
  const next = stampHelpReleases(files, releases, release!);
  writeFileSync(releasesPath(), `${JSON.stringify(next, null, 2)}\n`);
  const changed = files.filter((f) => releases[f.slug]?.release !== next[f.slug]!.release);
  console.log(
    changed.length
      ? `Stamped ${release}: ${changed.map((f) => f.slug).join(", ")}.`
      : `Nothing new to stamp for ${release}.`
  );
}

const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

function showAt(ref: string, path: string): string | null {
  try {
    return git("show", `${ref}:${path}`);
  } catch {
    return null;
  }
}

function drift(base: string | undefined, labels: string[]): void {
  if (!base) fail(["Give the base to compare with, e.g. origin/staging."]);
  const changed = git("diff", "--name-only", "--diff-filter=ACMRD", `${base}...HEAD`)
    .split("\n")
    .filter(Boolean);
  const features = parseHelpFeatures(readFileSync(join(DIR, "features.json"), "utf8"));
  const misses = docsDrift({ changed, labels, features });
  const mergeBase = git("merge-base", base!, "HEAD").trim();
  const pages = changed
    .filter((p) => p.startsWith(`${DIR}/`) && HELP_FILE.test(p.slice(DIR.length + 1)))
    .flatMap((p) => {
      const after = showAt("HEAD", p);
      return after === null
        ? []
        : [
            {
              slug: HELP_FILE.exec(p.slice(DIR.length + 1))![1]!,
              before: showAt(mergeBase, p),
              after,
            },
          ];
    });
  const stale = staleUpdatedDays(pages);
  const errors: string[] = [];
  for (const m of misses)
    errors.push(
      `${m.feature} changed (${m.files.slice(0, 5).join(", ")}${m.files.length > 5 ? ", …" : ""}) but none of its help pages did: ${m.pages.join(", ")}. Update the page that describes the change, or add the \`${NO_DOCS_LABEL}\` label if users see no difference.`
    );
  for (const s of stale)
    errors.push(
      `The help page ${s} changed but its \`updated:\` day did not move forward. Set it to today's date.`
    );
  if (errors.length) fail(errors);
  console.log(
    labels.includes(NO_DOCS_LABEL)
      ? `Labelled ${NO_DOCS_LABEL}: no help page needed. ✓`
      : "Every changed feature has its help page changed too. ✓"
  );
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "readme") readme(rest.includes("--check"));
else if (cmd === "stamp") stamp(rest[0]);
else if (cmd === "drift") {
  const at = rest.indexOf("--labels");
  const labels =
    at >= 0
      ? (rest[at + 1] ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  drift(
    rest.find((a, i) => !a.startsWith("--") && rest[i - 1] !== "--labels"),
    labels
  );
} else fail([`Unknown command "${cmd ?? ""}": readme, stamp or drift.`]);
