/**
 * PPTX master/theme normalisation for OnlyOffice Document Server output.
 *
 * DS's PresentationML writer never emits a valid dedicated theme part
 * for the notes master, so PowerPoint refuses EVERY .pptx it produces
 * with "Sorry, PowerPoint can't read <file>". Two variants of the same
 * bug, both observed against live DS builds (2026-08-26):
 *
 *   DS 8.3.0.94  — `ppt/notesMasters/_rels/notesMaster1.xml.rels`
 *                  targets `../theme/theme2.xml`, a part DS never
 *                  writes into the package. Dangling relationship.
 *
 *   DS 9.4.0.129 — the same rels targets `../theme/theme1.xml`, i.e.
 *                  the SLIDE master's own theme. Shared, not dedicated.
 *
 * PowerPoint's invariant is one distinct, present theme part per
 * master. Real PowerPoint files always satisfy it (a plain deck has
 * slideMaster1 -> theme1, notesMaster1 -> theme2; a 9-master deck has
 * eleven themes, one each for its slide masters plus the notes and
 * handout masters). Nothing else in DS's package is wrong — the ZIP
 * container, content types, relationship graph and XML are all clean,
 * which is why this reads as "corrupt" only to PowerPoint and looks
 * fine in DS, LibreOffice and every structural validator.
 *
 * Fixing here — the DS save callback — rather than on the download
 * path is deliberate:
 *
 *   - The save callback is the ONE place DS bytes enter our storage.
 *     The read side has four separate exits (`streamDocumentBytes`,
 *     both public share endpoints, and the DS re-open download), and
 *     `streamDocumentBytes` serves Range/206 with ETag and
 *     Content-Length derived from the GCS object size — a read-time
 *     repair would have to buffer, rewrite and re-measure on every
 *     request, breaking that math.
 *   - Normalising at write means the bytes are correct AT REST, so
 *     downloads, share links, PDF renditions and DS re-opens are all
 *     fixed with no further change.
 *   - It is self-healing. This runs on every save, so even if DS
 *     re-opens a normalised file and discards the dedicated theme, the
 *     next save re-applies it. Correctness never depends on DS
 *     preserving our repair.
 *
 * Upstream is not a fix path: 9.4 is newer than 8.3 and is broken
 * differently, so a DS version bump cannot be assumed to resolve it.
 *
 * `findMasterThemeDefects` is exported separately as the assertion used
 * by the round-trip regression gate — it must check that each theme
 * target EXISTS as well as being unshared, because the 8.3 variant
 * passes a naive "are the targets distinct" test cleanly.
 */

import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

/** OOXML relationship type for a theme part. */
const THEME_REL_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme";

/** Content type for a theme part, needed for the `[Content_Types].xml` Override. */
const THEME_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.theme+xml";

/**
 * Masters that must own a theme but which DS gets wrong. Slide masters
 * are the reference — whatever theme they claim is the one we clone
 * from — so they are deliberately absent from this list.
 */
const DEPENDENT_MASTER_DIRS = ["ppt/notesMasters", "ppt/handoutMasters"] as const;

/**
 * Refuse to unzip beyond this. The caller already holds the whole file
 * in memory; unzip + rezip roughly triples peak usage, and the API runs
 * on a shared Cloud Run instance. `MAX_FILE_SIZE` for uploads is 30MB,
 * so this only trips on something pathological.
 */
const MAX_NORMALIZE_BYTES = 64 * 1024 * 1024;

export type MasterThemeDefectKind =
  /** rels points at a theme part that is not in the package at all. */
  | "missing"
  /** rels points at a theme part another master already claims. */
  | "shared";

export interface MasterThemeDefect {
  /** e.g. `ppt/notesMasters/_rels/notesMaster1.xml.rels` */
  relsPart: string;
  /** Raw `Target` attribute, e.g. `../theme/theme2.xml`. */
  target: string;
  /** `target` resolved against the master's directory. */
  resolved: string;
  kind: MasterThemeDefectKind;
}

interface NormalizePptxResult {
  /**
   * Normalised package, or the ORIGINAL buffer when there was nothing
   * to fix. A healthy file is returned byte-identical — it is never
   * decompressed and re-deflated for no reason.
   */
  bytes: Buffer;
  /** What was wrong. Empty means the input was already correct. */
  defects: MasterThemeDefect[];
  /** Parts added, e.g. `["ppt/theme/theme2.xml"]`. */
  addedParts: string[];
}

