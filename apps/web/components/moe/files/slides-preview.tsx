"use client";

/**
 * The slides' preview in Moe's panel: the pages of the slide plan, drawn from the same laid-out elements the
 * PowerPoint is built from (design/render.tsx), as soon as the plan is checked. Small pages in a row; a click shows
 * one at full panel width.
 */

import { useEffect, useState } from "react";
import { SLIDE_H, SLIDE_W } from "@simplesurface/shared/design";
import { apiGetSlidesPreview, type SlidePreviewPage } from "@/lib/api-files";
import { DesignedSlide } from "@/components/slide-design/designed-slide";
import { LINK } from "@/components/moe/lead/styles";

const THUMB_W = 176;

function Page({ page, width }: { page: SlidePreviewPage; width: number }) {
  const scale = width / SLIDE_W;
  return (
    <div
      className="overflow-hidden rounded-[2px] border border-paper-parchment bg-white"
      style={{ width, height: SLIDE_H * scale }}
    >
      <div style={{ transform: `scale(${scale})`, transformOrigin: "top left" }}>
        <DesignedSlide layout={page.layout} paper="#FFFFFF" />
      </div>
    </div>
  );
}

export function SlidesPreview({ jobId, fileReady }: { jobId: string; fileReady: boolean }) {
  const [pages, setPages] = useState<SlidePreviewPage[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    apiGetSlidesPreview(jobId)
      .then((p) => live && setPages(p))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [jobId]);

  if (failed)
    return (
      <p data-testid="moe-slides-preview-failed" className="text-[12.5px] text-ink-medium">
        {fileReady
          ? "The preview couldn't be shown here; the PPTX file is ready."
          : "The preview couldn't be shown here; the PPTX file is on its way."}
      </p>
    );
  if (!pages) return null;
  const big = open !== null ? pages.find((p) => p.page === open) : null;
  return (
    <div data-testid="moe-slides-preview" className="grid gap-2">
      {big ? (
        <div className="grid gap-1">
          <Page page={big} width={Math.min(560, SLIDE_W)} />
          <button
            type="button"
            className={`${LINK} justify-self-start`}
            onClick={() => setOpen(null)}
          >
            Back to all {pages.length} slides
          </button>
        </div>
      ) : (
        <ul className="flex gap-2 overflow-x-auto pb-1" aria-label="Slides">
          {pages.map((p) => (
            <li key={p.page} className="flex-shrink-0">
              <button
                type="button"
                aria-label={`Slide ${p.page}`}
                data-testid="moe-slides-preview-page"
                className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
                onClick={() => setOpen(p.page)}
              >
                <Page page={p} width={THUMB_W} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
