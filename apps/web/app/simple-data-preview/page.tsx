"use client";

import { useState } from "react";
import { BarChart3, PanelRightOpen } from "lucide-react";
import { SimpleDataPane } from "@/components/data/simple-data-pane";

/**
 * Public, authentication-free visual review surface for the simple.data pane.
 *
 * This mounts the REAL <SimpleDataPane />, not a mock — the previous "mock"
 * wording predated the pane being wired up and misled a reviewer into assuming
 * the page made no API calls. It does: the pane fetches /api/data/* from the
 * API service, which authenticates every route in its own plugin. Signed out,
 * the shell and empty states render and the data calls 401; signed in, it is
 * the live pane.
 */
export default function SimpleDataPreviewPage() {
  const [open, setOpen] = useState(true);

  return (
    <main className="min-h-screen overflow-hidden bg-paper-cream text-ink-dark">
      <header className="flex h-12 items-center border-b border-paper-parchment bg-paper-white px-4">
        <span className="text-sm font-semibold tracking-tight">simplesurface</span>
        <span className="mx-3 h-4 w-px bg-paper-parchment" />
        <span className="text-xs text-ink-light">Workspace preview</span>
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="ml-auto inline-flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-ink-medium hover:bg-paper-sand"
        >
          <PanelRightOpen size={15} />
          simple.data
        </button>
      </header>

      <section className="flex min-h-[calc(100vh-3rem)] items-center justify-center p-10 pr-[420px]">
        <div className="max-w-xl text-center">
          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-accent-amber/15 text-accent-amber-dark">
            <BarChart3 size={24} />
          </span>
          <h1 className="mt-4 text-2xl font-semibold tracking-tight">
            A workspace-native data panel
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-ink-medium">
            This preview demonstrates how simple.data will sit beside research, documents, and the
            canvas.
          </p>
        </div>
      </section>

      {open && <SimpleDataPane onClose={() => setOpen(false)} />}
    </main>
  );
}
