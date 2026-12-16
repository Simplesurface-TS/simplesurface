import {
  buildMismatchReport,
  buildOutlineSeed,
  buildPreviewMarkdown,
  buildSkillMarkdown,
} from "./emit-skill.js";
import { excerptOf, interpretDeck } from "./interpret.js";
import { mapSlot } from "./match-capabilities.js";
import { parsePptx, slideHaystack } from "./parse-pptx.js";
import { labPaletteOf, readTemplateLook } from "./template-look.js";
import { labFrameOf, readTemplateFrame } from "./template-frame.js";
import type { SlotMapping, TemplateCompileResult, TemplateLookView } from "./types.js";
import { slideTheme } from "../slide-maker/theme.js";

function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 64) || "pptx-template"
  );
}

function inferDisciplines(slots: SlotMapping[]): string[] {
  const titles = slots.map((s) => s.title.toLowerCase());
  const out: string[] = [];
  if (titles.some((t) => /exec|summary|thesis|key find/.test(t))) {
    out.push("Lead with a claim or executive summary before detail.");
  }
  if (titles.some((t) => /recommend|implication|so what|next step/.test(t))) {
    out.push("Close with a recommendation or implication, not a data dump.");
  }
  if (
    slots.some((s) => (s.classic.blocks ?? []).some((b) => /column|bar|line|donut|table/.test(b)))
  ) {
    out.push("Prefer one exhibit per slide; put the claim in the title.");
  }
  if (!out.length) {
    out.push("One claim per slide; titles should make the argument when read alone.");
  }
  return out.slice(0, 4);
}

function objectTypesFromSlide(s: {
  tables: unknown[];
  charts: unknown[];
  texts: unknown[];
}): Record<string, number> {
  return {
    table: s.tables.length,
    chart: s.charts.length,
    textbox: Math.max(1, s.texts.length),
    shape: 0,
  };
}

function heuristicSlots(parsed: ReturnType<typeof parsePptx>): {
  slots: SlotMapping[];
  excerpts: string[];
} {
  const excerpts: string[] = [];
  const slots = parsed.slides.map((slide) => {
    const hay = slideHaystack(slide);
    excerpts.push(excerptOf(hay));
    const mapped = mapSlot({
      n: slide.n,
      title: slide.title || `Slide ${slide.n}`,
      sourceFile: `slide${slide.n}.xml`,
      html: hay,
      objectTypes: objectTypesFromSlide(slide),
    });
    // PPTX-specific cues when the genre rules miss.
    if (
      slide.charts.length &&
      mapped.fit === "approximate" &&
      /default panel/i.test(mapped.classic.note)
    ) {
      const type = slide.charts[0]?.type || "column";
      const block =
        type === "bar"
          ? "bar_ranked"
          : type === "pie" || type === "doughnut"
            ? "donut"
            : type === "line"
              ? "line"
              : type === "scatter"
                ? "scatter"
                : "column";
      return {
        ...mapped,
        fit: "supported" as const,
        classic: {
          skeleton: "panel",
          blocks: [block],
          message: "magnitude",
          note: `Native ${type} chart → Classic ${block} when series fit SHAPE limits.`,
        },
      };
    }
    if (
      slide.tables.length &&
      mapped.fit === "approximate" &&
      /default panel/i.test(mapped.classic.note)
    ) {
      return {
        ...mapped,
        fit: "supported" as const,
        classic: {
          skeleton: "full",
          blocks: ["table"],
          message: "structure",
          note: "Native table → Classic table when ≤8 rows / region column caps.",
        },
      };
    }
    if (slide.n === 1 && /cover|title|agenda/i.test(slide.title + hay.slice(0, 200))) {
      return {
        ...mapped,
        fit: "supported" as const,
        classic: {
          note: "Cover/title treated as Classic cover chrome.",
        },
      };
    }
    return mapped;
  });
  return { slots, excerpts };
}

