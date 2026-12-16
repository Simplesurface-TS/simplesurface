"use client";

/**
 * AppHeaderHost — Sprint 36B layout-level visibility wrapper.
 *
 * Locked spec Q1: when the doc panel is in fullscreen editor mode
 * (`useWorkspaceStore.fullScreenEditor === true`), the entire global
 * AppHeader is hidden. This is a layout-level decision — AppHeader
 * itself stays unaware of fullscreen and renders a single fixed
 * shape — because the conditional needs to remove the header from
 * the flex column entirely, not just toggle visibility.
 *
 * Why a separate component (rather than inlining into layout.tsx):
 * the conditional needs `useWorkspaceStore`, which is a client hook.
 * The (app)/layout.tsx file is already "use client", but extracting
 * this lets layout.tsx stay narrowly focused on the shell composition
 * without growing a store dependency. It also keeps the header's
 * mount/unmount surface in one place we can test (see
 * app-header-host.test.tsx).
 *
 * Behaviour: returns null when fullScreenEditor=true, otherwise
 * renders <AppHeader /> exactly as before. Header structure is
 * unchanged — the host is purely a gate.
 */

import { useWorkspaceStore } from "@/lib/workspace-store";
import { AppHeader } from "./app-header";

export function AppHeaderHost() {
  const fullScreenEditor = useWorkspaceStore((s) => s.fullScreenEditor);
  if (fullScreenEditor) return null;
  return <AppHeader />;
}
