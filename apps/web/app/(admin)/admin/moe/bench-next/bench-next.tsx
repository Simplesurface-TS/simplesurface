"use client";

/**
 * The new Moe Bench (B2, 28 Oct 2026): three screens (Edit & publish, Check a run, Design), and Looks (S6: the decks'
 * looks, added, checked and published many at a time). The screens take their data
 * as props from their data containers (page.tsx): Edit & publish (B3), Check a run (B4) and Design (B5a), all wired.
 *
 * The header says whether this account can publish (the content keys' `canPublish`). Under it: the content store's
 * banners (routes failed or missing, the store off).
 *
 * All three screens stay mounted and the tab bar shows one (the `hidden` attribute), so each keeps what you did on it
 * when you switch away and back, as in the mock-up.
 */

import { useEffect, useState } from "react";
import "./bench-next.css";
import { DesignScreen } from "./design-screen";
import { entryOf } from "./edit-data";
import { EditScreen } from "./edit-screen";
import { LooksScreen } from "./looks-screen";
import { RunsScreen } from "./runs-screen";
import type { BenchNextData } from "./types";

type Tab = "edit" | "runs" | "design" | "looks";

const TABS: { id: Tab; label: string }[] = [
  { id: "edit", label: "Edit & publish" },
  { id: "runs", label: "Check a run" },
  { id: "design", label: "Design" },
  { id: "looks", label: "Looks" },
];

const screenClass =
  "grid min-h-0 flex-1 grid-cols-[290px_minmax(0,1fr)_360px] gap-[14px] px-4 py-[14px] max-[1180px]:grid-cols-[240px_minmax(0,1fr)_300px] max-[1180px]:gap-2.5 max-[1180px]:p-2.5";

/** The key Edit & publish opens on. */
const FIRST_KEY = "prompt:slides.SECTION_ROLE";

export const HOST_COPY = {
  canPublish: "Can publish",
  cantPublish: "Can edit, can't publish",
  error: (e: string) => `Couldn't read Moe's keys: ${e}`,
  missing: "The content routes aren't on this server, so nothing can be edited here.",
  storeOff:
    "The content store is off on this server: Moe uses the built-in defaults, and nothing publishes from here.",
  tryAgain: "Try again",
} as const;

function Banner({ children, tone = "bad" }: { children: React.ReactNode; tone?: "bad" | "warn" }) {
  return (
    <div
      role={tone === "bad" ? "alert" : "status"}
      className={`flex flex-none items-center gap-3 border-b border-paper-parchment px-5 py-1.5 text-[12.5px] ${
        tone === "bad"
          ? "bg-[var(--bn-bad-tint)] text-[var(--bn-bad-ink)]"
          : "bg-accent-amber/16 text-[var(--bn-draft-ink)]"
      }`}
    >
      {children}
    </div>
  );
}

export function BenchNext({ data }: { data: BenchNextData }) {
  const [tab, setTab] = useState<Tab>("edit");
  const [currentKey, setCurrentKey] = useState(FIRST_KEY);
  const [query, setQuery] = useState("");
  const [currentRun, setCurrentRun] = useState(data.runs.runs[0]?.id ?? "");
  const store = data.edit.store;
  const canPublish = store.data?.canPublish === true;

  // `?run=<id>` opens that run on Check a run (the old Bench's "Watch on bench" links, re-pointed later).
  useEffect(() => {
    const run = new URLSearchParams(window.location.search).get("run");
    if (!run) return;
    setCurrentRun(run);
    setTab("runs");
  }, []);

  const openKey = (id: string) => {
    setCurrentKey(entryOf(id));
    setTab("edit");
  };
  const openRun = (id: string) => {
    setCurrentRun(id);
    setTab("runs");
  };

  return (
    <div className="bench-next flex h-full min-h-0 flex-col bg-paper-cream font-body text-[13px] leading-[1.45] text-ink-black">
      <header className="flex h-14 flex-none items-center gap-5 border-b border-paper-parchment bg-paper-white px-5 max-[1180px]:gap-[14px]">
        <div className="flex flex-col leading-[1.2]">
          <h1 className="m-0 font-display text-[16px] font-semibold! leading-[1.2]">Moe Bench</h1>
          <span className="text-[12px] text-ink-medium max-[1180px]:hidden">
            Change what Moe says and does, see it on a real run, publish.
          </span>
        </div>
        <div
          className="flex gap-0.5 rounded-lg bg-paper-sand p-[3px]"
          role="tablist"
          aria-label="Bench areas"
        >
          {TABS.map((t) => {
            const on = t.id === tab;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`bn-tab-${t.id}`}
                aria-selected={on}
                aria-controls={`bn-screen-${t.id}`}
                onClick={() => setTab(t.id)}
                className={`whitespace-nowrap rounded-md border-0 px-[14px] py-1.5 ${
                  on
                    ? "bg-block-bg font-semibold text-ink-black shadow-elevation-1"
                    : "bg-transparent font-medium text-ink-dark"
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>
        <div className="flex-1" />
        {store.data ? (
          <div className="whitespace-nowrap text-right text-[12px] leading-[1.3] text-ink-dark">
            {canPublish ? HOST_COPY.canPublish : HOST_COPY.cantPublish}
          </div>
        ) : null}
      </header>
      {store.status === "error" ? (
        <Banner>
          {HOST_COPY.error(store.error ?? "")}
          <button type="button" className="underline" onClick={() => void store.refresh()}>
            {HOST_COPY.tryAgain}
          </button>
        </Banner>
      ) : store.status === "missing" ? (
        <Banner>{HOST_COPY.missing}</Banner>
      ) : store.data && !store.data.storeOn ? (
        <Banner tone="warn">{HOST_COPY.storeOff}</Banner>
      ) : null}

      <div
        id="bn-screen-edit"
        role="tabpanel"
        aria-labelledby="bn-tab-edit"
        hidden={tab !== "edit"}
        className={screenClass}
      >
        <EditScreen
          data={data.edit}
          currentKey={currentKey}
          query={query}
          onQuery={setQuery}
          onOpenKey={openKey}
          onOpenRun={openRun}
        />
      </div>
      <div
        id="bn-screen-runs"
        role="tabpanel"
        aria-labelledby="bn-tab-runs"
        hidden={tab !== "runs"}
        className={screenClass}
      >
        <RunsScreen
          data={data.runs}
          currentRun={currentRun}
          onOpenRun={setCurrentRun}
          onOpenKey={openKey}
        />
      </div>
      <div
        id="bn-screen-design"
        role="tabpanel"
        aria-labelledby="bn-tab-design"
        hidden={tab !== "design"}
        className={screenClass}
      >
        <DesignScreen data={data.design} canPublish={canPublish} />
      </div>
      <div
        id="bn-screen-looks"
        role="tabpanel"
        aria-labelledby="bn-tab-looks"
        hidden={tab !== "looks"}
        className={screenClass}
      >
        <LooksScreen data={data.looks} canPublish={canPublish} />
      </div>
    </div>
  );
}
