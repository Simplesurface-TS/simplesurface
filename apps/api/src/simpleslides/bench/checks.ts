/**
 * G2: the Bench's save checks for the simpleslides catalogue (registered on the contract for the `slides` kind). Code
 * checks only what it can prove:
 *   - the record matches its schema (study §5), and a piece, section or deck type's id is its key's;
 *   - every record it names exists in the same draft set: a section's pieces, a deck type's sections, a piece's pairs and
 *     examples, an example's pieces, sections and deck types;
 *   - a published piece's renderer is a drawer code has (a chart kind) or a class the kit holds; one that needs new code
 *     is a draft;
 *   - an example is drawn with its own sample facts through the real guard (assemble.ts assemblePage, the cover through
 *     code's cover), and refused if anything fails, soft findings included;
 *   - the kit's extra CSS loads nothing from outside the page;
 *   - a look's colours are #RRGGBB, its kit's CSS passes the kit's checks, and an example is drawn in every look;
 *   - a record another still names cannot be removed (a look a deck type names; classic, the default, never).
 * Every one of these is a hard failure: the draft is not stored.
 */
import {
  SLIDE_CHART_KINDS,
  SLIDES_KIT_KEY,
  pictureIdsIn,
  SlideKitSchema,
  SlideLookSchema,
  SLIDE_LOOK_TOKENS,
  slidesKey,
  slidesKeyParts,
  slidesPrefix,
  slidesSchemaOf,
  type ContentTestResult,
  type SlideDeck,
  type SlideExampleRecord,
  type SlideLookRecord,
  type SlidePiece,
  type SlideSection,
} from "@simplesurface/shared";
import type { ZodIssue } from "zod";
import { registerKindChecks, type KindCheck } from "../../moe-content/contract.js";
import { dynamicValue } from "../../moe-content/store.js";
import { readFacts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { assemblePage, figureHtml } from "../assemble.js";
import { exampleNamed, exampleOf, styleOnly, type SlideExample } from "../examples.js";
import { coverPage, formOf, houseCss, typeOf } from "../frame.js";
import { checkLines } from "../words.js";
import { slidesKit } from "./catalogue.js";
import { DEFAULT_LOOK, lookRecord, offeredLooks, unformed, withLook } from "./looks.js";
import { lookSampleReport } from "./look-studio.js";

const pass = (id: string): ContentTestResult => ({ id, ok: true });
const fail = (id: string, why: string): ContentTestResult => ({ id, ok: false, why });

const issues = (list: readonly ZodIssue[]) =>
  list
    .slice(0, 6)
    .map((i) => `${i.path.join(".") || "value"}: ${i.message}`)
    .join("; ");

/** The kit's extra CSS: nothing that loads from outside the sealed page, nothing that breaks out of the style block. */
export function kitCssProblem(css: string): string | null {
  if (
    /url\s*\(|@import|expression\s*\(|javascript:|<\/?\s*style|behavior\s*:|-moz-binding/i.test(css)
  )
    return "The kit's CSS may not load anything (url(), @import) or leave its style block";
  return null;
}

/**
 * The kit's extra CSS keeps to the kit's own type (one family set and one size scale per deck): a class that names a
 * face other than the kit's own (only those are embedded), or sets a px size that is no step of the scale, would give
 * every slide that uses it a finding (assemble.ts typeFindings). The kit's faces are its text face, its mono face and
 * its title face when it names one (up to three). A new size is declared as a step in the same CSS
 * (`:root{--ss-size-quote:28px}`), which makes it the kit's.
 */
export function kitTypeProblem(
  kit: {
    css?: string;
    font?: string;
    mono?: string;
    title_font?: string;
  },
  layered = false
): string | null {
  const css = kit.css ?? "";
  const now = slidesKit();
  // The type without this CSS's own class rules (only its :root declarations): what its classes are held to.
  const roots = (css.match(/:root\s*\{[^}]*\}/g) ?? []).join("");
  // A slides:kit record replaces the kit whole (no title face in it is none); a look's kit is laid over slides:kit
  // (catalogue.ts slidesKit), so a look that names no title face keeps the Bench kit's.
  const { title_font: _was, ...rest } = now;
  const t = typeOf(
    houseCss(paletteOf(DEFAULT_LOOK), {
      ...(layered ? now : rest),
      font: (kit.font as typeof now.font | undefined) ?? now.font,
      mono: (kit.mono as typeof now.mono | undefined) ?? now.mono,
      // The record's own title face, when it names one.
      ...(kit.title_font
        ? { title_font: kit.title_font as NonNullable<typeof now.title_font> }
        : {}),
      css: roots,
    })
  );
  const rules = css.replace(/:root\s*\{[^}]*\}/g, "");
  const sizes = [...rules.matchAll(/font-size\s*:\s*(\d*\.?\d+)px/g)]
    .map((m) => Number(m[1]))
    .filter((n) => !t.sizes.includes(n));
  if (sizes.length)
    return `The kit's CSS sets ${[...new Set(sizes)].join(", ")}px, outside the kit's size scale (${t.sizes.join(", ")}): use one of its sizes, or declare the new one as a step (:root{--ss-size-name:${sizes[0]}px})`;
  const faces = [...rules.matchAll(/font-family\s*:\s*["']?([^"',;}]+)/g)]
    .map((m) => m[1]!.trim())
    .filter((f) => !/^(?:inherit|var\(.*)$/.test(f) && !t.families.includes(f));
  if (faces.length)
    return `The kit's CSS names ${[...new Set(faces)].join(", ")}, a face the kit does not have (${t.families.join(", ")}): set the kit's "font", "title_font" or "mono" instead`;
  return null;
}

/**
 * An example's problems when drawn with its own sample facts through the guard, in every look offered (looks engine):
 * empty when it passes in all. Looks whose kits are the same draw the same page, so each is drawn once; a
 * problem found in a look other than classic names the look. W2-A: drawn in the house frame, whatever form a look
 * sets for the example's type: an example is written for the house frame, and only the one a look names for a type
 * is held to its form (lookFormProblems). W3-B: so each look is drawn without its forms (looks.ts unformed); a look's
 * `all` entry would otherwise frame every untyped draw.
 */
export function exampleGuardProblems(ex: SlideExample): string[] {
  // fix-charter-charts (B): a Style's own example is written for the form of the Style that names it: in the house frame
  // its figures and words are checked but not its fit, which is held in each offered Style that names it, in its form.
  const own = styleOnly(ex);
  const kits = new Map<string, { id: string; name: string; rec: SlideLookRecord | null }>();
  for (const l of offeredLooks()) {
    const rec = lookRecord(l.id);
    const key = JSON.stringify(rec?.kit ?? {});
    if (!kits.has(key)) kits.set(key, { id: l.id, name: l.name, rec });
  }
  if (!kits.size) return exampleInLook(ex, DEFAULT_LOOK, own);
  const out: string[] = [];
  for (const { id, name, rec } of kits.values()) {
    const found = rec
      ? withLook(unformed(rec), () => exampleInLook(ex, id, own), id)
      : exampleInLook(ex, id, own);
    out.push(...found.map((x) => (id === DEFAULT_LOOK ? x : `in the ${name} look, ${x}`)));
  }
  if (own) {
    // Its fit is held where a Style names it; with no offered Style naming it, it would be held nowhere.
    const namers = offeredLooks().filter(
      (l) => !!ex.type && lookRecord(l.id)?.forms?.[ex.type]?.example === ex.name
    );
    if (!namers.length)
      out.push(
        "it names no deck type, so it is a Style's own example, and no offered Style names it for its type: give it deck types, or name it in a Style's forms"
      );
    for (const l of namers) {
      const rec = lookRecord(l.id)!;
      out.push(
        ...withLook(rec, () => formedProblems(ex, l.id), l.id).map(
          (x) => `in the ${l.name} look's ${ex.type} form, ${x}`
        )
      );
    }
  }
  return [...new Set(out)];
}

/**
 * An example's problems drawn in one look (the run's: looks.ts withLook), in the house frame. `formed`: a Style's own
 * example (styleOnly), whose fit there is not its own (and no hint on the space it leaves).
 */
function exampleInLook(ex: SlideExample, look: string, formed = false): string[] {
  const drawn = exampleDrawn(ex, look, false);
  if (Array.isArray(drawn)) return drawn;
  return drawn.failures
    .filter((x) => !formed || (x.soft !== "fit" && x.soft !== "hint"))
    .map((x) => x.text);
}

/**
 * An example drawn with its sample facts in one look (the run's): its page as assembled, or what keeps it from being
 * drawn. `typed`: in the look's form for the example's type (W2-A); else in the house frame.
 */
function exampleDrawn(
  ex: SlideExample,
  look: string,
  typed: boolean
): string[] | ReturnType<typeof assemblePage> {
  let f: { sources: { id: string }[] };
  try {
    f = JSON.parse(ex.facts) as { sources: { id: string }[] };
    if (!Array.isArray(f?.sources)) return ["its facts block has no sources"];
  } catch {
    return ["its facts block is not JSON"];
  }
  const facts = readFacts({
    title: ex.title || ex.name,
    sources: f.sources,
    citations: [],
  } as never);
  if (ex.cover) {
    try {
      const c = JSON.parse(ex.coverWords) as { title?: string; subtitle?: string; kicker?: string };
      const missing: string[] = [];
      const sub = (c.subtitle ?? "").replace(/\{([A-Za-z]\d+:n\d+)\}/g, (_, r: string) => {
        const html = figureHtml(r, facts);
        if (!html) missing.push(r);
        return html ?? "";
      });
      coverPage({
        title: c.title ?? "",
        subtitleHtml: sub,
        kicker: c.kicker ?? "",
        date: "",
        source: "",
      });
      return missing.map((r) => `its cover names ${r}, which its facts do not hold`);
    } catch {
      return ["its cover block is not JSON"];
    }
  }
  let charts: unknown[];
  try {
    charts = JSON.parse(ex.charts) as unknown[];
  } catch {
    return ["its charts block is not JSON"];
  }
  const s = assemblePage(
    { label: ex.label, title: ex.title, html: ex.html, charts },
    {
      facts,
      palette: paletteOf(look),
      rowTitle: ex.title.replace(/<\/?em>/g, ""),
      sources: f.sources.map((x) => x.id),
      // An example's picture slot names a placeholder picture: its own, for the guard.
      pictures: new Set(pictureIdsIn(ex.html)),
      // W2-A: in the form the look sets for the example's type, when asked.
      ...(typed && ex.type ? { type: ex.type } : {}),
    }
  );
  return s;
}

/**
 * W2-A, the per-Style example guard: each example a look's `forms` names for a type is a published example of that
 * type, and passes drawn in the look, in the look's form for the type: no hard failure and no fit failure (a hint is
 * not a refusal), and a panel's example lifts its hero into the panel. Empty: every one does.
 */
export function lookFormProblems(id: string, rec: SlideLookRecord): string[] {
  const out: string[] = [];
  for (const [type, form] of Object.entries(rec.forms ?? {})) {
    if (!form?.example || type === "all" || type === "cover") continue;
    const ex = exampleNamed(form.example);
    if (!ex) out.push(`its ${type} form names ${form.example}, which is not a published example`);
    else if (ex.type !== type)
      out.push(
        `its ${type} form names ${ex.name}, an example of ${ex.type ? `type ${ex.type}` : "no type"}`
      );
    else
      out.push(
        ...withLook(rec, () => formedProblems(ex, id), id).map(
          (x) => `its ${type} example ${ex.name}: ${x}`
        )
      );
  }
  return out;
}

/** An example's refusals drawn in the run's look, in its form for the example's type (lookFormProblems). */
function formedProblems(ex: SlideExample, look: string): string[] {
  const drawn = exampleDrawn(ex, look, true);
  if (Array.isArray(drawn)) return drawn;
  const out = drawn.failures.filter((x) => !x.soft || x.soft === "fit").map((x) => x.text);
  // A panel with no hero is drawn in the fallback form (assemble.ts drawnForm): the Style's own example must fill it.
  if (formOf(ex.type)?.frame === "panel" && drawn.form?.frame !== "panel")
    out.push(checkLines().panel_no_hero);
  return out;
}

type Ctx = Parameters<KindCheck>[2];

/** True when `key` has a value in the draft set. */
const exists = (ctx: Ctx, key: string): boolean =>
  (ctx.resolve ? ctx.resolve(key) : dynamicValue(key)) != null;

function missing(
  ctx: Ctx,
  kind: "piece" | "section" | "deck" | "example" | "look",
  ids: readonly string[]
) {
  return [...new Set(ids)].filter((id) => !exists(ctx, slidesKey(kind, id)));
}

/** A class the house kit (or the kit's extra CSS) holds. */
function kitHas(cls: string, ctx: Ctx): boolean {
  const extra = SlideKitSchema.safeParse(
    ctx.resolve?.(SLIDES_KIT_KEY) ?? dynamicValue(SLIDES_KIT_KEY)
  );
  const css = houseCss(paletteOf(DEFAULT_LOOK)) + (extra.success ? (extra.data.css ?? "") : "");
  return new RegExp(`\\.${cls.replace(/[-]/g, "\\-")}(?![\\w-])`).test(css);
}

function refsOf(
  kind: string,
  value: unknown
): { piece: string[]; section: string[]; deck: string[]; example: string[]; look: string[] } {
  const out = {
    piece: [] as string[],
    section: [] as string[],
    deck: [] as string[],
    example: [] as string[],
    look: [] as string[],
  };
  if (kind === "piece") {
    const p = value as SlidePiece;
    out.piece.push(...(p.pairs_with ?? []));
    out.example.push(...(p.examples ?? []));
  } else if (kind === "section") {
    out.piece.push(...(value as SlideSection).pieces);
  } else if (kind === "deck") {
    const d = value as SlideDeck;
    for (const list of [d.sections, ...Object.values(d.variants ?? {})])
      for (const e of list) out.section.push(...("pool" in e ? e.from : [e.section]));
    if (d.look) out.look.push(d.look);
  } else if (kind === "example") {
    const e = value as SlideExampleRecord;
    if (e.pieces?.main) out.piece.push(e.pieces.main);
    out.piece.push(...(e.pieces?.companions ?? []));
    out.section.push(...(e.sections ?? []).filter((s) => s !== "cover"));
    if (Array.isArray(e.deck_types)) out.deck.push(...e.deck_types);
  }
  return out;
}

/** Who still names `kind`/`id` in the draft set: "slides:section/market-size", … */
function namedBy(
  ctx: Ctx,
  kind: "piece" | "section" | "deck" | "example" | "look",
  id: string
): string[] {
  if (!ctx.keys) return [];
  const out: string[] = [];
  for (const k of (["piece", "section", "deck", "example"] as const).flatMap((x) =>
    ctx.keys!(slidesPrefix(x))
  )) {
    const parts = slidesKeyParts(k);
    if (!parts || parts.kind === "kit" || parts.kind === "look") continue;
    const schema = slidesSchemaOf(k);
    const v = schema?.safeParse(ctx.resolve?.(k));
    if (!v?.success) continue;
    if (refsOf(parts.kind, v.data)[kind].includes(id)) out.push(k);
  }
  return out;
}

export const slidesChecks: KindCheck = (key, value, ctx) => {
  const parts = slidesKeyParts(key);
  if (!parts) return [fail("slides_schema", `${key} is not a slides key`)];
  if (value === null) {
    if (parts.kind === "kit") return [];
    // Classic is every deck's fallback: it is edited, never removed.
    if (parts.kind === "look" && parts.id === DEFAULT_LOOK)
      return [
        fail(
          "slides_refs",
          "Classic is the default look every deck falls back to: edit it, never remove it"
        ),
      ];
    const by = namedBy(ctx, parts.kind, parts.id);
    return [
      by.length
        ? fail(
            "slides_refs",
            `It is still named by ${by.slice(0, 5).join(", ")}: change those first`
          )
        : pass("slides_refs"),
    ];
  }
  const schema = slidesSchemaOf(key)!;
  const parsed = schema.safeParse(value);
  if (!parsed.success) return [fail("slides_schema", issues(parsed.error.issues))];
  const out: ContentTestResult[] = [pass("slides_schema")];
  if (parts.kind === "kit") {
    const css = (parsed.data as { css?: string }).css ?? "";
    const bad =
      kitCssProblem(css) ??
      kitTypeProblem(
        parsed.data as { css?: string; font?: string; mono?: string; title_font?: string }
      );
    out.push(bad ? fail("slides_kit", bad) : pass("slides_kit"));
    return out;
  }
  if (parts.kind === "look") {
    const own = lookChecks(parsed.data as SlideLookRecord);
    out.push(...own);
    // 3.5.5: a look is drawn on the sample decks before it can be offered (published, not a draft).
    if (own.every((t) => t.ok)) out.push(lookSampleCheck(parts.id, parsed.data as SlideLookRecord));
    // W2-A: a look with forms holds the examples they name to their type and form.
    if ((parsed.data as SlideLookRecord).forms) {
      const forms = lookFormProblems(parts.id, parsed.data as SlideLookRecord);
      out.push(
        forms.length
          ? fail("slides_look_forms", `Its forms' examples fail: ${forms.slice(0, 4).join("; ")}`)
          : pass("slides_look_forms")
      );
    }
    return out;
  }
  const rec = parsed.data as { id?: string; draft?: boolean };
  if (parts.kind !== "example" && rec.id !== parts.id)
    return [...out, fail("slides_schema", `Its id is "${rec.id}"; the key's is "${parts.id}"`)];

  // Every record it names exists.
  const refs = refsOf(parts.kind, parsed.data);
  const gone = [
    ...missing(ctx, "piece", refs.piece).map((x) => `piece ${x}`),
    ...missing(ctx, "section", refs.section).map((x) => `section ${x}`),
    ...missing(ctx, "deck", refs.deck).map((x) => `deck type ${x}`),
    ...missing(ctx, "example", refs.example).map((x) => `example ${x}`),
    ...missing(ctx, "look", refs.look).map((x) => `look ${x}`),
  ];
  out.push(
    gone.length
      ? fail("slides_refs", `It names what does not exist: ${gone.slice(0, 8).join(", ")}`)
      : pass("slides_refs")
  );

  // A published piece is drawn by something code has.
  if (parts.kind === "piece" && !rec.draft) {
    const r = (parsed.data as SlidePiece).renderer;
    const chart = /^chart:(.+)$/.exec(r)?.[1];
    const kit = /^kit:(.+)$/.exec(r)?.[1];
    const ok = chart
      ? (SLIDE_CHART_KINDS as readonly string[]).includes(chart)
      : kit
        ? kitHas(kit, ctx)
        : false;
    out.push(
      ok
        ? pass("slides_schema")
        : fail(
            "slides_schema",
            `Its renderer "${r}" is not a chart code draws (${SLIDE_CHART_KINDS.join(", ")}) or a class in the kit: mark it a draft until code has it`
          )
    );
  }

  // An example is drawn with its sample facts through the guard.
  if (parts.kind === "example") {
    const ex = exampleOf(parts.id, parsed.data as SlideExampleRecord);
    if (!ex) out.push(fail("slides_example", "Its file could not be read"));
    else if (ex.problems.length)
      out.push(fail("slides_example", `Its file breaks the format: ${ex.problems.join("; ")}`));
    else {
      const broke = exampleGuardProblems(ex);
      out.push(
        broke.length
          ? fail(
              "slides_example",
              `Drawn with its sample facts, it fails: ${broke.slice(0, 4).join("; ")}`
            )
          : pass("slides_example")
      );
    }
  }
  return out;
};

/**
 * A look's own checks (looks engine): its colours are #RRGGBB (the schema holds the shape; this names the token), and
 * its kit's CSS passes the kit's checks (nothing loaded from outside the page; its type the kit's own).
 */
export function lookChecks(rec: SlideLookRecord): ContentTestResult[] {
  const t = rec.palette.slides as Record<string, string | undefined>;
  const badHex = [
    ...SLIDE_LOOK_TOKENS.filter((k) => t[k] !== undefined && !/^#[0-9A-Fa-f]{6}$/.test(t[k]!)),
    ...(rec.palette.series ?? []).flatMap((c, i) =>
      /^#[0-9A-Fa-f]{6}$/.test(c) ? [] : [`series ${i + 1}`]
    ),
  ];
  const out: ContentTestResult[] = [
    badHex.length
      ? fail("slides_look", `Its colours must be #RRGGBB: ${badHex.slice(0, 6).join(", ")}`)
      : pass("slides_look"),
  ];
  const css = rec.kit.css ?? "";
  const bad = kitCssProblem(css) ?? kitTypeProblem(rec.kit, true);
  out.push(bad ? fail("slides_kit", bad) : pass("slides_kit"));
  return out;
}

/**
 * 3.5.5, "a look is checked against sample decks (contrast, fit, fonts) before it can be published": a look offered to
 * people (not a draft) is drawn on the sample decks, their cover and Sources page and every example slide, as the
 * Looks studio previews it (look-studio.ts lookSampleProblems), and fails when any page does: text under the contrast
 * floor on its ground, a body that does not fit its box, type off the kit's faces. A draft is saved as it is, so the
 * studio can import and preview a look before it is fixed; it is checked when its `draft` flag comes off.
 */
export function lookSampleCheck(id: string, rec: SlideLookRecord): ContentTestResult {
  if (rec.draft) return pass("slides_look_samples");
  let found: string[];
  let wide: { example: string; frame: string; ownFor?: string }[] = [];
  try {
    const report = lookSampleReport(id, rec, 6);
    found = report.problems;
    wide = report.formWide;
  } catch (err) {
    found = [
      `the sample decks could not be drawn: ${err instanceof Error ? err.message : String(err)}`,
    ];
  }
  if (found.length)
    return fail(
      "slides_look_samples",
      `Drawn on the sample decks it fails, so it stays a draft until fixed: ${found.join("; ")}`
    );
  // fix-charter-charts (B): a house example whose figure runs wide only in the Style's form is a warning, by name.
  if (wide.length) {
    const frames = [...new Set(wide.map((w) => w.frame))];
    const named = wide.map((w) =>
      w.ownFor ? `${w.example} (its ${w.ownFor.replace(": ", " pages read ")})` : w.example
    );
    return {
      id: "slides_look_samples",
      ok: true,
      warn: true,
      why: `In this Style's ${frames.join(" and ")}, a figure runs wider than its box on ${wide.length} house ${wide.length === 1 ? "example" : "examples"} (${wide.length === 1 ? "it fits" : "each fits"} the house frame it is written for): ${named.join(", ")}. A page that adapts one goes to a fix round for its fit; where it carries a chart, name an example shaped for the ${frames.join(" or ")} for its type (forms.<type>.example).`,
    };
  }
  return pass("slides_look_samples");
}

registerKindChecks("slides", slidesChecks);
