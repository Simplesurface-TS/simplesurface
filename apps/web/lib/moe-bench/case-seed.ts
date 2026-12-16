"use client";

/**
 * A bench case's seed (H6, shared bench.ts BenchCaseSeed), staged before its first turn: the canvas's blocks saved
 * into the fresh case workspace (the admin's own canvas there, which is the one Moe reads for their turns), and the
 * screen as the workspace facts every turn of the case sends (the canvas open or closed, the document panel). Pictures,
 * files and earlier turns a case made from a recorded turn keeps are for its reader and grader; nothing replays them.
 */

import type { BenchCaseSeed, MoeWorkspaceFacts } from "@simplesurface/shared";

import { apiFetch } from "@/lib/api";

/** The facts a seeded case's turns send; undefined when the seed says nothing of the screen (today's turns). */
export function seedFacts(seed: BenchCaseSeed | undefined): MoeWorkspaceFacts | undefined {
  const open = seed?.canvas?.open;
  if ((open === undefined || open === null) && !seed?.screen) return undefined;
  return {
    openTabs: [],
    docPanelOpen: seed?.screen?.docPanelOpen ?? false,
    canvasOpen: open ?? false,
  };
}

/** Saves the seed's canvas blocks into the case workspace (a fresh one: its first canvas version). */
export async function seedCanvas(
  workspaceId: string,
  seed: BenchCaseSeed | undefined
): Promise<void> {
  const blocks = seed?.canvas?.blocks ?? [];
  if (!blocks.length) return;
  await apiFetch<unknown>(`/workspaces/${encodeURIComponent(workspaceId)}/canvas`, {
    method: "PUT",
    body: JSON.stringify({
      blocks,
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    }),
  });
}
