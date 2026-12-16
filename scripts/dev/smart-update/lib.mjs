/**
 * Shared bits for the smart-update local test scripts (seed.mjs, measure.mjs, large-doc.mjs).
 *
 * Nothing here prints a password or a connection string.
 *
 * The scripts import the BUILT simpledoc package (packages/simpledoc/dist), the same code the API
 * runs. Build it once in the checkout you run from:
 *   pnpm --filter @simplesurface/shared build && pnpm --filter @simplesurface/simpledoc build
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, "..", "..", "..");
export const FIXTURE_DIR = path.join(
  ROOT,
  "apps",
  "api",
  "src",
  "moe-next",
  "update",
  "__fixtures__"
);

/** Titles the seeded documents get in the sidebar. seed.mjs finds its own documents by these. */
export const TITLES = {
  small: "[SU test] Sourcing Market Intelligence Report for Inference (AI) 2027–2031",
  large: "[SU test] Sourcing Market Intelligence Report, 200 pages",
  suggestions: "[SU test] Suggestions sandbox",
};

export function readFixture(name) {
  return fs.readFileSync(path.join(FIXTURE_DIR, name), "utf8");
}

/** The small working doc (~6,000 words, synthetic). */
export const loadWorkingDoc = () => readFixture("working-doc.md");

/** The follow-up Moe answer: { question, markdown, sources[], expect }. */
export function loadAnswer() {
  const meta = JSON.parse(readFixture("moe-answer.json"));
  return { ...meta, markdown: readFixture(meta.markdownFile) };
}

/**
 * Where the built packages live: this checkout, or another one with SU_PACKAGES_ROOT=<path> (for
 * example the checkout the local app runs from). Only read, never written.
 */
export const PACKAGES_ROOT = process.env.SU_PACKAGES_ROOT
  ? path.resolve(process.env.SU_PACKAGES_ROOT)
  : ROOT;

/** The built simpledoc package, or a one-line explanation of how to build it. */
export async function loadSimpledoc() {
  const entry = path.join(PACKAGES_ROOT, "packages", "simpledoc", "dist", "index.js");
  if (!fs.existsSync(entry)) {
    throw new Error(
      `${entry} is missing. Run: ` +
        "pnpm --filter @simplesurface/shared build && pnpm --filter @simplesurface/simpledoc build"
    );
  }
  return import(pathToFileURL(entry).href);
}

/** Markdown -> a stored-style doc (ids assigned, as every write path does). */
export function storedDoc(simpledoc, markdown) {
  const json = simpledoc.markdownToDoc(markdown);
  simpledoc.ensureIdsJSON(json.content ?? []);
  return json;
}

/** `--name value` / `--flag` parsing, nothing fancy. */
export function parseArgs(argv, flags = []) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      out._.push(a);
      continue;
    }
    const key = a.slice(2);
    if (flags.includes(key)) out[key] = true;
    else out[key] = argv[++i];
  }
  return out;
}

export const words = (s) => s.match(/\S+/g)?.length ?? 0;
