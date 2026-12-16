/**
 * Fixing slides in place (decks S4): the named slides of a freshly drawn deck are put into the file as it is now, at
 * the same positions; every other part of that file is carried as the same bytes. The file may have been saved in the
 * editor since Moe made it, so nothing here assumes pptxgenjs's names: slides are found through the presentation's own
 * list, and each replaced slide keeps the layout it uses now.
 *
 * For each named slide:
 *   - its XML becomes the fresh slide's XML;
 *   - its relationships become the fresh slide's, with the layout taken from the slide it replaces, and every part the
 *     fresh slide points at (a chart and its workbook, a picture, the speaker notes) copied in under a free name;
 *   - the parts only the replaced slide used (its old charts, pictures and notes) are removed, with their content types.
 *
 * Pure: bytes in, bytes out, no model and no storage.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

type Zip = Record<string, Uint8Array>;

type Rel = { id: string; type: string; target: string; external: boolean };

const REL_LAYOUT = "/slideLayout";
const REL_NOTES = "/notesSlide";
const REL_NOTES_MASTER = "/notesMaster";
const REL_SLIDE = "/slide";
/** Parts a slide shares with the rest of the deck: never copied in, never removed. */
const SHARED = [
  "/slideLayout",
  "/slideMaster",
  "/notesMaster",
  "/theme",
  "/slide",
  "/handoutMaster",
];
const isShared = (type: string) => SHARED.some((s) => type.endsWith(s));

const posix = path.posix;

const relsPathOf = (part: string) =>
  posix.join(posix.dirname(part), "_rels", `${posix.basename(part)}.rels`);

/** A relationship's target as a part name in the zip ("ppt/charts/chart3.xml"). */
function resolve(fromPart: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  return posix.normalize(posix.join(posix.dirname(fromPart), target));
}

/** The target a relationship from `fromPart` writes for the part `to`. */
const relTarget = (fromPart: string, to: string) => posix.relative(posix.dirname(fromPart), to);

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return m ? m[1]! : null;
};

function parseRels(xml: string | null): Rel[] {
  if (!xml) return [];
  const out: Rel[] = [];
  for (const m of xml.matchAll(/<Relationship\b[^>]*?\/?>/g)) {
    const tag = m[0];
    const id = attr(tag, "Id");
    const type = attr(tag, "Type");
    const target = attr(tag, "Target");
    if (!id || !type || target === null) continue;
    out.push({ id, type, target, external: attr(tag, "TargetMode") === "External" });
  }
  return out;
}

