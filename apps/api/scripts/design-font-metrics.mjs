// Writes the advance widths the design pass measures slide text with, one table per font the slide
// theme's guidance lists (packages/shared/skills/design/theme/SKILL.md):
//
//   packages/shared/src/design/fonts/liberation-sans.json   Arial            (Liberation Sans 2)
//   packages/shared/src/design/fonts/carlito.json           Calibri          (Carlito)
//   packages/shared/src/design/fonts/gelasio.json           Georgia          (Gelasio)
//   packages/shared/src/design/fonts/times-new-roman.json   Times New Roman  (the installed Times New Roman)
//
//   node apps/api/scripts/design-font-metrics.mjs     (from the repo root, or apps/api)
//
// Each open font in apps/api/assets/fonts is metric-compatible with the font it stands for (same
// advance widths), so one table measures the .pptx (in the named font) and the screen alike. Times
// New Roman has no bundled open twin here, so its table is read from the machine's own Times New
// Roman (Windows' C:/Windows/Fonts/times.ttf, or msttcorefonts on Linux); the widths are the same
// as Liberation Serif's. When neither is installed, that table is left as it is.
//
// Widths are raw advances in font units, no kerning: PowerPoint does not kern unless asked, and the
// screen slides turn kerning off, so a line is the sum of its characters.
//
// A character a font lacks is listed in `missing`; the measurer gives it a digit's width (₹ is a
// digit's width in Arial). In the Arial table, `arial` records which of the marker glyphs Arial has
// (checked on this machine's Arial when there is one), so code never writes one PowerPoint must
// substitute.

import { openSync } from "fontkit";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { FONT_REGISTRY } from "./font-registry.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const fontsDir = path.join(here, "..", "assets", "fonts");
const outDir = path.join(here, "..", "..", "..", "packages", "shared", "src", "design", "fonts");

// Printable ASCII, then the typography, currency, marks and accented letters slides use.
const EXTRA =
  "\u00a0\u2009\u202f–—‘’“”•…·×÷−€£¥₹°±≈≤≥©®™§µ½¼¾" +
  "▲▼→←↑↓■□●○" +
  "áàâäãåçéèêëíìîïñóòôöõøúùûüýÿ" +
  "ÁÀÂÄÃÅÇÉÈÊËÍÌÎÏÑÓÒÔÖÕØÚÙÛÜÝ" +
  "ßæœÆŒšžŠŽłŁ";
const CHARS = [
  ...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)),
  ...Array.from(EXTRA),
];
// Glyphs code may draw as text in a .pptx (table trends, markers): does Arial have them?
const MARKERS = "▲▼→↑↓■•↗↘";

const firstThere = (paths) => paths.find((p) => fs.existsSync(p)) ?? null;

/** The tables: the font the theme names, the file each width table comes from, where it is written. */
const TABLES = [
  {
    out: "liberation-sans.json",
    source: "Liberation Sans 2 (Arial's advance widths), apps/api/assets/fonts",
    regular: path.join(fontsDir, "LiberationSans-Regular.ttf"),
    bold: path.join(fontsDir, "LiberationSans-Bold.ttf"),
    markers: true,
  },
  {
    out: "carlito.json",
    source: "Carlito (Calibri's advance widths), apps/api/assets/fonts",
    regular: path.join(fontsDir, "Carlito-Regular.ttf"),
    bold: path.join(fontsDir, "Carlito-Bold.ttf"),
  },
  {
    out: "gelasio.json",
    source: "Gelasio (Georgia's advance widths), apps/api/assets/fonts",
    regular: path.join(fontsDir, "Gelasio-Regular.ttf"),
    bold: path.join(fontsDir, "Gelasio-Bold.ttf"),
  },
  {
    out: "times-new-roman.json",
    source: "Times New Roman, the installed font (Liberation Serif has the same advance widths)",
    regular: firstThere([
      "C:/Windows/Fonts/times.ttf",
      "/usr/share/fonts/truetype/msttcorefonts/Times_New_Roman.ttf",
    ]),
    bold: firstThere([
      "C:/Windows/Fonts/timesbd.ttf",
      "/usr/share/fonts/truetype/msttcorefonts/Times_New_Roman_Bold.ttf",
    ]),
  },
];

function widths(font) {
  const map = {};
  for (const ch of CHARS) {
    const cp = ch.codePointAt(0);
    if (!font.hasGlyphForCodePoint(cp)) continue;
    map[ch] = font.glyphForCodePoint(cp).advanceWidth;
  }
  return map;
}

const arialPath = firstThere([
  "C:/Windows/Fonts/arial.ttf",
  "/usr/share/fonts/truetype/msttcorefonts/arial.ttf",
]);
const arial = arialPath ? openSync(arialPath) : null;