/** Compile an uploaded PPTX into the same Classic template spec as the zip path. */
export async function compileTemplatePptx(
  bytes: Uint8Array,
  filename: string
): Promise<TemplateCompileResult> {
  const parsed = parsePptx(bytes, filename);
  const name = slugify(parsed.title);
  const displayName = parsed.title;

  const { slots: seeded, excerpts } = heuristicSlots(parsed);
  const seedDisciplines = inferDisciplines(seeded);
  const seedIntake = [
    "What argument should this deck make for a new topic?",
    "Which slides are fixed chrome vs content that should regenerate?",
  ];
  const seedBans = [
    "Do not promise custom masters, logos-as-layout, or pixel-faithful reconstruction of the uploaded PPTX.",
  ];
  const seedPrinciple =
    "Infer reusable look and slot structure from the uploaded deck; map only onto Classic skeletons and blocks.";

  const interpreted = await interpretDeck({
    deckTitle: displayName,
    sourceKind: "pptx",
    slides: seeded.map((heuristic, i) => ({
      n: heuristic.n,
      rawTitle: heuristic.title,
      excerpt: excerpts[i] ?? "",
      heuristic,
    })),
    seed: {
      corePrinciple: seedPrinciple,
      disciplines: seedDisciplines,
      intake: seedIntake,
      bans: seedBans,
    },
  });

  // The template's frame (template-frame.ts): title, label, rules, footer, cover. Each slot keeps its own label.
  const frame = readTemplateFrame(bytes);
  const slots = interpreted.slots.map((s) =>
    frame.labels[String(s.n)] ? { ...s, eyebrow: frame.labels[String(s.n)] } : s
  );
  const counts = {
    supported: slots.filter((s) => s.fit === "supported").length,
    approximate: slots.filter((s) => s.fit === "approximate").length,
    unsupported: slots.filter((s) => s.fit === "unsupported").length,
  };

  // The template's look, read by code (template-look.ts): the scheme of the first master's theme, or the colours the
  // slides paint when they never use the scheme. Its tokens ride the lab record into a lab Make.
  // Its page colour is the frame's (a dark template's look is read against its dark page).
  const look = readTemplateLook(bytes, frame.tokens.paper);
  const theme = look.tokens;
  const drawn = labPaletteOf(theme, slideTheme("classic"), frame.tokens, labFrameOf);
  const templateLook: TemplateLookView = {
    source: look.source,
    why: look.why,
    themePath: look.themePath,
    scheme: look.scheme,
    tokens: look.tokens,
    reasons: look.reasons,
    slide: look.slide,
    notes: drawn?.notes ?? [],
    measureFont: drawn?.palette.measureFont ?? null,
  };

  const mismatchReport = [
    ...buildMismatchReport(slots),
    `Source PPTX has ${parsed.layoutCount} layout(s) and ${parsed.masterCount} master(s); Classic will not reproduce custom masters.`,
    `Look read from ${look.source === "painted" ? "the colours the slides paint" : "the theme"}: ${look.why}`,
    interpreted.mode === "openai"
      ? `Interpreted with OpenAI (${interpreted.model}).`
      : `Heuristic only${interpreted.error ? `: ${interpreted.error}` : ""}.`,
  ];
  const outlineSeed = buildOutlineSeed(slots);
  const description = `Compiled from uploaded PPTX “${filename}” (${parsed.slides.length} slides). Look and structure inferred for Classic; freeform masters are not replayed.`;
  const disciplines = interpreted.disciplines;
  const intake = interpreted.intake;
  const bans = interpreted.bans;
  const corePrinciple = interpreted.corePrinciple;
  const checks = [
    "Every figure on a content slide must come from cited material (Classic figure checks).",
    "Do not invent layouts outside the Classic inventory.",
  ];

  const base = {
    name,
    displayName,
    description,
    shortDescription: "PPTX → Classic skill draft (POC)",
    category: "pptx-poc",
    slideCount: slots.length,
    canvas: parsed.canvas,
    corePrinciple,
    disciplines,
    intake,
    checks,
    bans,
    themeTokens: theme,
    templateLook,
    frameTokens: frame.tokens,
    templateFrame: {
      tokens: frame.tokens,
      reasons: frame.reasons,
      slides: frame.slides.filter((s) => s.n !== 1 && s.title).length,
      labelled: Object.keys(frame.labels).length,
    },
    slots,
    counts,
    interpretation: interpreted.mode,
    interpretationModel: interpreted.model,
    interpretationError: interpreted.error,
  };

  return {
    ...base,
    previewMarkdown: buildPreviewMarkdown({ ...base, mismatchReport }),
    skillMarkdown: buildSkillMarkdown({
      name,
      displayName,
      description,
      corePrinciple,
      disciplines,
      intake,
      checks,
      bans,
      slots,
      theme,
    }),
    outlineSeed,
    mismatchReport,
  };
}