// ────────────────────────────────────────────────────────────────
// Path helpers (OPC part names are always posix, never Windows)
// ────────────────────────────────────────────────────────────────

/** Resolve a relationship `Target` against the referring part's directory. */
function resolvePartPath(baseDir: string, target: string): string {
  const segments = `${baseDir}/${target}`.split("/");
  const out: string[] = [];
  for (const segment of segments) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") out.pop();
    else out.push(segment);
  }
  return out.join("/");
}

/** Inverse of {@link resolvePartPath} — a `Target` from `fromDir` to `toPart`. */
function relativePartPath(fromDir: string, toPart: string): string {
  const from = fromDir.split("/").filter(Boolean);
  const to = toPart.split("/").filter(Boolean);
  let shared = 0;
  while (shared < from.length && shared < to.length && from[shared] === to[shared]) shared++;
  return [...Array(from.length - shared).fill(".."), ...to.slice(shared)].join("/");
}

/** `ppt/theme/theme1.xml` -> `ppt/theme/_rels/theme1.xml.rels` */
function relsPathFor(part: string): string {
  const cut = part.lastIndexOf("/");
  return `${part.slice(0, cut)}/_rels/${part.slice(cut + 1)}.rels`;
}

// ────────────────────────────────────────────────────────────────
// Relationship scanning
// ────────────────────────────────────────────────────────────────

/**
 * Every `Target` in `relsXml` whose `Type` is the theme relationship.
 *
 * Attribute order inside `<Relationship>` is not fixed by the spec and
 * DS emits `Type` before `Target`, so both orders are matched. External
 * targets are skipped — a theme is always a package part.
 */
function themeTargets(relsXml: string): string[] {
  const out: string[] = [];
  const relationship = /<Relationship\b[^>]*\/?>/g;
  for (const [tag] of relsXml.matchAll(relationship)) {
    if (!tag.includes(THEME_REL_TYPE)) continue;
    if (/TargetMode\s*=\s*"External"/.test(tag)) continue;
    const target = /\bTarget\s*=\s*"([^"]*)"/.exec(tag);
    if (target?.[1]) out.push(target[1]);
  }
  return out;
}

/** `_rels` part names for masters of the given kind that exist in the package. */
function masterRelsParts(parts: string[], dir: string): string[] {
  const pattern = new RegExp(`^${dir}/_rels/[^/]+\\.xml\\.rels$`);
  return parts.filter((p) => pattern.test(p));
}

/** Theme parts claimed by a slide master — the clone sources. */
function slideMasterThemes(zip: Record<string, Uint8Array>): string[] {
  const claimed: string[] = [];
  for (const relsPart of masterRelsParts(Object.keys(zip), "ppt/slideMasters")) {
    for (const target of themeTargets(strFromU8(zip[relsPart]))) {
      const resolved = resolvePartPath("ppt/slideMasters", target);
      if (!claimed.includes(resolved)) claimed.push(resolved);
    }
  }
  return claimed;
}

// ────────────────────────────────────────────────────────────────
// Detection
// ────────────────────────────────────────────────────────────────

/**
 * Master/theme defects in an already-unzipped package.
 *
 * A dependent master is defective when its theme target is absent from
 * the package ("missing") or is a theme a slide master already owns
 * ("shared"). Both make PowerPoint reject the whole file.
 */
function findMasterThemeDefectsInZip(zip: Record<string, Uint8Array>): MasterThemeDefect[] {
  const claimed = slideMasterThemes(zip);
  const defects: MasterThemeDefect[] = [];

  for (const dir of DEPENDENT_MASTER_DIRS) {
    for (const relsPart of masterRelsParts(Object.keys(zip), dir)) {
      for (const target of themeTargets(strFromU8(zip[relsPart]))) {
        const resolved = resolvePartPath(dir, target);
        if (!(resolved in zip)) {
          defects.push({ relsPart, target, resolved, kind: "missing" });
        } else if (claimed.includes(resolved)) {
          defects.push({ relsPart, target, resolved, kind: "shared" });
        }
      }
    }
  }
  return defects;
}

/**
 * Master/theme defects in raw .pptx bytes. Regression-gate entry point.
 *
 * Throws on bytes that are not a readable ZIP — callers asserting on a
 * download want that surfaced, not swallowed into an empty array that
 * reads as "no defects".
 */
