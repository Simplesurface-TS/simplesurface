"use client";

/**
 * Global application header. Top bar B, "Three zones" (CEO's pick, 4 Nov 2026; mock-up header-mockup.html §B):
 *
 *   | ◐ / Workspace name ▾ [Can view] |  [Moe|Documents ┊ Canvas|simple.data|Sources]  | [Shared n][faces n][Share] [Search] (me) |
 *     LEFT: where you are               CENTRE: what's open                               RIGHT: who's here, and you
 *
 *   LEFT   — the mark (the wordmark too on Home and in the demo), "/" and the workspace switcher. The left and right
 *            zones share what the centre leaves (flex 1 1 0), so the name has room to read; the old fixed 256px band
 *            (lined up with the sidebar) is gone. The Can view pill sits with the name.
 *   CENTRE — the five panel toggles as ONE segmented control, in today's order, a divider after the first two. Words at
 *            1280px and up, icons below; aria-label and title always carry the word and the shortcut. Inside a
 *            workspace only (the demo shows its chat toggle). Each toggle can be hidden from the bar (right-click, or
 *            the context-menu key); "Show all panels" in the account menu brings them back (lib/bar-panels.ts). A
 *            hidden panel still opens by its shortcut.
 *   FOOT   — the light/dark switch is not in the bar (signed in). In a workspace, Help, Send feedback and light/dark
 *            sit at the foot of the left panel only (app-sidebar.tsx; the drawer on a phone). On the pages without a
 *            left panel they are in the account menu. The demo keeps its switch in the bar (it has no account menu).
 *   PHONE  — under 640px (signed in) Search and the notices bell leave the bar for the account menu ("Search",
 *            "Notices n"), and the bell's unread dot sits on the account button; the panel toggles, Shared, Team (one
 *            icon for the faces), Share and the account button stay; the "/" goes, the name truncates and the panel
 *            toggles narrow, so the workspace's name button keeps a tappable place. Nothing past the edge, nothing under the toggles, at 375px.
 *   RIGHT  — collaboration (switch on only: components/collab/header-cluster.tsx), Search (a box with the Ctrl K hint
 *            at 1280px and up, an icon below), and the account menu. The light/dark button sits in the bar for
 *            everyone, just before the account button.
 *
 * Kept from before: no bar in the full-screen editor (app-header-host.tsx); no toggles on Home; the Documents toggle
 * is always there in a workspace, whatever is open; the account button's 28px is reserved before Clerk loads; the
 * balance in US dollars ("Company balance" for an org member) and Organization only for a real org.
 */

