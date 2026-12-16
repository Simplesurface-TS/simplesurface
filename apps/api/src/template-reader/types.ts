/** POC types for the Genspark-style template → Classic skill compiler. */

export type Fit = "supported" | "approximate" | "unsupported";

export type InterpretationMode = "openai" | "heuristic";

export type SlotMapping = {
  n: number;
  title: string;
  sourceFile: string;
  fit: Fit;
  /** PPTX only: the slide's own section label as written ("01 · ENGAGEMENT"; template-frame.ts). */
  eyebrow?: string;
  classic: {
    skeleton?: string;
    blocks?: string[];
    message?: string;
    note: string;
  };
};

export type TemplateCompileResult = {
  name: string;
  displayName: string;
  description: string;
  shortDescription: string;
  category: string;
  slideCount: number;
  canvas: { width: number; height: number } | null;
  corePrinciple: string | null;
  disciplines: string[];
  intake: string[];
  checks: string[];
  bans: string[];
  themeTokens: Record<string, string>;
  /** PPTX only: the template's look as read (template-look.ts), for the lab page's swatches. */
  templateLook?: TemplateLookView;
  /** PPTX only: the template's frame tokens (template-frame.ts), carried on the lab record beside the look's. */
  frameTokens?: Record<string, string>;
  /** PPTX only: the frame as read, with where each field came from, for the lab page. */
  templateFrame?: TemplateFrameView;
  slots: SlotMapping[];
  counts: { supported: number; approximate: number; unsupported: number };
  /** Human-readable "what I learned". */
  previewMarkdown: string;
  /** Skill body for a private Classic overlay (not published). */
  skillMarkdown: string;
  /** Outline rows the deck card could seed from. */
  outlineSeed: { title: string; message?: string }[];
  /** Gaps called out for the analyst. */
  mismatchReport: string[];
  /** Whether OpenAI enriched the slots, or heuristics only. */
  interpretation: InterpretationMode;
  /** Model id when interpretation is openai. */
  interpretationModel?: string;
  /** Short reason when falling back to heuristic. */
  interpretationError?: string;
};

/** The template's frame as the lab page shows it: the tokens, why each, and the frame a lab Make draws from them. */
export type TemplateFrameView = {
  tokens: Record<string, string>;
  reasons: Record<string, string>;
  /** Content slides read, and how many carried a section label. */
  slides: number;
  labelled: number;
};

/** The template's look as the lab page shows it: what was read, the tokens the record carries, and why. */
export type TemplateLookView = {
  source: "theme" | "painted";
  why: string;
  themePath: string | null;
  /** The theme's colour and font scheme as read (dk1…accent6, majorFont, minorFont). */
  scheme: Record<string, string>;
  /** The tokens the lab record carries (palette roles, series1–6, font, headFont, slide). */
  tokens: Record<string, string>;
  reasons: Record<string, string>;
  slide: { widthPt: number; heightPt: number } | null;
  /** Contrast fallbacks to classic, padding and the measuring note (labPaletteOf). */
  notes: string[];
  /** The font text is measured with when the template's has no width table; null when it has one. */
  measureFont: string | null;
};
