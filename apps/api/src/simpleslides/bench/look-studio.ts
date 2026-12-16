/**
 * S6, the Bench's Looks studio: what routes/admin/moe-looks.ts runs, with no model call anywhere.
 *
 *   - checkLook: one imported record against the look schema and the studio's size rule (its JSON at most
 *     LOOK_RECORD_MAX_BYTES, so a look stays colours and a lean kit), before the content store's own save checks.
 *   - previewLook: a look redrawn on fixed sample pages (the two sample decks through rebuildDeck, the cover, the Sources
 *     page, and every example slide through the guard, as the save check draws it), each page with code's checks: does
 *     the body fit its box, does it keep to the kit's type, does its text stand out from its ground.
 *
 * Both run inside the caller's content scope (live, or an admin's drafts), so a draft look is drawn as it would go live.
 */
import {
  LOOK_BODY_CONTRAST_MIN,
  LOOK_RECORD_MAX_BYTES,
  LOOK_TITLE_CONTRAST_MIN,
  SLIDE_SLUG_RE,
  SlideLookSchema,
  pictureIdsIn,
  slidesLookKey,
  type LookContrast,
  type LookPageCheck,
  type LookPreview,
  type LookPreviewPage,
  type SlideLookRecord,
} from "@simplesurface/shared";
import { readFacts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { parseDocument } from "htmlparser2";
import { assemblePage, figureHtml, fitOf, type Assembled } from "../assemble.js";
import { rebuildDeck } from "../deck.js";
import { exampleNamed, slideExamples, styleOnly, type SlideExample } from "../examples.js";
import { coverPage, framePage, houseCss, tokensOf } from "../frame.js";
import { lookRecord, unformed, withLook } from "./looks.js";
import { templateToLook } from "../../template-reader/template-to-look.js";
import { YOUR_TEMPLATE_TAG } from "./workspace-looks.js";
import { sampleDecks } from "./sample-decks.js";

/* ── Import ─────────────────────────────────────────────────────── */

export type LookCheck =
  | { ok: true; key: string; value: SlideLookRecord }
  | { ok: false; key: string | null; reasons: string[] };

/** One imported record: a slug id, the look schema, and a lean size. The content store's checks run at save. */
export function checkLook(id: string, record: unknown): LookCheck {
  if (!SLIDE_SLUG_RE.test(id))
    return {
      ok: false,
      key: null,
      reasons: [`"${id}" is not an id: lower-case letters, digits and dashes`],
    };
  const key = slidesLookKey(id);
  const parsed = SlideLookSchema.safeParse(record);
  if (!parsed.success)
    return {
      ok: false,
      key,
      reasons: parsed.error.issues
        .slice(0, 8)
        .map((i) => `${i.path.join(".") || "record"}: ${i.message}`),
    };
  const bytes = recordBytes(parsed.data);
  if (bytes > LOOK_RECORD_MAX_BYTES)
    return {
      ok: false,
      key,
      reasons: [
        `It is ${Math.ceil(bytes / 1024)} KB, over the ${LOOK_RECORD_MAX_BYTES / 1024} KB a look may be: keep its CSS lean`,
      ],
    };
  return { ok: true, key, value: parsed.data };
}

/** A record's size as a published version stores it (its JSON, with the key and the override's wrapper). */
export const recordBytes = (value: unknown): number =>
  Buffer.byteLength(JSON.stringify(value), "utf8");

/* ── A shared look read from a template ─────────────────────────── */

/** The kit CSS that places a workspace template's logo: a shared look carries no logo, so none of it is kept. */
const LOGO_RULE = /^.*\.ss-look-logo\b.*$/gm;

/**
 * 3.5.5: a template (.pptx/.potx) read into a shared Bench look, as a draft: the record a workspace's own template
 * becomes (template-to-look.ts templateToLook: its colours held to AA, its title style, its cover, its real fonts for
 * the PowerPoint and its theme scheme), without what is the workspace's alone (the Your templates tag, its logo).
 * `when` is the look's line on when to use it, which Moe chooses by; absent, a plain line from what was read. Throws
 * only when the bytes are not a readable package (templateToLook).
 */
export function sharedLookFromTemplate(
  bytes: Uint8Array,
  fileName: string,
  opts: {
    name?: string | undefined;
    when?: string | undefined;
    tags?: readonly string[] | undefined;
  } = {}
): SlideLookRecord {
  const read = templateToLook(bytes, fileName);
  const rec = read.record;
  const name = opts.name?.trim() || rec.name;
  const cover = /light cover/.test(rec.when) ? "light" : "dark";
  const css = (rec.kit.css ?? "")
    .replace(LOGO_RULE, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
  const { css: _css, ...kit } = rec.kit;
  void _css;
  return SlideLookSchema.parse({
    ...rec,
    name,
    when: (
      opts.when?.trim() || `${name}: read from a template, its colours, fonts and ${cover} cover.`
    ).slice(0, 300),
    tags: [...new Set(opts.tags?.length ? opts.tags : ["template"])].filter(
      (t) => t !== YOUR_TEMPLATE_TAG
    ),
    draft: true,
    kit: { ...kit, ...(css ? { css } : {}) },
    ...(rec.pptx?.scheme ? { pptx: { scheme: { ...rec.pptx.scheme, name } } } : {}),
  } satisfies SlideLookRecord);
}

/* ── Contrast ───────────────────────────────────────────────────── */

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}

/** WCAG's contrast ratio of two #RRGGBB colours, to two decimals. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

type Tokens = ReturnType<typeof tokensOf>;

/** The pairs every page's text stands on, light and dark: body text at 4.5:1, titles at 3:1. */
const PAIRS: readonly {
  pair: string;
  fg: keyof Tokens;
  bg: keyof Tokens;
  min: number;
  ground: "light" | "dark";
}[] = [
  {
    pair: "Body text on the page",
    fg: "body",
    bg: "ground",
    min: LOOK_BODY_CONTRAST_MIN,
    ground: "light",
  },
  {
    pair: "Body text on a panel",
    fg: "body",
    bg: "panel",
    min: LOOK_BODY_CONTRAST_MIN,
    ground: "light",
  },
  {
    pair: "Secondary text on the page",
    fg: "muted",
    bg: "ground",
    min: LOOK_BODY_CONTRAST_MIN,
    ground: "light",
  },
  {
    pair: "Title on the page",
    fg: "title",
    bg: "ground",
    min: LOOK_TITLE_CONTRAST_MIN,
    ground: "light",
  },
  {
    pair: "Body text on the dark ground",
    fg: "darkBody",
    bg: "darkGround",
    min: LOOK_BODY_CONTRAST_MIN,
    ground: "dark",
  },
  {
    pair: "Body text on a dark panel",
    fg: "darkBody",
    bg: "darkPanel",
    min: LOOK_BODY_CONTRAST_MIN,
    ground: "dark",
  },
  {
    pair: "Title on the dark ground",
    fg: "darkTitle",
    bg: "darkGround",
    min: LOOK_TITLE_CONTRAST_MIN,
    ground: "dark",
  },
];

/** The look's colours: the theme's tokens as code draws them, with the record's own palette over them. */
export function lookTokens(id: string, rec: SlideLookRecord): Tokens {
  const base = tokensOf(paletteOf(id));
  const own = Object.fromEntries(
    Object.entries(rec.palette.slides).filter(([, v]) => typeof v === "string")
  ) as Partial<Tokens>;
  return { ...base, ...own };
}

export function lookContrast(t: Tokens): (LookContrast & { ground: "light" | "dark" })[] {
  return PAIRS.map((p) => {
    const ratio = contrastRatio(t[p.fg], t[p.bg]);
    return {
      pair: p.pair,
      fg: t[p.fg],
      bg: t[p.bg],
      ratio,
      min: p.min,
      ok: ratio >= p.min,
      ground: p.ground,
    };
  });
}

function contrastCheck(
  all: ReturnType<typeof lookContrast>,
  grounds: readonly ("light" | "dark")[]
): LookPageCheck {
  const bad = all.filter((c) => grounds.includes(c.ground) && !c.ok);
  return bad.length
    ? {
        id: "contrast",
        ok: false,
        why: bad.map((c) => `${c.pair}: ${c.ratio}:1, under ${c.min}:1`).join("; "),
      }
    : { id: "contrast", ok: true };
}

/* ── Fit and type ───────────────────────────────────────────────── */

function fitCheck(a: Assembled | undefined): LookPageCheck {
  if (!a) return { id: "fit", ok: true };
  const f = a.fit;
  if (f.over)
    return {
      id: "fit",
      ok: false,
      why: "The body is too tall for its box even drawn at the smallest size",
    };
  if (f.wide)
    return {
      id: "fit",
      ok: false,
      why: `${f.wide} ${f.wide === 1 ? "figure is" : "figures are"} wider than ${f.wide === 1 ? "its" : "their"} box`,
    };
  if (f.scale < 1)
    return {
      id: "fit",
      ok: true,
      warn: true,
      why: `Drawn at ${Math.round(f.scale * 100)}% to fit its box`,
    };
  return { id: "fit", ok: true };
}

/**
 * W3-B: a house example drawn in a Style's rail, band or panel. It is written for the house frame's box, and a page of
 * its type in this Style is written to the form's box (the writer is told it), so a figure run wide only by the form's
 * narrower column is a warning, never a reason to refuse the Style: Charter's 840px rail column ran a house example's
 * figure a few px wide. Everything else stands (review of #1395, F1):
 * - a body too tall even at the smallest size: the column's width alone is not shown to cause it;
 * - a failure in `house`, the same example drawn in this Style without its forms: the Style's own type or spacing;
 * - a figure still wide when that drawing is measured in the house frame's box with the form's classes kept: a rule the
 *   Style scopes to its form (".ss-form-rail .ss-hero-value{…}") is the cause, which the house drawing alone never
 *   applies. Only the column's width differs from the page as drawn (in the rail, up to 312px: 1152 less 840), so
 *   what is let through is bounded by it;
 * - a page whose form lifts its head into the frame's own box (fit.side: the rail's or panel's hero or takeaway): that
 *   measure builds no such box, so a rule on it (".ss-lift .ss-hero-value{…}") would go unseen.
 */
/** The tail of formedFitCheck's warning, which lookSampleReport reads back to name the examples it hits. */
const HOUSE_FITS = "(fits in the house frame it is written for)";

function formedFitCheck(
  c: LookPageCheck,
  a: Assembled | undefined,
  house: () => Assembled | undefined
): LookPageCheck {
  const form = a?.form;
  if (c.ok || !a || !form || form.frame === "default" || a.fit.over || !a.fit.wide) return c;
  if (a.fit.side !== undefined) return c;
  const there = house();
  if (!there || !fitCheck(there).ok) return c;
  const scoped = fitOf(
    parseDocument(there.body, { decodeEntities: true }),
    paletteOf("classic"),
    new Map(),
    there.titleHtml,
    undefined,
    form
  );
  if (scoped.wide) return c;
  return {
    ...c,
    ok: true,
    warn: true,
    why: `${c.why} in this Style's ${form.frame} ${HOUSE_FITS}`,
  };
}

function typeCheck(a: Assembled | undefined): LookPageCheck {
  const found = (a?.failures ?? []).filter((x) => x.soft === "type");
  return found.length
    ? {
        id: "type",
        ok: false,
        why: found
          .slice(0, 3)
          .map((x) => x.text)
          .join("; "),
      }
    : { id: "type", ok: true };
}

/* ── The sample pages ───────────────────────────────────────────── */

type Drawn = { html: string; assembled?: Assembled; cover: boolean };

const plain = (html: string) => html.replace(/<[^>]+>/g, "").trim();

/** One example slide drawn with its own sample facts through the guard (as the save check draws it), or why not. */
function drawExample(ex: SlideExample, page: number): Drawn | string {
  let f: { sources: { id: string }[] };
  try {
    f = JSON.parse(ex.facts) as { sources: { id: string }[] };
  } catch {
    return "its facts block is not JSON";
  }
  if (!Array.isArray(f.sources)) return "its facts block has no sources";
  const facts = readFacts({
    title: ex.title || ex.name,
    sources: f.sources,
    citations: [],
  } as never);
  if (ex.cover) {
    let c: { title?: string; subtitle?: string; kicker?: string };
    try {
      c = JSON.parse(ex.coverWords) as typeof c;
    } catch {
      return "its cover block is not JSON";
    }
    const sub = (c.subtitle ?? "").replace(
      /\{([A-Za-z]\d+:n\d+)\}/g,
      (_, r: string) => figureHtml(r, facts) ?? ""
    );
    return {
      html: coverPage({
        title: c.title ?? "",
        subtitleHtml: sub,
        kicker: c.kicker ?? "",
        date: "",
        source: "",
      }),
      cover: true,
    };
  }
  let charts: unknown[];
  try {
    charts = JSON.parse(ex.charts) as unknown[];
  } catch {
    return "its charts block is not JSON";
  }
  const a = assemblePage(
    { label: ex.label, title: ex.title, html: ex.html, charts },
    {
      facts,
      palette: paletteOf("classic"),
      rowTitle: ex.title.replace(/<\/?em>/g, ""),
      sources: f.sources.map((x) => x.id),
      pictures: new Set(pictureIdsIn(ex.html)),
      // W2-A: drawn in the form the look sets for the example's type.
      ...(ex.type ? { type: ex.type } : {}),
    }
  );
  return {
    html: framePage({
      label: a.label,
      titleHtml: a.titleHtml,
      body: a.body,
      source: a.source,
      page,
      ground: a.ground.got,
      scale: a.fit.scale,
      ...(a.form ? { form: a.form } : {}),
    }),
    assembled: a,
    cover: false,
  };
}

const exampleName = (name: string) =>
  `Example: ${name.replace(/^example-/, "").replace(/-/g, " ")}`;

/**
 * A look redrawn on the sample pages, with code's checks per page. Runs in the caller's content scope; null-safe for an
 * id no look has (`found: false`). No model call: every page is drawn from its written form.
 */
export function previewLook(id: string): LookPreview {
  const rec = SLIDE_SLUG_RE.test(id) ? lookRecord(id) : null;
  if (!rec) return { id, found: false, css: "", slides: [], contrast: [] };
  return previewLookRecord(id, rec);
}

/**
 * `rec` drawn as look `id` on the sample pages (previewLook's pages and checks), whether or not the content scope holds
 * it yet: the publish check (checks.ts lookSampleChecks) draws a record before it is saved.
 */
function previewLookRecord(id: string, rec: SlideLookRecord): LookPreview {
  return withLook(
    rec,
    () => {
      const contrast = lookContrast(lookTokens(id, rec));
      const slides: LookPreviewPage[] = [];
      const errors: string[] = [];
      const page = (
        key: string,
        sample: string,
        name: string,
        d: Drawn,
        ground?: "light" | "dark",
        house?: () => Assembled | undefined
      ) =>
        slides.push({
          key,
          sample,
          name,
          html: d.html,
          checks: [
            house
              ? formedFitCheck(fitCheck(d.assembled), d.assembled, house)
              : fitCheck(d.assembled),
            typeCheck(d.assembled),
            contrastCheck(
              contrast,
              d.cover ? ["light", "dark"] : [ground ?? d.assembled?.ground.got ?? "light"]
            ),
          ],
        });

      for (const s of sampleDecks()) {
        try {
          // The record itself, frozen in the kit: drawn as given, never as the scope's (or classic's) record of the id.
          const r = rebuildDeck(s.deck, { ...s.kit, look: id, lookRecord: rec });
          let sourcesSeen = 0;
          for (const slide of r.deck.slides) {
            if (slide.cover) {
              page(`${s.name}/cover`, s.name, "Cover", { html: slide.html, cover: true });
              continue;
            }
            if (slide.end === "sources") {
              sourcesSeen += 1;
              page(
                `${s.name}/sources-${sourcesSeen}`,
                s.name,
                "Sources",
                { html: slide.html, cover: false },
                "light"
              );
              continue;
            }
            const a = r.pages.get(slide.id);
            // The page's own findings are the ones it was checked with (before the guard's last resort took anything out).
            const checked = r.checked.get(slide.id);
            page(
              `${s.name}/${slide.id}`,
              s.name,
              a?.label || plain(slide.row?.settled ?? slide.id),
              {
                html: slide.html,
                ...(a ? { assembled: { ...a, failures: checked?.failures ?? a.failures } } : {}),
                cover: false,
              }
            );
          }
        } catch (err) {
          errors.push(`${s.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      slideExamples().forEach((ex, i) => {
        // fix-charter-charts (B): a Style's own example is previewed only in the Style that names it.
        if (styleOnly(ex) && !(ex.type && rec.forms?.[ex.type]?.example === ex.name)) return;
        const d = drawExample(ex, i + 2);
        if (typeof d === "string") errors.push(`${ex.name}: ${d}`);
        else {
          // W3-B: a house example the Style does not name for its type is written for the house frame: drawn in the
          // Style's form, a figure its narrower column runs wide is only a warning (formedFitCheck). The example the
          // Style names for a type is held to fit its form.
          const named = !!ex.type && rec.forms?.[ex.type]?.example === ex.name;
          const house = () =>
            withLook(
              unformed(rec),
              () => {
                const h = drawExample(ex, i + 2);
                return typeof h === "string" ? undefined : h.assembled;
              },
              id
            );
          page(
            `example/${ex.name}`,
            "examples",
            exampleName(ex.name),
            d,
            undefined,
            named ? undefined : house
          );
        }
      });

      return {
        id,
        found: true,
        name: rec.name,
        ...(rec.draft ? { draft: true } : {}),
        css: houseCss(paletteOf(id)),
        slides,
        contrast: contrast.map(({ ground: _g, ...c }) => c),
        ...(errors.length ? { errors } : {}),
      };
    },
    id
  );
}

/**
 * 3.5.5, "a look is checked against sample decks before it can be published": what stops `rec` being offered, from the
 * sample pages as previewLookRecord draws them. A page whose check fails (its text under the contrast floor on its
 * ground, a body that does not fit its box or a figure wider than it, type off the kit's faces) or a sample that could
 * not be drawn; each named by its page, at most `max`. A warning (a body drawn a little smaller) never stops it.
 */
export function lookSampleProblems(id: string, rec: SlideLookRecord, max = 8): string[] {
  return lookSampleReport(id, rec, max).problems;
}

/**
 * fix-charter-charts (B): the publish check's reading of the sample pages, drawn once: what stops `rec` being offered
 * (lookSampleProblems), and the house examples whose figure runs wide only in this Style's narrower form, by name, with
 * the form (formedFitCheck's warning). Those never stop it, but a page that adapts one in this Style goes to a fix round
 * for its fit (the 6 Dec Charter walk: example-hero-exhibit's hero in the rail, and the slide lost its chart), so the
 * check names them.
 */
export function lookSampleReport(
  id: string,
  rec: SlideLookRecord,
  max = 8
): { problems: string[]; formWide: { example: string; frame: string; ownFor?: string }[] } {
  const preview = previewLookRecord(id, rec);
  const formWide = preview.slides.flatMap((page) => {
    const fit = page.checks.find((c) => c.id === "fit");
    const why = fit?.warn && fit.why?.endsWith(HOUSE_FITS) ? fit.why : "";
    const frame = /in this Style's (\w+) \(/.exec(why)?.[1];
    if (!frame || !page.key.startsWith("example/")) return [];
    const example = page.key.slice("example/".length);
    // A page of the example's type reads the Style's own example for it, when the Style names one: only a row of
    // another type that names this example still reads it.
    const type = exampleNamed(example)?.type;
    const own = type ? rec.forms?.[type]?.example : undefined;
    return [{ example, frame, ...(own && own !== example ? { ownFor: `${type}: ${own}` } : {}) }];
  });
  return { problems: samplePageProblems(preview, max), formWide };
}

/** The sample pages' failures (lookSampleProblems), each named by its page, at most `max`. */
function samplePageProblems(preview: LookPreview, max: number): string[] {
  const out: string[] = [];
  for (const e of preview.errors ?? []) out.push(`a sample could not be drawn: ${e}`);
  const seen = new Set<string>();
  for (const page of preview.slides)
    for (const c of page.checks) {
      if (c.ok) continue;
      const line = `${c.id} on ${page.sample} ${page.name}: ${c.why ?? "fails"}`;
      // Contrast is the look's, not the page's: said once per pair, not on every page.
      const k = c.id === "contrast" ? `contrast:${c.why}` : line;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(line);
    }
  return out.slice(0, max);
}