const escAttr = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function writeRels(rels: Rel[]): string {
  const lines = rels.map(
    (r) =>
      `<Relationship Id="${escAttr(r.id)}" Type="${escAttr(r.type)}" Target="${escAttr(r.target)}"${r.external ? ' TargetMode="External"' : ""}/>`
  );
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${lines.join("")}</Relationships>`;
}

const text = (zip: Zip, name: string): string | null => (zip[name] ? strFromU8(zip[name]!) : null);

/** The slide parts in the order the presentation shows them ("ppt/slides/slide1.xml", …). */
export function slideParts(zip: Zip): string[] {
  const pres = text(zip, "ppt/presentation.xml");
  if (!pres) return [];
  const rels = parseRels(text(zip, relsPathOf("ppt/presentation.xml")));
  const byId = new Map(rels.map((r) => [r.id, r]));
  const out: string[] = [];
  const list = /<p:sldIdLst>([\s\S]*?)<\/p:sldIdLst>/.exec(pres)?.[1] ?? "";
  for (const m of list.matchAll(/<p:sldId\b[^>]*>/g)) {
    const id = attr(m[0], "r:id");
    const rel = id ? byId.get(id) : undefined;
    if (rel && !rel.external) out.push(resolve("ppt/presentation.xml", rel.target));
  }
  return out;
}

const XML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
const unescapeXml = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#")
      return String.fromCodePoint(
        e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      );
    return XML_ENTITIES[e] ?? m;
  });
const escapeXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * One paragraph's words as the analyst sees them: one form of each character, no invisible ones, one space. An editor
 * that saves the file again may write the same words another way (an entity for a quote, a run split in two, other
 * whitespace); these read the same.
 */
const seen = (s: string) =>
  s
    .normalize("NFC")
    .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, "")
    .replace(/\s+/g, " ")
    .trim();

type ParagraphSpan = { start: number; end: number; body: string; line: string };

/** Each `<a:p>` of a slide: where it is in the XML, its inside, and its words (its runs joined). */
function paragraphSpans(slideXml: string): ParagraphSpan[] {
  const out: ParagraphSpan[] = [];
  for (const p of slideXml.matchAll(/<a:p>([\s\S]*?)<\/a:p>|<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
    const body = p[1] ?? p[2] ?? "";
    const runs = [...body.matchAll(/<a:t>([\s\S]*?)<\/a:t>|<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map(
      (t) => unescapeXml(t[1] ?? t[2] ?? "")
    );
    out.push({ start: p.index, end: p.index + p[0].length, body, line: seen(runs.join("")) });
  }
  return out;
}

/** A slide's text, paragraph by paragraph in the order the slide holds them (its runs joined). Blank ones left out. */
export function paragraphsOf(slideXml: string): string[] {
  return paragraphSpans(slideXml)
    .map((p) => p.line)
    .filter(Boolean);
}

/**
 * What the analyst sees on a slide, as code compares it: its words, and how many pictures and charts or tables it holds.
 * Never its bytes: an editor that saves the file writes every slide again, the ones nobody touched included.
 */
export type SlideSeen = { paragraphs: string[]; pictures: number; frames: number };

/**
 * The deck's slides as they are now: each slide's part name, what it shows, and its XML's fingerprint (which only says
 * whether the file is still byte for byte as Moe wrote it: a new title is laid out again on such a file alone).
 */
export type DeckSlides = ({ part: string; hash: string } & SlideSeen)[];

const hashOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** How many of one kind of object a slide holds; the fallback copy an editor may write for older readers is not one more. */
const countOf = (xml: string, tag: RegExp) =>
  xml.replace(/<mc:Fallback\b[\s\S]*?<\/mc:Fallback>/g, "").match(tag)?.length ?? 0;

function seenOf(slideXml: string): SlideSeen {
  return {
    paragraphs: paragraphsOf(slideXml),
    pictures: countOf(slideXml, /<p:pic\b/g),
    frames: countOf(slideXml, /<p:graphicFrame\b/g),
  };
}

export function deckSlides(pptx: Uint8Array): DeckSlides {
  const zip = unzipSync(pptx);
  return slideParts(zip).map((part) => {
    const bytes = zip[part] ?? new Uint8Array();
    return { part, hash: hashOf(bytes), ...seenOf(strFromU8(bytes)) };
  });
}

/** Every slide's fingerprint, in order: what Moe wrote, kept with the plan (plan-file.ts `made`). */
export function slideHashes(pptx: Uint8Array): string[] {
  return deckSlides(pptx).map((s) => s.hash);
}

/** True when two slides read the same, word for word (what a change to a slide must alter to have changed it). */
export const sameWords = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((p, i) => p === b[i]);

/** True when a slide holds as many pictures and charts or tables as another: none was added or taken off by hand. */
export const sameObjects = (a: SlideSeen, b: SlideSeen): boolean =>
  a.pictures === b.pictures && a.frames === b.frames;

/**
 * New words for some of a slide's paragraphs (by their place among its paragraphs that have words, 0 the first), put in
 * place: each keeps its paragraph's settings and its first run's look (font, size, colour, bold), so the layout, the
 * pictures and the shapes stay exactly as they are. Every other part of the file is carried as the same bytes.
 */
export function rewordSlides(
  current: Uint8Array,
  edits: readonly { page: number; words: ReadonlyMap<number, string> }[]
): Buffer {
  const C = unzipSync(current);
  const parts = slideParts(C);
  for (const e of edits) {
    const part = parts[e.page - 1];
    const xml = part ? text(C, part) : null;
    if (!part || !xml) throw new Error(`no slide ${e.page} in the file`);
    let out = "";
    let at = 0;
    let n = -1;
    for (const p of paragraphSpans(xml)) {
      if (!p.line) continue;
      n++;
      const words = e.words.get(n);
      if (words === undefined) continue;
      const pPr = /^\s*(<a:pPr\b[^>]*\/>|<a:pPr\b[^>]*>[\s\S]*?<\/a:pPr>)/.exec(p.body)?.[1] ?? "";
      const rPr =
        /<a:r>\s*(<a:rPr\b[^>]*\/>|<a:rPr\b[^>]*>[\s\S]*?<\/a:rPr>)/.exec(p.body)?.[1] ?? "";
      const end =
        /(<a:endParaRPr\b[^>]*\/>|<a:endParaRPr\b[^>]*>[\s\S]*?<\/a:endParaRPr>)\s*$/.exec(
          p.body
        )?.[1] ?? "";
      const open = /^<a:p\b[^>]*>/.exec(xml.slice(p.start))![0];
      out += `${xml.slice(at, p.start)}${open}${pPr}<a:r>${rPr}<a:t>${escapeXml(words)}</a:t></a:r>${end}</a:p>`;
      at = p.end;
    }
    C[part] = strToU8(out + xml.slice(at));
  }
  return Buffer.from(zipSync(C, { level: 6 }));
}

/* ── Content types ─────────────────────────────────────────────────── */

const CT = "[Content_Types].xml";

function overrideOf(types: string, part: string): string | null {
  for (const m of types.matchAll(/<Override\b[^>]*\/>/g))
    if (attr(m[0], "PartName") === `/${part}`) return attr(m[0], "ContentType");
  return null;
}

function defaultOf(types: string, ext: string): string | null {
  for (const m of types.matchAll(/<Default\b[^>]*\/>/g))
    if ((attr(m[0], "Extension") ?? "").toLowerCase() === ext.toLowerCase())
      return attr(m[0], "ContentType");
  return null;
}

/* ── The splice ────────────────────────────────────────────────────── */

/** A free part name beside `wanted`: "ppt/charts/chart" + the next number + ".xml". */
function freeName(zip: Zip, wanted: string): string {
  const dir = posix.dirname(wanted);
  const ext = posix.extname(wanted);
  const stem = posix.basename(wanted, ext).replace(/\d+$/, "") || "part";
  let n = 1;
  for (const name of Object.keys(zip)) {
    if (posix.dirname(name) !== dir) continue;
    const m = new RegExp(
      `^${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\d+)${ext.replace(".", "\\.")}$`
    ).exec(posix.basename(name));
    if (m) n = Math.max(n, Number(m[1]) + 1);
  }
  return posix.join(dir, `${stem}${n}${ext}`);
}

/** The content types without the part's own entry. */
const dropOverride = (types: string, part: string) =>
  types.replace(
    new RegExp(
      `<Override\\b[^>]*PartName="/${part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*/>`
    ),
    ""
  );

