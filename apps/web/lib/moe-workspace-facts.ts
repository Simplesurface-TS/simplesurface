/**
 * Release #73 — the facts about the workspace that only the web knows, sent with every Moe turn as `workspace`
 * (contract §3). The server builds the rest of Moe's briefing itself: files, report, plan, thread.
 */
import type { MoeWorkspaceFacts } from "@simplesurface/shared";
import type { OpenTab } from "@/lib/workspace-store";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TABS = 20;

export function buildWorkspaceFacts(state: {
  openTabs: readonly OpenTab[];
  docPanelOpen: boolean;
  canvasVisible: boolean;
}): MoeWorkspaceFacts {
  const openTabs = state.openTabs
    // The server checks each id; a tab that is not a stored document (a draft) has nothing to tell it.
    .filter((t) => UUID.test(t.docId))
    .slice()
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
    .slice(0, MAX_TABS)
    .map((t) => ({
      documentId: t.docId,
      lastActiveAt: new Date(t.lastActiveAt || 0).toISOString(),
    }));
  return { openTabs, docPanelOpen: state.docPanelOpen, canvasOpen: state.canvasVisible };
}
