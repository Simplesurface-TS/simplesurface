"use client";

import { usePathname } from "next/navigation";
import { AppSidebar } from "@/components/shell/app-sidebar";
import { AppHeaderHost } from "@/components/shell/app-header-host";
import { ImpersonationBanner } from "@/components/shell/impersonation-banner";
import { ConsentGate } from "@/components/shell/consent-gate";
import { BusyLine } from "@/components/shell/busy-line";
import { TeamPanelHost } from "@/components/collab/team";
import { PendingJoinResume } from "@/components/collab/pending-join";
import { FeedbackDialog } from "@/components/comms/feedback-dialog";
import { NoticeLine } from "@/components/comms/notice-line";

/**
 * Sprint 7: `<AuthGuard>` is gone — `clerkMiddleware()` in
 * `middleware.ts` gates every `(app)` route at the edge, so an
 * unauthenticated user never reaches this layout. Removing the
 * client-side guard also removes the hydration flash that
 * preceded every app page load.
 *
 * Sprint 24 — left-column consolidation. Pre-24 the body had two
 * adjacent columns: a 32px UtilityRail (Trash icon at the bottom)
 * and the AppSidebar (with its own collapse toggle). They served
 * overlapping nav purposes and consumed more horizontal space than
 * necessary. The rail is gone; its sole inhabitant (Recently Deleted)
 * moved into the unified sidebar's footer, and the sidebar collapse
 * toggle moved to the header (left of the workspace title) where
 * conventional UX expects it. Net: one left column, more canvas room.
 *
 * Sprint 36B — header gating: AppHeader is wrapped in AppHeaderHost
 * so the doc panel's fullscreen editor mode (`fullScreenEditor=true`)
 * removes the global header entirely. Locked-spec Q1 — the canvas
 * + doc-panel surface deserves the full vertical viewport when the
 * analyst pushes a doc to fullscreen.
 */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  // Home v3 — Home is full width: no sidebar there. Round 2: the sidebar lists the open workspace's documents
  // only, so it shows inside a workspace and nowhere else (settings, billing and the rest have nothing to list;
  // the top-bar switcher moves between workspaces everywhere).
  const pathname = usePathname();
  const inWorkspace = Boolean(pathname?.startsWith("/workspace/"));
  return (
    <div className="flex flex-col h-screen overflow-hidden">
      {/* Sprint 19 PR 3 — amber "Impersonating X" banner. Renders
          nothing for non-admins and for admins who aren't currently
          impersonating; otherwise pinned to the top of the shell
          above the global header. */}
      {/* Review M4: the consent step covers the app until Terms + Privacy are agreed, and the app stays inert
          until the check has answered (it wraps the shell without adding a layout box). */}
      <ConsentGate>
        {/* An invite link opened before sign-in: on to /join, wherever sign-up landed them (0144). */}
        <PendingJoinResume />
        <ImpersonationBanner />
        <AppHeaderHost />
        {/* Collaboration S2: one line while the server asks the app to wait; nothing otherwise. */}
        <BusyLine />
        {/* Comms: a posted service problem, one line; the feedback dialog, opened from the menu or an answer. */}
        <NoticeLine />
        <FeedbackDialog />
        <div className="relative flex-1 flex min-h-0 overflow-hidden">
          {inWorkspace ? <AppSidebar /> : null}
          <div className="flex-1 flex flex-col min-w-0 overflow-auto">{children}</div>
          {/* Team: the panel over whatever is open (full-screen editor included), and the unread poller. */}
          {inWorkspace ? <TeamPanelHost /> : null}
        </div>
      </ConsentGate>
    </div>
  );
}