/**
 * One step, every page number as the file is now (1 is the first slide): a fresh page put in place of a slide, a fresh
 * page put in after a slide (0: before the first), or a slide taken out.
 */
export type SpliceStep =
  | { at: number; from: number }
  | { after: number; from: number }
  | { remove: number };

const SLIDE_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.slide+xml";
const REL_SLIDE_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide";

/**
 * The file as it is now with the fresh deck's pages put in at the steps' positions, and the removed slides taken out.
 * `current` is carried entry for entry; only the named slides, their relationships, the parts they alone use and the
 * presentation's slide list change. Slides not named keep their parts byte for byte (their positions may move).
 */
export function spliceSlides(
  current: Uint8Array,
  fresh: Uint8Array,
  steps: readonly SpliceStep[]
): Buffer {
  const C = unzipSync(current);
  const N = unzipSync(fresh);
  const cSlides = slideParts(C);
  const nSlides = slideParts(N);
  let types = text(C, CT) ?? "";
  const nTypes = text(N, CT) ?? "";
  const addTypes: string[] = [];
  /** Parts the replaced slides pointed at: removed after, when nothing else points at them. */
  const maybeGone = new Set<string>();
  const copied = new Map<string, string>();
  // Any notes master the file has (a fresh notes slide hangs from it); null when the file has none.
  const notesMaster =
    parseRels(text(C, relsPathOf("ppt/presentation.xml")))
      .filter((r) => r.type.endsWith(REL_NOTES_MASTER))
      .map((r) => resolve("ppt/presentation.xml", r.target))[0] ?? null;

  const ensureType = (part: string, from: string) => {
    const over = overrideOf(nTypes, from);
    if (over) {
      addTypes.push(`<Override PartName="/${part}" ContentType="${escAttr(over)}"/>`);
      return;
    }
    const ext = posix.extname(part).slice(1);
    if (ext && !defaultOf(types, ext) && !addTypes.some((t) => t.includes(`Extension="${ext}"`))) {
      const def = defaultOf(nTypes, ext);
      if (def) addTypes.push(`<Default Extension="${ext}" ContentType="${escAttr(def)}"/>`);
    }
  };

  /** Copies the fresh deck's part (and what it points at) into the file under a free name; returns that name. */
  const copyIn = (
    nPart: string,
    /** A relationship of the copy written another way (a Rel), left out (null), or copied as usual (undefined). */
    rewrite?: (r: Rel, name: string) => Rel | null | undefined
  ): string => {
    const seen = copied.get(nPart);
    if (seen) return seen;
    const name = freeName(C, nPart);
    copied.set(nPart, name);
    C[name] = N[nPart] ?? new Uint8Array();
    ensureType(name, nPart);
    const rels = parseRels(text(N, relsPathOf(nPart)));
    if (rels.length) {
      const out: Rel[] = [];
      for (const r of rels) {
        const mapped = rewrite ? rewrite(r, name) : undefined;
        if (mapped === null) continue;
        if (mapped) out.push(mapped);
        else if (r.external || isShared(r.type)) out.push(r);
        else out.push({ ...r, target: relTarget(name, copyIn(resolve(nPart, r.target))) });
      }
      C[relsPathOf(name)] = strToU8(writeRels(out));
    }
    return name;
  };

  /** The fresh page `nPart` written as the file's slide `cPart`, hung from the layout `layout` (a target from cPart). */
  const writeSlide = (cPart: string, nPart: string, layout: Rel | undefined) => {
    const nRels = parseRels(text(N, relsPathOf(nPart)));
    const out: Rel[] = [];
    for (const r of nRels) {
      if (r.external) out.push(r);
      else if (r.type.endsWith(REL_LAYOUT)) {
        if (layout) out.push({ ...r, target: layout.target });
        else out.push({ ...r, target: relTarget(cPart, resolve(nPart, r.target)) });
      } else if (r.type.endsWith(REL_NOTES)) {
        // The speaker notes (where each figure comes from): hung from the file's own notes master and this slide.
        if (!notesMaster) continue;
        const notes = copyIn(resolve(nPart, r.target), (nr, name) => {
          if (nr.type.endsWith(REL_NOTES_MASTER))
            return { ...nr, target: relTarget(name, notesMaster) };
          if (nr.type.endsWith(REL_SLIDE)) return { ...nr, target: relTarget(name, cPart) };
          return undefined;
        });
        out.push({ ...r, target: relTarget(cPart, notes) });
      } else if (isShared(r.type)) continue;
      else out.push({ ...r, target: relTarget(cPart, copyIn(resolve(nPart, r.target))) });
    }
    C[cPart] = N[nPart]!;
    C[relsPathOf(cPart)] = strToU8(writeRels(out));
  };
  const freshPart = (from: number) => {
    const nPart = nSlides[from - 1];
    if (!nPart) throw new Error(`no fresh page ${from} to splice`);
    return nPart;
  };
  const currentPart = (at: number) => {
    const cPart = cSlides[at - 1];
    if (!cPart) throw new Error(`no slide ${at} in the file`);
    return cPart;
  };
  /** What a slide points at that is its own (charts, pictures, notes): gone once nothing else points at it. */
  const letGoOf = (cPart: string) => {
    for (const r of parseRels(text(C, relsPathOf(cPart))))
      if (!r.external && !isShared(r.type)) maybeGone.add(resolve(cPart, r.target));
  };
  const layoutOf = (cPart: string) =>
    parseRels(text(C, relsPathOf(cPart))).find((r) => r.type.endsWith(REL_LAYOUT));

  const removedAt = new Set<number>();
  const inserts: { after: number; part: string }[] = [];
  for (const step of steps) {
    if ("remove" in step) removedAt.add(step.remove);
    else if ("at" in step) {
      const cPart = currentPart(step.at);
      const layout = layoutOf(cPart);
      letGoOf(cPart);
      writeSlide(cPart, freshPart(step.from), layout);
    } else {
      // A new slide: a part of its own, on the layout of the slide it follows (else the first slide's).
      const nPart = freshPart(step.from);
      const cPart = freeName(C, "ppt/slides/slide1.xml");
      C[cPart] = new Uint8Array();
      const near = cSlides[Math.max(0, step.after - 1)] ?? cSlides[0];
      const layout = near ? layoutOf(near) : undefined;
      writeSlide(
        cPart,
        nPart,
        layout && near
          ? { ...layout, target: relTarget(cPart, resolve(near, layout.target)) }
          : undefined
      );
      addTypes.push(`<Override PartName="/${cPart}" ContentType="${SLIDE_TYPE}"/>`);
      inserts.push({ after: step.after, part: cPart });
    }
  }
  const removedParts = new Set<string>();
  for (const at of removedAt) {
    const cPart = currentPart(at);
    letGoOf(cPart);
    removedParts.add(cPart);
  }
  if (removedAt.size || inserts.length) {
    // The presentation's slide list: the removed slides out, the new ones in after the slide each follows.
    const presRelsPath = relsPathOf("ppt/presentation.xml");
    let presRels = parseRels(text(C, presRelsPath));
    const pres = text(C, "ppt/presentation.xml") ?? "";
    const list = /<p:sldIdLst>([\s\S]*?)<\/p:sldIdLst>/.exec(pres);
    const tags = list ? [...list[1]!.matchAll(/<p:sldId\b[^>]*\/>/g)].map((m) => m[0]) : [];
    const byId = new Map(presRels.map((r) => [r.id, r]));
    const partOfTag = (tag: string) => {
      const rel = byId.get(attr(tag, "r:id") ?? "");
      return rel ? resolve("ppt/presentation.xml", rel.target) : null;
    };
    let nextId = Math.max(255, ...tags.map((t) => Number(attr(t, "id")) || 0)) + 1;
    let nextRel =
      Math.max(0, ...presRels.map((r) => Number(/^rId(\d+)$/.exec(r.id)?.[1] ?? 0))) + 1;
    const newTag = (part: string) => {
      const id = `rId${nextRel++}`;
      presRels.push({
        id,
        type: REL_SLIDE_TYPE,
        target: relTarget("ppt/presentation.xml", part),
        external: false,
      });
      return `<p:sldId id="${nextId++}" r:id="${id}"/>`;
    };
    const out: string[] = [];
    for (const ins of inserts.filter((i) => i.after === 0)) out.push(newTag(ins.part));
    tags.forEach((tag, i) => {
      const part = partOfTag(tag);
      if (!part || !removedParts.has(part)) out.push(tag);
      for (const ins of inserts.filter((x) => x.after === i + 1)) out.push(newTag(ins.part));
    });
    presRels = presRels.filter(
      (r) => r.external || !removedParts.has(resolve("ppt/presentation.xml", r.target))
    );
    if (list)
      C["ppt/presentation.xml"] = strToU8(
        pres.replace(list[0], `<p:sldIdLst>${out.join("")}</p:sldIdLst>`)
      );
    C[presRelsPath] = strToU8(writeRels(presRels));
    // The removed slides go now (their notes point back at them, so they never read as unused).
    for (const part of removedParts) {
      delete C[part];
      delete C[relsPathOf(part)];
      types = dropOverride(types, part);
    }
  }

  // What the replaced slides alone used goes, and what that pointed at in turn (a chart's workbook).
  const removed = new Set<string>();
  const referenced = () => {
    const refs = new Set<string>();
    for (const name of Object.keys(C)) {
      if (!name.endsWith(".rels")) continue;
      // "ppt/slides/_rels/slide1.xml.rels" belongs to "ppt/slides/slide1.xml"; "_rels/.rels" to the package.
      const dir = posix.dirname(posix.dirname(name));
      const base = posix.basename(name).slice(0, -".rels".length);
      const owner = dir === "." ? base : posix.join(dir, base);
      if (removed.has(owner)) continue;
      for (const r of parseRels(text(C, name))) if (!r.external) refs.add(resolve(owner, r.target));
    }
    return refs;
  };
  for (let pass = 0; pass < 6 && maybeGone.size; pass++) {
    const refs = referenced();
    const next = new Set<string>();
    for (const part of maybeGone) {
      if (refs.has(part) || !C[part]) continue;
      // A notes slide points back at its slide: that is not a use of it.
      for (const r of parseRels(text(C, relsPathOf(part))))
        if (!r.external && !isShared(r.type)) next.add(resolve(part, r.target));
      removed.add(part);
      delete C[part];
      delete C[relsPathOf(part)];
      types = dropOverride(types, part);
    }
    maybeGone.clear();
    for (const p of next) maybeGone.add(p);
  }
  if (addTypes.length) types = types.replace("</Types>", `${addTypes.join("")}</Types>`);
  C[CT] = strToU8(types);
  return Buffer.from(zipSync(C, { level: 6 }));
}