import { AuthSlot, OPEN_APP_LABEL } from "@/components/marketing/account-links";
import { HelpIcon, openHelp } from "@/components/help/help-link";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Bookmark,
  Bell,
  Bot,
  ChartNoAxesCombined,
  CreditCard,
  Eye,
  FileText,
  LayoutGrid,
  MessageSquare,
  Moon,
  Search,
  Sun,
  Trash2,
  Wallet,
} from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  cn,
} from "@simplesurface/ui";
import { MoeIcon } from "@/components/icons/moe-icon";
import { SimplesurfaceLockup } from "@/components/icons/SimplesurfaceLockup";
import { SimplesurfaceMark } from "@/components/icons/SimplesurfaceMark";
import { UserButton, useAuth, useClerk, useUser } from "@clerk/nextjs";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useAgents } from "@/lib/agents/use-agents";
import { useCommandsStore } from "@/lib/commands-store";
import { CommandPalette } from "./command-palette";
import { openClerkAuth } from "@/lib/open-clerk-auth";
import { apiFetch } from "@/lib/api";
import { TopUpDialog } from "@/components/credits/top-up-dialog";
import { useCreditBalance } from "@/lib/use-credit-balance";
import { formatBalanceDisplay } from "@/lib/credit-balance-display";
import { formatDollars } from "@/lib/money-format";
import { ACCOUNT_COPY, HEADER_COPY } from "@/lib/home/home-copy";
import { WorkspaceSwitcher } from "./workspace-switcher";
import { BinDialog } from "./workspace-library-dialogs";
import { CollabHeaderCluster, CollabViewPill } from "@/components/collab/header-cluster";
import { initialsOf } from "@/components/collab/parts";
import { accentFor, useCollab } from "@/lib/collab/use-collab";
import { useBarPanels, type BarPanel } from "@/lib/bar-panels";
import { NoticeBell, NoticesDialog, useUnreadNotices } from "@/components/comms/notice-bell";
import { NARROW_PHONE_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { FEEDBACK_COPY, NOTICE_COPY, openFeedback } from "@/lib/comms";

/**
 * Walk P3 + bug 2 — Clerk's account menu in dark mode.
 *
 * Clerk's `variables` take literal colours, not CSS custom properties, so these mirror the `.dark` tokens in
 * styles/globals.css (paper-white, ink-black, ink-medium, paper-sand, accent-amber). The menu UI is served by
 * Clerk at runtime and its current version reads `colorForeground` / `colorMutedForeground` (the older
 * `colorText` / `colorTextSecondary` are kept for an older UI): with only the old names the name, email and
 * "Secured by Clerk" kept Clerk's default near-black on our dark menu (1.08:1). The `elements` classes pin those
 * three to our theme tokens whichever names the served UI reads (the footer's children are covered in
 * styles/globals.css).
 */
export const CLERK_MENU_DARK = {
  variables: {
    colorBackground: "#1c1a17",
    colorForeground: "#e8e0d4",
    colorMutedForeground: "#9a9286",
    colorText: "#e8e0d4",
    colorTextSecondary: "#9a9286",
    colorNeutral: "#e8e0d4",
    colorPrimary: "#e0b84d",
    colorInput: "#2c2820",
    colorInputForeground: "#e8e0d4",
    colorInputBackground: "#2c2820",
    colorInputText: "#e8e0d4",
  },
  elements: {
    userPreviewMainIdentifier: "!text-ink-black",
    userPreviewSecondaryIdentifier: "!text-ink-medium",
    userButtonPopoverFooter: "!text-ink-medium",
  },
} as const;

interface AppHeaderProps {
  demoMode?: boolean;
  onDemoGate?: () => void;
  onDemoHome?: () => void;
  onDemoSignIn?: () => void;
  onDemoSignUp?: () => void;
  onDemoMoeToggle?: () => void;
}

const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/$/, "");
function appHref(path: string): string {
  return APP_URL ? `${APP_URL}${path}` : path;
}

/**
 * Top bar B — the account avatar in our colours. Clerk's own default picture (its purple initial) gives way to our
 * initials on the person's accent (the four the collaboration faces use), drawn under Clerk's button in the reserved
 * 28px slot; a photo the person uploaded still shows. The button keeps Clerk's menu.
 */
const AVATAR_ELEMENTS = {
  userButtonTrigger:
    "!rounded-full focus:!shadow-none focus-visible:!ring-2 focus-visible:!ring-accent-amber/30",
  userButtonAvatarBox: "!h-7 !w-7 !bg-transparent",
} as const;

/** Clerk's `appearance` for the account button: our avatar, plus the dark menu's colours in dark mode. */
function accountAppearance(darkMode: boolean, hideClerkImage: boolean) {
  const elements = {
    ...AVATAR_ELEMENTS,
    ...(hideClerkImage ? { userButtonAvatarImage: "!opacity-0" } : {}),
  };
  return darkMode
    ? {
        variables: CLERK_MENU_DARK.variables,
        elements: { ...CLERK_MENU_DARK.elements, ...elements },
      }
    : { elements };
}

/** One panel toggle in the segmented control. */
interface PanelToggle {
  id: BarPanel;
  testId: string;
  word: string;
  /** aria-label and title: the word and the shortcut. */
  label: string;
  pressed: boolean;
  onClick?: () => void;
  icon: ReactNode;
}

