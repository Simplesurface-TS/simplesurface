"use client";

/**
 * "Sample deck: draft vs live" in Tests & evals, shown while the caller has a draft of the slide theme
 * (skill:design/theme/SKILL.md): the sample deck laid out with the live theme and with the draft, slide by slide side
 * by side. Nothing checks the theme; this is where a bad colour or font shows before publish.
 */

import { useMemo } from "react";

import { Banner, Caps } from "./bench-ui";
import type { ContentStore } from "@/lib/moe-bench/content-api";
import { SlidePage } from "@/lib/moe-bench/job-output";
import {
  SLIDE_THEME_KEY,
  THEME_SAMPLE_COPY,
  sideOf,
  themeTexts,
  type ThemeSide,
} from "@/lib/moe-bench/theme-sample";

const THUMB_W = 260;

function Side({ side, label }: { side: ThemeSide; label: string }) {
  if ("error" in side)
    return (
      <Banner tone="red">{THEME_SAMPLE_COPY.unreadable(label.toLowerCase(), side.error)}</Banner>
    );
  return null;
}

export function ThemeSamplePanel({ store }: { store: ContentStore }) {
  const row = store.data?.keys.find((k) => k.key === SLIDE_THEME_KEY);
  const { live, draft } = themeTexts(row);
  const repo = row?.default;
  const liveSide = useMemo(() => (row ? sideOf(live, repo) : null), [row, live, repo]);
  const draftSide = useMemo(() => (draft !== null ? sideOf(draft, repo) : null), [draft, repo]);
  if (!row || !liveSide) return null;

  return (
    <section
      aria-label={THEME_SAMPLE_COPY.title}
      data-testid="theme-sample"
      className="flex flex-col gap-2 border-t border-[var(--bench-line)] pt-3"
    >
      <h3 className="m-0 text-sm font-semibold">{THEME_SAMPLE_COPY.title}</h3>
      <p className="m-0 text-xs text-[var(--bench-ink-3)]">{THEME_SAMPLE_COPY.here}</p>
      {!draftSide ? (
        <p data-testid="theme-sample-no-draft" className="m-0 text-xs text-[var(--bench-ink-3)]">
          {THEME_SAMPLE_COPY.noDraft}
        </p>
      ) : (
        <>
          <Side side={liveSide} label={THEME_SAMPLE_COPY.live} />
          <Side side={draftSide} label={THEME_SAMPLE_COPY.draft} />
          {"pages" in liveSide && "pages" in draftSide ? (
            <div className="grid grid-cols-2 gap-x-4 gap-y-3" data-testid="theme-sample-pairs">
              <Caps>{THEME_SAMPLE_COPY.live}</Caps>
              <Caps>{THEME_SAMPLE_COPY.draft}</Caps>
              {liveSide.pages.map((p, i) => {
                const d = draftSide.pages[i];
                return [
                  <SlidePage key={`l${p.page}`} page={p} width={THUMB_W} />,
                  d ? (
                    <SlidePage key={`d${d.page}`} page={d} width={THUMB_W} />
                  ) : (
                    <span key={`d${i}`} />
                  ),
                ];
              })}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
