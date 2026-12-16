import {
  buildMismatchReport,
  buildOutlineSeed,
  buildPreviewMarkdown,
  buildSkillMarkdown,
} from "./emit-skill.js";
import { excerptOf, interpretDeck } from "./interpret.js";
import { mapSlot, themeGuess } from "./match-capabilities.js";
import {
  disciplinesFromSkillBody,
  extractThemeTokens,
  objectTypesInHtml,
  parseTemplateZip,
  scrapeHexFromHtml,
  slideTitleFromHtml,
  splitFrontmatter,
  bulletsFromRuntime,
} from "./parse-zip.js";
import type { SlotMapping, TemplateCompileResult } from "./types.js";

function asString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Compile a Genspark-style skill zip into a Classic-capable template spec. */
export async function compileTemplateZip(bytes: Uint8Array): Promise<TemplateCompileResult> {
  const parsed = parseTemplateZip(bytes);
  const { meta, body } = splitFrontmatter(parsed.skillMd);
  const runtime = bulletsFromRuntime(parsed.runtimeMd);

  const name = asString(meta.name) || "compiled-template";
  const displayName = asString(meta.display_name) || parsed.manifest?.title || name;
  const description =
    asString(meta.description) || parsed.manifest?.description || "Compiled methodology template";
  const shortDescription =
    typeof meta.metadata === "object" &&
    meta.metadata &&
    "short-description" in (meta.metadata as object)
      ? asString((meta.metadata as Record<string, unknown>)["short-description"])
      : "";
  const shortFromRaw =
    /short-description:\s*(.+)/i.exec(parsed.skillMd)?.[1]?.trim() ?? shortDescription;

  const seedDisciplines = disciplinesFromSkillBody(body);
  const cssTokens = extractThemeTokens(parsed.stylesCss);
  const scraped = scrapeHexFromHtml(parsed.slideHtml.map((s) => s.html));
  const themeTokens = { ...scraped, ...cssTokens };
  const theme = themeGuess(themeTokens);

  const seeded: SlotMapping[] = [];
  const excerpts: string[] = [];
  if (parsed.slideHtml.length) {
    parsed.slideHtml.forEach((slide, i) => {
      const fileName = slide.path.split("/").pop() ?? `slide-${i + 1}.html`;
      const title = slideTitleFromHtml(slide.html, fileName.replace(/\.html$/i, ""));
      excerpts.push(excerptOf(slide.html.replace(/<[^>]+>/g, " ")));
      seeded.push(
        mapSlot({
          n: i + 1,
          title,
          sourceFile: fileName,
          html: slide.html,
          objectTypes: objectTypesInHtml(slide.html),
        })
      );
    });
  } else if (runtime.structureRows.length) {
    runtime.structureRows.forEach((row, i) => {
      const n = Number(String(row.n).split("-")[0]) || i + 1;
      excerpts.push(excerptOf(row.purpose));
      seeded.push(
        mapSlot({
          n,
          title: row.page,
          sourceFile: `runtime:${row.n}`,
          html: row.purpose,
          objectTypes: {},
        })
      );
    });
  } else if (parsed.manifest?.playlist?.length) {
    parsed.manifest.playlist.forEach((file, i) => {
      excerpts.push(excerptOf(file));
      seeded.push(
        mapSlot({
          n: i + 1,
          title: file.replace(/\.html$/i, ""),
          sourceFile: file,
          html: file,
          objectTypes: {},
        })
      );
    });
  }

  const interpreted = await interpretDeck({
    deckTitle: displayName,
    sourceKind: "zip",
    slides: seeded.map((heuristic, i) => ({
      n: heuristic.n,
      rawTitle: heuristic.title,
      excerpt: excerpts[i] ?? "",
      heuristic,
    })),
    seed: {
      corePrinciple: runtime.corePrinciple,
      disciplines: seedDisciplines,
      intake: runtime.intake,
      bans: runtime.bans,
    },
  });

  const slots = interpreted.slots;
  const counts = {
    supported: slots.filter((s) => s.fit === "supported").length,
    approximate: slots.filter((s) => s.fit === "approximate").length,
    unsupported: slots.filter((s) => s.fit === "unsupported").length,
  };

  const mismatchReport = [
    ...buildMismatchReport(slots),
    interpreted.mode === "openai"
      ? `Interpreted with OpenAI (${interpreted.model}).`
      : `Heuristic only${interpreted.error ? `: ${interpreted.error}` : ""}.`,
  ];
  const outlineSeed = buildOutlineSeed(slots);
  const disciplines = interpreted.disciplines;
  const intake = interpreted.intake;
  const bans = interpreted.bans;
  const corePrinciple = interpreted.corePrinciple;

  const base = {
    name,
    displayName,
    description,
    shortDescription: shortFromRaw.replace(/^["']|["']$/g, ""),
    category: asString(meta.category) || "poc",
    slideCount: slots.length,
    canvas: parsed.manifest?.canvas ?? { width: 1920, height: 1080 },
    corePrinciple,
    disciplines,
    intake,
    checks: runtime.checks,
    bans,
    themeTokens: theme,
    slots,
    counts,
    interpretation: interpreted.mode,
    interpretationModel: interpreted.model,
    interpretationError: interpreted.error,
  };

  const previewMarkdown = buildPreviewMarkdown({ ...base, mismatchReport });
  const skillMarkdown = buildSkillMarkdown({
    name,
    displayName,
    description,
    corePrinciple,
    disciplines,
    intake,
    checks: runtime.checks,
    bans,
    slots,
    theme,
  });

  return {
    ...base,
    previewMarkdown,
    skillMarkdown,
    outlineSeed,
    mismatchReport,
    interpretation: interpreted.mode,
    interpretationModel: interpreted.model,
    interpretationError: interpreted.error,
  };
}