export function AppHeader({
  demoMode = false,
  onDemoGate,
  onDemoHome,
  onDemoSignIn,
  onDemoSignUp,
  onDemoMoeToggle,
}: AppHeaderProps = {}) {
  const darkMode = useWorkspaceStore((s) => s.darkMode);
  const toggleDarkMode = useWorkspaceStore((s) => s.toggleDarkMode);
  const activeWorkspace = useWorkspaceStore((s) => s.activeWorkspace);
  const moePanelOpen = useWorkspaceStore((s) => s.moePanelOpen);
  const toggleMoePanel = useWorkspaceStore((s) => s.toggleMoePanel);
  // PR agent-identity follow-up — with a custom agent active, the Moe toggle says that agent's name.
  // activeAgentId null (or not found) falls back to Moe.
  const activeAgentId = useWorkspaceStore((s) => s.activeAgentId);
  const { agents } = useAgents();
  const activeAgent =
    activeAgentId != null ? agents.find((a) => a.id === activeAgentId) : undefined;
  const canvasVisible = useWorkspaceStore((s) => s.canvasVisible);
  const toggleCanvas = useWorkspaceStore((s) => s.toggleCanvas);
  const collab = useCollab();
  const docPanelOpen = useWorkspaceStore((s) => s.docPanelOpen);
  const toggleDocPanel = useWorkspaceStore((s) => s.toggleDocPanel);
  // Sources Phase 1.6 — the Sources toggle opens the pane in library-list mode; citation chips flip the same flag,
  // so the pressed state matches what is on screen.
  const sourcePaneOpen = useWorkspaceStore((s) => s.sourcePaneOpen);
  const toggleSourcePane = useWorkspaceStore((s) => s.toggleSourcePane);
  const dataPanelOpen = useWorkspaceStore((s) => s.dataPanelOpen);
  const toggleDataPanel = useWorkspaceStore((s) => s.toggleDataPanel);
  const { isLoaded, isSignedIn, userId } = useAuth();
  const { user } = useUser();
  const clerk = useClerk();

  const workspaces = useCommandsStore((s) => s.workspaces);
  const loadWorkspaces = useCommandsStore((s) => s.loadWorkspaces);

  // Top bar B — the toggles this person hid from the bar (per account, in this browser: lib/bar-panels.ts).
  const hiddenPanels = useBarPanels((s) => s.hidden);
  const loadBarPanels = useBarPanels((s) => s.load);
  const hidePanel = useBarPanels((s) => s.hide);
  const showAllPanels = useBarPanels((s) => s.showAll);
  useEffect(() => {
    if (!demoMode) loadBarPanels(userId ?? null);
  }, [demoMode, userId, loadBarPanels]);

  const [paletteOpen, setPaletteOpen] = useState(false);
  // Under 640px Search and the bell move into the account menu (see PHONE above).
  const narrowPhone = useMediaQuery(NARROW_PHONE_QUERY);
  // In a workspace the left panel's foot carries Help, Send feedback and the light/dark switch (see FOOT above): the
  // same test the shell uses to mount the left panel.
  const pathname = usePathname();
  const inFoot = !demoMode && Boolean(pathname?.startsWith("/workspace/"));
  const unreadNotices = useUnreadNotices();
  const [noticesOpen, setNoticesOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // Home v3 — the account menu carries the balance, Add funds and the bin.
  const [topUpOpen, setTopUpOpen] = useState(false);
  const [binOpen, setBinOpen] = useState(false);
  const credits = useCreditBalance();
  // ⌘ on macOS, Ctrl elsewhere (cosmetic; a brief "Ctrl" on a Mac beats a placeholder during hydration).
  const [isMac, setIsMac] = useState(false);
  // Org Console (PR2) — "Organization" only for a member of a real (non-personal) org: GET /org/summary 404s for a
  // personal-org / solo user, and on that (or any) failure the entry stays hidden.
  const [orgConsoleAvailable, setOrgConsoleAvailable] = useState(false);

  useEffect(() => {
    if (typeof navigator === "undefined") return;
    const plat =
      (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
        ?.platform ?? navigator.platform;
    setIsMac(/mac/i.test(plat || ""));
  }, []);

  useEffect(() => {
    if (demoMode || !isLoaded || !isSignedIn) return;
    let cancelled = false;
    apiFetch("/org/summary")
      .then(() => {
        if (!cancelled) setOrgConsoleAvailable(true);
      })
      .catch(() => {
        if (!cancelled) setOrgConsoleAvailable(false);
      });
    return () => {
      cancelled = true;
    };
  }, [demoMode, isLoaded, isSignedIn]);

  const inWorkspace = demoMode || Boolean(activeWorkspace);
  // Home v3 — the balance in US dollars (never "credits" on screen). Hidden until provisioned.
  // Same rules as the sidebar's balance chip and Add funds button: a balance below zero reads "$0.00 ($X over)".
  const balanceDisplay =
    !demoMode && credits?.provisioned && typeof credits.balanceUsd === "number"
      ? formatBalanceDisplay(credits.balanceUsd)
      : null;
  const balanceLabel = balanceDisplay
    ? (credits?.scope === "org" ? ACCOUNT_COPY.companyBalance : ACCOUNT_COPY.balance)(
        formatDollars(balanceDisplay.display)
      ) +
      (balanceDisplay.overage !== null
        ? ACCOUNT_COPY.over(formatDollars(balanceDisplay.overage))
        : "")
    : null;
  // An org member spends the company pool: nothing for them to add. Like the sidebar, Add funds shows only once the
  // account is known to pay for itself (never while the balance loads or after it failed to load).
  const canAddFunds = !demoMode && credits !== null && (credits.scope ?? "user") === "user";

  // Sprint 12.5 1.3: hydrate the shared workspace cache once Clerk confirms the session (the sidebar reads it too).
  useEffect(() => {
    if (!isSignedIn) return;
    void loadWorkspaces();
  }, [isSignedIn, loadWorkspaces]);

  // Ctrl+K toggles the palette. Allowed even when an input is focused: an app-level navigation shortcut.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (demoMode) {
          onDemoGate?.();
          return;
        }
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [demoMode, onDemoGate]);

  const moeWord = demoMode ? HEADER_COPY.demoChat : (activeAgent?.name ?? HEADER_COPY.panels.moe);
  const toggles: PanelToggle[] = [
    {
      id: "moe",
      testId: "header-toggle-moe",
      word: moeWord,
      label: demoMode ? "Toggle chat" : `Toggle ${moeWord} (Ctrl+M)`,
      pressed: moePanelOpen,
      onClick: demoMode ? onDemoMoeToggle : toggleMoePanel,
      icon: activeAgent ? <Bot size={15} /> : <MoeIcon size={15} />,
    },
    // S4 (C) / D4 — the Documents toggle is ALWAYS here in a workspace: with nothing open the pane shows the
    // new-document panel, the three ways into a document.
    {
      id: "documents",
      testId: "header-toggle-doc",
      word: HEADER_COPY.panels.documents,
      label: `Toggle ${HEADER_COPY.panels.documents} (Ctrl+Shift+D)`,
      pressed: docPanelOpen,
      onClick: toggleDocPanel,
      icon: <FileText size={15} />,
    },
    {
      id: "canvas",
      testId: "header-toggle-canvas",
      word: HEADER_COPY.panels.canvas,
      label: `Toggle ${HEADER_COPY.panels.canvas} (Ctrl+Shift+C)`,
      pressed: canvasVisible,
      onClick: toggleCanvas,
      icon: <LayoutGrid size={15} />,
    },
    {
      id: "data",
      testId: "header-toggle-simple-data",
      word: HEADER_COPY.panels.data,
      label: `Toggle ${HEADER_COPY.panels.data}`,
      pressed: dataPanelOpen,
      onClick: toggleDataPanel,
      icon: <ChartNoAxesCombined size={15} />,
    },
    {
      id: "sources",
      testId: "header-toggle-sources",
      word: HEADER_COPY.panels.sources,
      label: `Toggle ${HEADER_COPY.panels.sources}`,
      pressed: sourcePaneOpen,
      onClick: toggleSourcePane,
      icon: <Bookmark size={15} />,
    },
  ];
  // The demo shows its chat toggle only; the app hides what this person took off the bar.
  const shownToggles = demoMode
    ? toggles.slice(0, 1)
    : toggles.filter((t) => !hiddenPanels.includes(t.id));
  // The divider sits after Moe and Documents, when something shows on both sides of it.
  const firstSecondary = shownToggles.findIndex((t) => t.id !== "moe" && t.id !== "documents");

  const searchLabel = `${HEADER_COPY.search} (${isMac ? "⌘ K" : "Ctrl+K"})`;
  const accountAccent = user?.id ? accentFor(user.id) : null;
  const accountInitials = user
    ? initialsOf(user.fullName || user.username || user.primaryEmailAddress?.emailAddress || "")
    : "";
  const ourAvatar = Boolean(user && !user.hasImage && accountAccent);

  return (
    <>
      <header
        // Sprint 39E (B3): the right gutter is the right zone's own padding; no inline paddingLeft (Wave 2.7).
        className="h-12 flex-shrink-0 flex items-center bg-paper-white border-b border-paper-parchment"
        role="banner"
      >
        {/* LEFT — where you are: the mark, "/" and the workspace's name (the switcher). */}
        <div
          data-testid="header-zone-left"
          className="flex min-w-0 flex-1 basis-0 items-center gap-0.5 pl-3 pr-2 max-sm:pl-2 max-sm:pr-1 md:pl-4"
        >
          <Link
            href={demoMode ? "#" : "/dashboard"}
            aria-label="Simplesurface"
            title="Simplesurface: go to Home"
            onClick={(event) => {
              if (!demoMode) return;
              event.preventDefault();
              onDemoHome?.();
            }}
            className="inline-flex h-10 shrink-0 items-center rounded-sm focus:outline-none focus-visible:ring-1 focus-visible:ring-accent-amber/40"
          >
            {/* Inside a workspace the mark alone: the room goes to the workspace's name. Home keeps the wordmark. */}
            {inWorkspace && !demoMode ? (
              <SimplesurfaceMark size={20} ariaLabel="" />
            ) : (
              <SimplesurfaceLockup markSize={20} wordmarkClassName="text-[15px]" />
            )}
          </Link>
          {/* Walk P6 — shown while Clerk is still loading too (signed-out is the only reason to hide it), so the
              header doesn't pop it in a second after first paint. */}
          {!demoMode && isSignedIn !== false ? (
            <WorkspaceSwitcher onFind={() => setPaletteOpen(true)} />
          ) : null}
          {collab && inWorkspace && !demoMode ? <CollabViewPill collab={collab} /> : null}
        </div>

        {/* CENTRE — what's open: the panel toggles, one segmented control (workspace only). */}
        {inWorkspace && shownToggles.length ? (
          <div data-testid="header-zone-centre" className="flex flex-none justify-center">
            <div
              role="group"
              aria-label={HEADER_COPY.panelsGroup}
              data-testid="header-panels"
              className="flex h-8 items-center gap-0.5 rounded-lg border border-paper-parchment bg-paper-white p-0.5"
            >
              {shownToggles.map((t, i) => {
                const button = (
                  <button
                    type="button"
                    onClick={t.onClick}
                    aria-pressed={t.pressed}
                    aria-label={t.label}
                    title={t.label}
                    data-testid={t.testId}
                    className={cn(
                      "flex h-[26px] w-7 max-sm:w-6 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md text-[12.5px] font-medium transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 xl:w-auto xl:px-2.5",
                      t.pressed
                        ? "bg-paper-sand text-ink-black"
                        : "text-ink-medium hover:bg-paper-sand/60 hover:text-ink-black"
                    )}
                  >
                    {/* The button's name is its label; the icon says nothing ("Moe" never before sign-in). */}
                    <span aria-hidden className="flex shrink-0">
                      {t.icon}
                    </span>
                    <span aria-hidden data-testid="header-toggle-word" className="hidden xl:inline">
                      {t.word}
                    </span>
                  </button>
                );
                return (
                  <Fragment key={t.id}>
                    {i > 0 && i === firstSecondary ? (
                      <span
                        aria-hidden
                        data-testid="header-panels-divider"
                        className="mx-0.5 h-4 w-px shrink-0 bg-paper-parchment"
                      />
                    ) : null}
                    {demoMode ? (
                      button
                    ) : (
                      // Right-click (or the context-menu key) on a toggle: take it off the bar.
                      <ContextMenu>
                        <ContextMenuTrigger asChild>{button}</ContextMenuTrigger>
                        <ContextMenuContent>
                          <ContextMenuItem
                            data-testid="header-hide-panel"
                            className="text-[13px]"
                            onSelect={() => hidePanel(t.id)}
                          >
                            {HEADER_COPY.hideFromBar}
                          </ContextMenuItem>
                        </ContextMenuContent>
                      </ContextMenu>
                    )}
                  </Fragment>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* RIGHT — who is here, Search, and you. Never squeezed below its content (the name gives way instead). */}
        <div
          data-testid="header-zone-right"
          className="flex flex-1 basis-0 items-center justify-end gap-1.5 pl-2 pr-3"
        >
          {/* K1 — collaboration (switch on only): Shared, who is here (the Team button), Share. */}
          {collab && inWorkspace && !demoMode ? (
            <CollabHeaderCluster
              collab={collab}
              canvasVisible={canvasVisible}
              onOpenCanvas={toggleCanvas}
            />
          ) : null}
          <button
            type="button"
            onClick={demoMode ? onDemoGate : () => setPaletteOpen(true)}
            // A box with its hint at 1280px and up; an icon below (in the app it used to vanish below 768px). The
            // demo keeps it off a phone, where its Sign in / Start free already fill the bar.
            className={cn(
              "flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md text-ink-medium transition-colors duration-fast hover:bg-paper-sand hover:text-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 xl:w-auto xl:justify-start xl:border xl:border-paper-parchment xl:bg-paper-white xl:px-2.5 xl:text-xs xl:text-ink-light xl:hover:border-ink-light xl:hover:bg-paper-white",
              demoMode ? "max-md:hidden" : "max-sm:hidden"
            )}
            aria-label="Open command palette"
            title={searchLabel}
          >
            <Search size={15} className="xl:hidden" aria-hidden />
            <Search size={13} className="max-xl:hidden" aria-hidden />
            <span className="max-xl:hidden">{HEADER_COPY.search}</span>
            <kbd className="rounded-sm bg-paper-sand px-1 py-px font-mono text-[10px] text-ink-light max-xl:hidden">
              {isMac ? "⌘ K" : "Ctrl K"}
            </kbd>
          </button>

          {/* cm-alert: news and replies to the person's feedback. */}
          {demoMode ? null : <NoticeBell className="max-sm:hidden" />}

          {/* The light/dark switch: in the bar for the demo only (no account menu there). Signed in, it is at the foot of
              the left panel in a workspace and in the account menu elsewhere. */}
          {demoMode ? (
            <button
              type="button"
              onClick={toggleDarkMode}
              className="w-8 h-8 shrink-0 flex items-center justify-center rounded-md text-ink-medium hover:bg-paper-sand hover:text-ink-dark transition-all duration-fast cursor-pointer"
              aria-label={darkMode ? "Switch to light mode" : "Switch to dark mode"}
              title="Toggle dark mode"
            >
              {darkMode ? <Sun size={16} /> : <Moon size={16} />}
            </button>
          ) : null}

          {/* Sprint 12.5 1.3: the organization entry lives inside the UserButton dropdown (UserButton.MenuItems). */}
          {demoMode ? (
            <div className="ml-1 flex items-center gap-2">
              <AuthSlot
                signedIn={
                  <a
                    href={appHref("/dashboard")}
                    className="rounded-md bg-accent-amber px-3 py-1.5 text-[13px] font-medium text-on-accent transition-colors hover:bg-accent-amber-light"
                  >
                    {OPEN_APP_LABEL}
                  </a>
                }
                signedOut={
                  <>
                    <button
                      type="button"
                      onClick={
                        onDemoSignIn ??
                        (() => openClerkAuth(clerk, "signIn", { authBaseUrl: APP_URL }))
                      }
                      className="rounded-md border border-paper-parchment bg-paper-white px-2.5 md:px-3 py-1.5 text-[13px] font-medium text-ink-dark transition-colors hover:border-ink-light"
                    >
                      Sign in
                    </button>
                    <button
                      type="button"
                      onClick={
                        onDemoSignUp ??
                        (() => openClerkAuth(clerk, "signUp", { authBaseUrl: APP_URL }))
                      }
                      className="rounded-md bg-accent-amber px-2.5 md:px-3 py-1.5 text-[13px] font-medium text-on-accent transition-colors hover:bg-accent-amber-light"
                    >
                      Start free
                    </button>
                  </>
                }
              />
            </div>
          ) : (
            // Walk S1/P6 — the avatar's 28px is reserved from the server's HTML until Clerk's own button arrives
            // (Clerk renders nothing until it has loaded), so Search never shifts. Top bar B: the reserved circle
            // carries our initials on the person's accent, under Clerk's button (whose own default picture is hidden).
            <span className="relative ml-1 flex h-7 w-7 shrink-0 items-center justify-center">
              <span
                aria-hidden
                data-testid="user-button-placeholder"
                className={cn(
                  "absolute inset-0 flex items-center justify-center rounded-full text-[11px] font-semibold leading-none",
                  ourAvatar && accountAccent
                    ? [accountAccent.bg, accountAccent.ink]
                    : "bg-paper-sand"
                )}
              >
                {ourAvatar ? accountInitials : null}
              </span>
              {mounted ? (
                <span className="relative">
                  <UserButton appearance={accountAppearance(darkMode, ourAvatar)}>
                    <UserButton.MenuItems>
                      {/* Phone (under 640px): what left the bar. */}
                      {narrowPhone ? (
                        <UserButton.Action
                          label={HEADER_COPY.search}
                          labelIcon={<Search size={14} aria-hidden />}
                          onClick={() => setPaletteOpen(true)}
                        />
                      ) : null}
                      {narrowPhone ? (
                        <UserButton.Action
                          label={
                            unreadNotices
                              ? `${NOTICE_COPY.bell} (${unreadNotices})`
                              : NOTICE_COPY.bell
                          }
                          labelIcon={<Bell size={14} aria-hidden />}
                          onClick={() => setNoticesOpen(true)}
                        />
                      ) : null}
                      {/* Home v3 — the balance (US dollars), Add funds and the bin live in the account menu. The
                          balance row opens Billing. */}
                      {balanceLabel ? (
                        <UserButton.Action
                          label={balanceLabel}
                          labelIcon={<Wallet size={14} aria-hidden />}
                          onClick={() => {
                            window.location.href = "/settings/billing";
                          }}
                        />
                      ) : null}
                      {canAddFunds ? (
                        <UserButton.Action
                          label={ACCOUNT_COPY.addFunds}
                          labelIcon={<CreditCard size={14} aria-hidden />}
                          onClick={() => setTopUpOpen(true)}
                        />
                      ) : null}
                      <UserButton.Action
                        label={ACCOUNT_COPY.bin}
                        labelIcon={<Trash2 size={14} aria-hidden />}
                        onClick={() => setBinOpen(true)}
                      />
                      {/* Sprint M5 — Billing stays only while no balance row (which opens Billing) shows. */}
                      {balanceLabel ? null : (
                        <UserButton.Action
                          label="Billing"
                          labelIcon={<CreditCard size={14} aria-hidden />}
                          onClick={() => {
                            window.location.href = "/settings/billing";
                          }}
                        />
                      )}
                      {/* Top bar B — undoes "Hide from the bar"; only while something is hidden. */}
                      {hiddenPanels.length ? (
                        <UserButton.Action
                          label={HEADER_COPY.showAllPanels}
                          labelIcon={<Eye size={14} aria-hidden />}
                          onClick={showAllPanels}
                        />
                      ) : null}
                      {/* Comms — Help (a new tab, so nothing in progress is left behind), Send feedback and light/dark;
                          in a workspace all three are at the foot of the left panel instead. */}
                      {inFoot ? null : (
                        <UserButton.Action
                          label="Help"
                          labelIcon={<HelpIcon size={14} aria-hidden />}
                          onClick={openHelp}
                        />
                      )}
                      {inFoot ? null : (
                        <UserButton.Action
                          label={FEEDBACK_COPY.menuItem}
                          labelIcon={<MessageSquare size={14} aria-hidden />}
                          onClick={() => openFeedback()}
                        />
                      )}
                      {inFoot ? null : (
                        <UserButton.Action
                          label={darkMode ? HEADER_COPY.lightMode : HEADER_COPY.darkMode}
                          labelIcon={
                            darkMode ? (
                              <Sun size={14} aria-hidden />
                            ) : (
                              <Moon size={14} aria-hidden />
                            )
                          }
                          onClick={toggleDarkMode}
                        />
                      )}
                      {/* Org Console (PR2) — navigates to our /organization console. Only once GET /org/summary
                          confirms a real, non-personal org: hidden entirely for a solo user. */}
                      {orgConsoleAvailable ? (
                        <UserButton.Action
                          label="Organization"
                          labelIcon={<OrgIconStub />}
                          onClick={() => {
                            window.location.href = "/organization";
                          }}
                        />
                      ) : null}
                    </UserButton.MenuItems>
                  </UserButton>
                  {/* Phone: the bell's unread dot, on the account button (Notices is in its menu). */}
                  {unreadNotices ? (
                    <span
                      aria-hidden
                      data-testid="account-notice-dot"
                      className="pointer-events-none absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-paper-white bg-accent-amber sm:hidden"
                    />
                  ) : null}
                </span>
              ) : null}
            </span>
          )}
        </div>
      </header>

      {!demoMode && topUpOpen ? <TopUpDialog onClose={() => setTopUpOpen(false)} /> : null}
      {!demoMode ? (
        <BinDialog
          open={binOpen}
          onOpenChange={setBinOpen}
          initialWorkspaceId={activeWorkspace?.id ?? null}
        />
      ) : null}
      {!demoMode ? <NoticesDialog open={noticesOpen} onOpenChange={setNoticesOpen} /> : null}
      {!demoMode && (
        <CommandPalette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          workspaces={workspaces}
        />
      )}
    </>
  );
}

/**
 * Tiny inline glyph for the "My Organization" menu item. Clerk
 * requires `labelIcon` to be a 16×16 element; we draw a minimal
 * 4-square "org grid" mark so the menu has a coherent visual
 * vocabulary without pulling in a new icon dep. Stroke-only so it
 * inherits Clerk's text color.
 */
function OrgIconStub() {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      aria-hidden
    >
      <rect x="2" y="2" width="5" height="5" rx="1" />
      <rect x="9" y="2" width="5" height="5" rx="1" />
      <rect x="2" y="9" width="5" height="5" rx="1" />
      <rect x="9" y="9" width="5" height="5" rx="1" />
    </svg>
  );
}