fs.mkdirSync(outDir, { recursive: true });
for (const t of TABLES) {
  const out = path.join(outDir, t.out);
  if (!t.regular || !t.bold) {
    console.log(`Skipped ${t.out}: its font is not installed here (the table is left as it is)`);
    continue;
  }
  const regular = openSync(t.regular);
  const bold = openSync(t.bold);
  const data = {
    source: t.source,
    generatedBy: "apps/api/scripts/design-font-metrics.mjs",
    unitsPerEm: regular.unitsPerEm,
    ascender: regular.ascent,
    descender: regular.descent,
    regular: widths(regular),
    bold: widths(bold),
    missing: CHARS.filter((ch) => !regular.hasGlyphForCodePoint(ch.codePointAt(0))),
    ...(t.markers
      ? {
          arial: arial
            ? Object.fromEntries(
                Array.from(MARKERS).map((ch) => [ch, arial.hasGlyphForCodePoint(ch.codePointAt(0))])
              )
            : null,
        }
      : {}),
  };
  // Two-space JSON with short arrays on one line: the repo's Prettier format, so a re-run makes no diff.
  const json = JSON.stringify(data, null, 2).replace(
    /\[\n\s*([^\]]*?)\n\s*\]/g,
    (_, items) => `[${items.split(/,\n\s*/).join(", ")}]`
  );
  fs.writeFileSync(out, `${json}\n`);
  console.log(
    `Wrote ${path.relative(process.cwd(), out)}: ${Object.keys(data.regular).length} regular, ` +
      `${Object.keys(data.bold).length} bold; missing ${data.missing.join(" ") || "none"}`
  );
}

// The simpleslides font registry (font-registry.mjs): every face a look may name, the Latin-subset woff2 files the frame
// embeds (simpleslides-fonts.mjs), so the fit check measures exactly what the viewer draws. G2's seven are read from
// apps/web's @fontsource packages (the app's own faces), the look registry's from apps/api's dev dependencies. A table
// per embedded weight; `regular` is the 400 (the mono faces' 500), `bold` the 600 (Libre Caslon Text's 700, its 600).
// The registry's `extra` weights get tables of their own (`extra`): measured only where the deck embeds them.
const requires = [
  createRequire(path.join(here, "..", "package.json")),
  createRequire(path.join(here, "..", "..", "web", "package.json")),
];
const pkgDir = (pkg) => {
  for (const r of requires) {
    try {
      return path.dirname(r.resolve(`${pkg}/package.json`));
    } catch {
      /* the next */
    }
  }
  throw new Error(`${pkg} is not installed (pnpm install)`);
};
const fontsource = (pkg, file) => path.join(pkgDir(pkg), "files", file);
const WEIGHTED = FONT_REGISTRY.map((f) => {
  const ws = f.weights.map(String);
  return {
    out: `${f.slug}.json`,
    source: `${f.family} (OFL), ${f.pkg} latin subset`,
    weights: Object.fromEntries(
      ws.map((w) => [w, fontsource(f.pkg, `${f.slug}-latin-${w}-normal.woff2`)])
    ),
    extra: Object.fromEntries(
      (f.extra ?? []).map((w) => [
        String(w),
        fontsource(f.pkg, `${f.slug}-latin-${w}-normal.woff2`),
      ])
    ),
    regular: ws.includes("400") ? "400" : ws[0],
    bold: ws.find((w) => Number(w) >= 600) ?? ws[ws.length - 1],
  };
});
for (const t of WEIGHTED) {
  const out = path.join(outDir, t.out);
  const fonts = Object.fromEntries(Object.entries(t.weights).map(([w, f]) => [w, openSync(f)]));
  const first = fonts[t.regular];
  const weights = Object.fromEntries(Object.entries(fonts).map(([w, f]) => [w, widths(f)]));
  const extra = Object.fromEntries(
    Object.entries(t.extra).map(([w, f]) => [w, widths(openSync(f))])
  );
  const data = {
    source: t.source,
    generatedBy: "apps/api/scripts/design-font-metrics.mjs",
    unitsPerEm: first.unitsPerEm,
    ascender: first.ascent,
    descender: first.descent,
    regular: weights[t.regular],
    bold: weights[t.bold],
    weights,
    ...(Object.keys(extra).length ? { extra } : {}),
    missing: CHARS.filter((ch) => !first.hasGlyphForCodePoint(ch.codePointAt(0))),
  };
  const json = JSON.stringify(data, null, 2).replace(
    /\[\n\s*([^\]]*?)\n\s*\]/g,
    (_, items) => `[${items.split(/,\n\s*/).join(", ")}]`
  );
  fs.writeFileSync(out, `${json}\n`);
  console.log(
    `Wrote ${path.relative(process.cwd(), out)}: weights ${[...Object.keys(weights), ...Object.keys(extra)].join(", ")}; missing ${data.missing.join(" ") || "none"}`
  );
}