/**
 * A new title on a deck changed by hand since Moe made it: the old title's words are swapped for the new ones wherever
 * a slide's text holds them (the cover, every eyebrow and footer), and in the file's own properties. Nothing is laid
 * out again, so the hand layout stays.
 */
export function retitle(current: Uint8Array, from: string, to: string): Buffer {
  const C = unzipSync(current);
  const old = from.trim();
  if (!old || old === to.trim()) return Buffer.from(current);
  const forms = [
    [escapeXml(old), escapeXml(to)],
    [escapeXml(old.toUpperCase()), escapeXml(to.toUpperCase())],
  ] as const;
  const swap = (s: string) => {
    let out = s;
    for (const [a, b] of forms) out = out.split(a).join(b);
    return out;
  };
  for (const part of slideParts(C)) {
    const xml = text(C, part);
    if (!xml) continue;
    const next = xml.replace(
      /(<a:t(?:\s[^>]*)?>)([\s\S]*?)(<\/a:t>)/g,
      (_m, open: string, body: string, close: string) => `${open}${swap(body)}${close}`
    );
    if (next !== xml) C[part] = strToU8(next);
  }
  const core = text(C, "docProps/core.xml");
  if (core)
    C["docProps/core.xml"] = strToU8(
      core.replace(
        /(<dc:title>)([\s\S]*?)(<\/dc:title>)/,
        (_m, a: string, _b: string, z: string) => `${a}${escapeXml(to)}${z}`
      )
    );
  return Buffer.from(zipSync(C, { level: 6 }));
}

/**
 * A slide's words with the old title swapped for the new one, as `retitle` swaps them in the file: what Moe drew on a
 * slide reads so once the title is changed in place.
 */
export function retitledWords(paragraphs: readonly string[], from: string, to: string): string[] {
  const old = seen(from);
  const now = seen(to);
  if (!old || old === now) return [...paragraphs];
  return paragraphs.map((p) =>
    seen(p.split(old).join(now).split(old.toUpperCase()).join(now.toUpperCase()))
  );
}
