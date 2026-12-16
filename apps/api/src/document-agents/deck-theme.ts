/**
 * The deck file's own theme colours. pptxgenjs writes PowerPoint's default Office colour scheme into every file and
 * has no setting for it (its theme option is fonts only), so the colour picker offered Office blue and orange and an
 * analyst editing by hand could not pick the deck's navy and teal. This lays the look's palette onto the file's theme
 * colours after the build. Slides are drawn in explicit colours, so none of them changes; only the picker does.
 *
 * Only the slots the picker shows as colours are set (dark 2, light 2, accents 1 to 6). Dark 1, light 1 and the link
 * colours stay as built: masters and default text refer to them. The spell-check language is not touched.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { DesignPalette } from "@simplesurface/shared/design";
import { PPTX_SCHEME_SLOTS, type PptxSchemeSlot } from "@simplesurface/shared";

const HEX = /^#?([0-9a-f]{6})$/i;
const SLOT = /<a:(dk2|lt2|accent[1-6])><a:srgbClr val="[0-9A-Fa-f]{6}"\/><\/a:\1>/g;
const SCHEME_NAME = /(<a:clrScheme name=")[^"]*(")/;

/** The palette's colours as theme slots: dark 2 is the band's navy, light 2 the tint, accents 1 to 6 the marks. */
export function themeSlots(p: DesignPalette): Record<string, string> | null {
  const hex = (c: string) => HEX.exec(c)?.[1]?.toUpperCase() ?? null;
  const accents: string[] = [];
  for (const c of [p.accent, p.band, ...p.series]) {
    const h = hex(c);
    if (h && !accents.includes(h)) accents.push(h);
  }
  const dk2 = hex(p.band);
  const lt2 = hex(p.tint);
  if (!dk2 || !lt2 || accents.length < 6) return null;
  const slots: Record<string, string> = { dk2, lt2 };
  accents.slice(0, 6).forEach((h, i) => (slots[`accent${i + 1}`] = h));
  return slots;
}

/** The file with its theme colours set to the palette's, or the file as it was when it is not a package we can read. */
export function withDeckThemeColours(bytes: Buffer, palette: DesignPalette): Buffer {
  const slots = themeSlots(palette);
  if (!slots) return bytes;
  try {
    const files = unzipSync(new Uint8Array(bytes));
    let changed = false;
    for (const name of Object.keys(files)) {
      if (!/^ppt\/theme\/theme\d+\.xml$/.test(name)) continue;
      const xml = strFromU8(files[name]!);
      const next = xml
        .replace(
          SLOT,
          (_m, slot: string) => `<a:${slot}><a:srgbClr val="${slots[slot]}"/></a:${slot}>`
        )
        .replace(SCHEME_NAME, "$1Simplesurface$2");
      if (next === xml) continue;
      files[name] = strToU8(next);
      changed = true;
    }
    return changed ? Buffer.from(zipSync(files)) : bytes;
  } catch {
    return bytes;
  }
}

/** A look's own PowerPoint scheme (a look read from a template: SlideLookRecord `pptx.scheme`). */
type LookScheme = Partial<Record<PptxSchemeSlot, string>> & { name?: string };

/**
 * 3.5.5: the file with its theme's colour scheme set to a template's own (`scheme`: the slots the template's theme names,
 * and its name), so the file's theme is the template's, not the house one or Office's. Each slot it names replaces the
 * file's, whatever the file wrote there (an srgbClr, or dark 1 and light 1's system colours); a slot it leaves out stays
 * as built. Slides are drawn in explicit colours, so none of them changes. The file as it was when nothing is named or
 * the package can't be read.
 */
export function withLookScheme(bytes: Buffer, scheme: LookScheme): Buffer {
  const slots = PPTX_SCHEME_SLOTS.flatMap((k) => {
    const h = HEX.exec(scheme[k] ?? "")?.[1]?.toUpperCase();
    return h ? [[k, h] as const] : [];
  });
  if (!slots.length) return bytes;
  const name = (scheme.name ?? "").replace(/[<>&"$]/g, "").trim();
  try {
    const files = unzipSync(new Uint8Array(bytes));
    let changed = false;
    for (const file of Object.keys(files)) {
      if (!/^ppt\/theme\/theme\d+\.xml$/.test(file)) continue;
      const xml = strFromU8(files[file]!);
      let next = xml.replace(/<a:clrScheme\b[\s\S]*?<\/a:clrScheme>/, (block) => {
        let b = block;
        for (const [k, h] of slots)
          b = b.replace(
            new RegExp(`<a:${k}>[\\s\\S]*?</a:${k}>`),
            `<a:${k}><a:srgbClr val="${h}"/></a:${k}>`
          );
        return b;
      });
      if (name) next = next.replace(SCHEME_NAME, `$1${name}$2`);
      if (next === xml) continue;
      files[file] = strToU8(next);
      changed = true;
    }
    return changed ? Buffer.from(zipSync(files)) : bytes;
  } catch {
    return bytes;
  }
}

const THEME_FONT = /(<a:(?:majorFont|minorFont)>\s*<a:latin\b[^>]*?\btypeface=")[^"]*(")/g;

/**
 * Lab template-reader only: the file's theme fonts (headings and body) set to the template's font, so text an analyst
 * adds by hand is set in it too. Slides name their font on every run already; a normal deck never comes here.
 */
export function withDeckThemeFont(bytes: Buffer, font: string): Buffer {
  const face = font.replace(/[<>&"]/g, "").trim();
  if (!face) return bytes;
  try {
    const files = unzipSync(new Uint8Array(bytes));
    let changed = false;
    for (const name of Object.keys(files)) {
      if (!/^ppt\/theme\/theme\d+\.xml$/.test(name)) continue;
      const xml = strFromU8(files[name]!);
      const next = xml.replace(THEME_FONT, `$1${face}$2`);
      if (next === xml) continue;
      files[name] = strToU8(next);
      changed = true;
    }
    return changed ? Buffer.from(zipSync(files)) : bytes;
  } catch {
    return bytes;
  }
}