export function findMasterThemeDefects(bytes: Buffer | Uint8Array): MasterThemeDefect[] {
  return findMasterThemeDefectsInZip(unzipSync(new Uint8Array(bytes)));
}

// ────────────────────────────────────────────────────────────────
// Repair
// ────────────────────────────────────────────────────────────────

/** Does `[Content_Types].xml` already declare an Override for `part`? */
function hasOverride(contentTypesXml: string, part: string): boolean {
  return new RegExp(`PartName\\s*=\\s*"/${part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`).test(
    contentTypesXml
  );
}

/** Append a theme Override immediately before `</Types>`. */
function withThemeOverride(contentTypesXml: string, part: string): string {
  if (hasOverride(contentTypesXml, part)) return contentTypesXml;
  const override = `<Override PartName="/${part}" ContentType="${THEME_CONTENT_TYPE}"/>`;
  return contentTypesXml.replace(/<\/Types\s*>/, `${override}$&`);
}

/** First unused `ppt/theme/themeN.xml`, scanning from 1. */
function freeThemePartName(taken: Set<string>): string {
  for (let index = 1; ; index++) {
    const candidate = `ppt/theme/theme${index}.xml`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Give every notes/handout master its own present, unshared theme part.
 *
 * Returns the input buffer untouched when there is nothing to fix, so
 * healthy uploads and non-DS files pass through byte-identical.
 *
 * Throws on unreadable ZIP bytes or a package with no slide-master
 * theme to clone from. The caller is expected to treat a throw as
 * "store the original bytes" — a deck that opens badly beats a save
 * that fails.
 */
export function normalizePptxMasterThemes(bytes: Buffer): NormalizePptxResult {
  if (bytes.length > MAX_NORMALIZE_BYTES) {
    throw new Error(`pptx_normalize_too_large: ${bytes.length} bytes`);
  }

  const zip = unzipSync(new Uint8Array(bytes));
  const defects = findMasterThemeDefectsInZip(zip);
  if (defects.length === 0) return { bytes, defects, addedParts: [] };

  const cloneSource = slideMasterThemes(zip).find((part) => part in zip);
  if (!cloneSource) {
    throw new Error("pptx_normalize_no_slide_master_theme");
  }

  const contentTypesPart = "[Content_Types].xml";
  if (!(contentTypesPart in zip)) {
    throw new Error("pptx_normalize_no_content_types");
  }

  const themeBytes = zip[cloneSource];
  const themeRelsPart = relsPathFor(cloneSource);
  const themeRels = themeRelsPart in zip ? zip[themeRelsPart] : undefined;

  let contentTypes = strFromU8(zip[contentTypesPart]);
  const takenThemeNames = new Set(
    Object.keys(zip).filter((p) => /^ppt\/theme\/theme\d+\.xml$/.test(p))
  );
  const addedParts: string[] = [];

  // Group by rels part so one master with several theme rels (never
  // seen from DS, but legal) rewrites its XML once.
  const byRelsPart = new Map<string, MasterThemeDefect[]>();
  for (const defect of defects) {
    const list = byRelsPart.get(defect.relsPart);
    if (list) list.push(defect);
    else byRelsPart.set(defect.relsPart, [defect]);
  }

  for (const [relsPart, relsDefects] of byRelsPart) {
    const masterDir = relsPart.slice(0, relsPart.indexOf("/_rels/"));
    let relsXml = strFromU8(zip[relsPart]);

    for (const defect of relsDefects) {
      // "missing": materialise the exact part the rels already names,
      // so the relationship XML needs no edit at all.
      // "shared": mint a fresh part and repoint this master at it.
      const newPart =
        defect.kind === "missing" ? defect.resolved : freeThemePartName(takenThemeNames);
      takenThemeNames.add(newPart);

      zip[newPart] = themeBytes;
      if (themeRels) zip[relsPathFor(newPart)] = themeRels;
      contentTypes = withThemeOverride(contentTypes, newPart);
      addedParts.push(newPart);

      if (defect.kind === "shared") {
        const newTarget = relativePartPath(masterDir, newPart);
        relsXml = relsXml.replace(
          new RegExp(
            `(Target\\s*=\\s*")${defect.target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(")`
          ),
          `$1${newTarget}$2`
        );
      }
    }

    zip[relsPart] = strToU8(relsXml);
  }

  zip[contentTypesPart] = strToU8(contentTypes);

  return { bytes: Buffer.from(zipSync(zip)), defects, addedParts };
}
