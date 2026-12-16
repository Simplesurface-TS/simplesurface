/**
 * The PowerPoint, built on the server from the same laid-out slides the preview draws (the design library's
 * SlideLayout elements). Moved from the browser-only exporter (apps/web/components/mockup-report/design/
 * export-design-pptx.ts, since deleted). Each page's elements are drawn by simpleslides/pptx-draw.ts (native charts and
 * tables, text boxes at the measured widths, shapes, Lucide icons), set in the page's font.
 *
 * Deterministic: the same plan gives the same slides, so editing one slide leaves every other slide as it was.
 */
import pptxgenModule from "pptxgenjs";
import {
  DEFAULT_SLIDE_FONT,
  hex,
  SLIDE_H,
  SLIDE_W,
  type SlideLayout,
} from "@simplesurface/shared/design";
import { drawElements } from "../simpleslides/pptx-draw.js";

// pptxgenjs ships CJS and ESM builds; tsx takes the CJS one, where the class sits on `.default`.
const PptxGen = ((pptxgenModule as unknown as { default?: unknown }).default ??
  pptxgenModule) as typeof pptxgenModule;

export const PPTX_MIME =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/** One page of the file: its laid-out elements and its speaker notes. */
export type PptxPage = { layout: SlideLayout; notes?: string };

/** The .pptx of the pages, in order. */
export async function buildPptx(
  pages: readonly PptxPage[],
  meta: { title: string }
): Promise<Buffer> {
  const pres = new PptxGen();
  pres.defineLayout({ name: "SS_WIDE", width: SLIDE_W / 72, height: SLIDE_H / 72 });
  pres.layout = "SS_WIDE";
  pres.title = meta.title;
  pres.author = "Simplesurface";
  pres.company = "Simplesurface";
  for (const p of pages) {
    const slide = pres.addSlide();
    slide.background = { color: hex(p.layout.paper ?? "#FFFFFF") };
    drawElements(slide, p.layout.elements, p.layout.font ?? DEFAULT_SLIDE_FONT);
    if (p.notes) slide.addNotes(p.notes);
  }
  return (await pres.write({ outputType: "nodebuffer" })) as Buffer;
}
