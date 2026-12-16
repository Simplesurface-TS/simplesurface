/**
 * The bench's read-only code view (NEEDS API 4): the source of a registry code slot, as the deployed build has it.
 *
 * - Only paths a `kind: "code"` slot of MOE_NODES names are served (`codeViewPaths`): never an arbitrary file.
 * - Production reads `dist/moe-code-view.json`, which the build writes (scripts/bundle-code-view.mjs) from the same tree
 *   it compiles, so the code shown is the code running. No network, no repo in the image.
 * - Elsewhere (local dev runs the source, unbuilt) it reads the working tree, the same allowlist applying, and says so.
 * - The commit is COMMIT_SHA (injected at deploy, the image's tag), else the one the bundle recorded, else null.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MOE_NODES, type MoeCodeViewResponse } from "@simplesurface/shared";

/** The most lines one response carries (the longest code slot file is about 3,500). */
export const CODE_VIEW_MAX_LINES = 6_000;

const here = path.dirname(fileURLToPath(import.meta.url));
// here = apps/api/src/lib (dev) or <app>/dist/lib (prod): the api package root is two up.
const apiDir = path.resolve(here, "..", "..");
const repoRoot = path.resolve(apiDir, "..", "..");

let allowed: ReadonlySet<string> | null = null;
/** Every path a registry code slot names: the only files the view serves. */
export function codeViewPaths(): ReadonlySet<string> {
  allowed ??= new Set(
    MOE_NODES.flatMap((n) => n.slots.filter((s) => s.kind === "code").map((s) => s.path))
  );
  return allowed;
}

type Bundle = { commit: string | null; files: Record<string, string> };
let bundle: Bundle | null | undefined;

function readBundle(file = path.join(apiDir, "dist", "moe-code-view.json")): Bundle | null {
  if (bundle) return bundle;
  try {
    const b = JSON.parse(fs.readFileSync(file, "utf8")) as Bundle;
    bundle = b && typeof b.files === "object" ? b : undefined;
  } catch {
    // Not cached: a failed read (a transient error, the file not there yet) is tried again on the next request.
    bundle = undefined;
  }
  return bundle ?? null;
}

/** Tests only: forget the cached bundle, or set one. */
export function __setCodeViewBundleForTests(b: Bundle | null | undefined): void {
  bundle = b;
}

export type CodeViewSource = {
  text: string;
  source: "bundle" | "working-tree";
  commit: string | null;
};

/** The text of an allowed `p`: the bundle in production; the working tree elsewhere. Null when it has none. */
export function codeViewSource(
  p: string,
  env: { production?: boolean; commit?: string | null } = {}
): CodeViewSource | null {
  if (!codeViewPaths().has(p)) return null;
  const production = env.production ?? process.env.NODE_ENV === "production";
  const commitEnv = env.commit !== undefined ? env.commit : process.env.COMMIT_SHA || null;
  if (!production) {
    // The working tree: the path is an exact registry path, joined to the repo root (no "..": the allowlist holds
    // only literal repo paths, checked by the registry test).
    const abs = path.join(repoRoot, p);
    if (abs.startsWith(repoRoot + path.sep) && fs.existsSync(abs))
      return { text: fs.readFileSync(abs, "utf8"), source: "working-tree", commit: commitEnv };
  }
  const b = readBundle();
  const text = b?.files[p];
  if (typeof text !== "string") return null;
  return { text, source: "bundle", commit: commitEnv ?? b!.commit ?? null };
}

/** Lines `from`..`to` (1-based, inclusive, clamped) of a source, at most CODE_VIEW_MAX_LINES. */
export function sliceCode(
  p: string,
  src: CodeViewSource,
  from?: number,
  to?: number
): MoeCodeViewResponse {
  const all = src.text.split(/\r?\n/);
  const total = all.length;
  const start = Math.min(Math.max(1, from ?? 1), total);
  const end = Math.min(total, Math.max(start, to ?? total), start + CODE_VIEW_MAX_LINES - 1);
  return {
    path: p,
    commit: src.commit,
    source: src.source,
    total,
    from: start,
    to: end,
    lines: all.slice(start - 1, end),
  };
}
