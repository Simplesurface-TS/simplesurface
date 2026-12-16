"use client";

import { AuthSlot, OPEN_APP_LABEL } from "@/components/marketing/account-links";
import { useEffect, useMemo, useRef, useState } from "react";
import { ReactFlowProvider, type Node } from "@xyflow/react";
import { ChevronLeft, ChevronRight, Folder, Pencil } from "lucide-react";
import { useClerk } from "@clerk/nextjs";
import type { CanvasBlock, DocumentFormat, Workspace } from "@simplesurface/shared";
import { cn } from "@simplesurface/ui";
import { AppHeader } from "@/components/shell/app-header";
import { SidebarIconButton } from "@/components/shell/sidebar-icon-button";
import { OfficeIcon } from "@/components/icons/office-icon";
import { MoePanel } from "@/components/workspace/moe-panel";
import { DemoCanvasArea } from "@/components/workspace/canvas-area";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useFullScreenEditorShortcuts } from "@/lib/use-fullscreen-editor-shortcuts";
import type { LandingCanvasPageId } from "@/components/marketing/landing/landing-content-pages";
import { openClerkAuth } from "@/lib/open-clerk-auth";

type DemoDoc = {
  id: string;
  title: string;
  format: DocumentFormat;
};

type DemoWorkspace = {
  id: string;
  name: string;
  colorClass: string;
  docs: DemoDoc[];
};

const DEMO_WORKSPACE_ID = "public-demo-competitive-analysis-market-sizing";
const DEMO_WORKSPACE_NAME = "Competitive Analysis & Market Sizing";
const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/$/, "");

function appHref(path: string): string {
  return APP_URL ? `${APP_URL}${path}` : path;
}

function officeIconKind(format: DocumentFormat): "word" | "ppt" | "excel" | "pdf" {
  switch (format) {
    case "pptx":
      return "ppt";
    case "xlsx":
      return "excel";
    case "pdf":
      return "pdf";
    case "docx":
    default:
      return "word";
  }
}

const TEMPLATE_DOCUMENTS = [
  { id: "report", title: "Report 2025-2026", format: "docx" },
  { id: "presentation", title: "Presentation", format: "pptx" },
  { id: "data-and-workings", title: "Data and workings", format: "xlsx" },
] as const satisfies ReadonlyArray<Pick<DemoDoc, "id" | "title" | "format">>;

function templateDocs(workspaceId: string): DemoDoc[] {
  return TEMPLATE_DOCUMENTS.map((doc) => ({
    ...doc,
    id: `${workspaceId}-${doc.id}`,
  }));
}

const DEMO_WORKSPACES: DemoWorkspace[] = [
  {
    id: DEMO_WORKSPACE_ID,
    name: DEMO_WORKSPACE_NAME,
    colorClass: "bg-accent-amber",
    docs: templateDocs(DEMO_WORKSPACE_ID),
  },
  {
    id: "public-demo-consulting-report",
    name: "Consulting Report",
    colorClass: "bg-semantic-info",
    docs: templateDocs("public-demo-consulting-report"),
  },
  {
    id: "public-demo-country-market-profile",
    name: "Country Market Profile",
    colorClass: "bg-semantic-success",
    docs: templateDocs("public-demo-country-market-profile"),
  },
  {
    id: "public-demo-esg-landscape",
    name: "ESG Landscape",
    colorClass: "bg-accent-amber",
    docs: templateDocs("public-demo-esg-landscape"),
  },
  {
    id: "public-demo-industry-outlook",
    name: "Industry Outlook",
    colorClass: "bg-semantic-error",
    docs: templateDocs("public-demo-industry-outlook"),
  },
  {
    id: "public-demo-market-entry-expansion",
    name: "Market Entry & Expansion",
    colorClass: "bg-accent-amber",
    docs: templateDocs("public-demo-market-entry-expansion"),
  },
  {
    id: "public-demo-procurement-sourcing",
    name: "Procurement & Sourcing",
    colorClass: "bg-semantic-info",
    docs: templateDocs("public-demo-procurement-sourcing"),
  },
  {
    id: "public-demo-regulatory-brief",
    name: "Regulatory Brief",
    colorClass: "bg-semantic-success",
    docs: templateDocs("public-demo-regulatory-brief"),
  },
  {
    id: "public-demo-risk-continuity-growth",
    name: "Risk, Continuity & Growth",
    colorClass: "bg-semantic-error",
    docs: templateDocs("public-demo-risk-continuity-growth"),
  },
  {
    id: "public-demo-technology-landscape",
    name: "Technology Landscape",
    colorClass: "bg-accent-amber",
    docs: templateDocs("public-demo-technology-landscape"),
  },
];

const NOW = new Date().toISOString();

function workspaceForStore(): Workspace {
  return {
    id: DEMO_WORKSPACE_ID,
    name: DEMO_WORKSPACE_NAME,
    description: "Public Simplesurface demo workspace",
    ownerId: "public-demo",
    createdAt: NOW,
    updatedAt: NOW,
  };
}

export function AppReplicaSandbox() {
  const clerk = useClerk();
  const didSeedWorkspaceRef = useRef(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const [moeOpen, setMoeOpen] = useState(true);
  const [landingCanvasPage, setLandingCanvasPage] = useState<LandingCanvasPageId>("home");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([DEMO_WORKSPACE_ID]));
  const [templateFolderExpanded, setTemplateFolderExpanded] = useState(true);
  const blocks = useMemo<CanvasBlock[]>(() => [], []);
  const landingNodes = useMemo<Node[]>(
    () => [
      {
        id: "public-demo-landing-page",
        type: "landingPageCanvasContent",
        position: { x: 0, y: 0 },
        data: { page: landingCanvasPage },
        draggable: false,
        selectable: false,
        deletable: false,
      },
    ],
    [landingCanvasPage]
  );

  if (!didSeedWorkspaceRef.current) {
    didSeedWorkspaceRef.current = true;
    useWorkspaceStore.setState({
      activeWorkspace: workspaceForStore(),
      sidebarCollapsed: true,
      moePanelOpen: true,
      moePanelWidth: 368,
      moePanelTab: "chat",
      canvasVisible: true,
      docPanelOpen: false,
      openTabs: [],
      sourcePaneOpen: false,
      fullScreenEditor: false,
    });
  }

  // Mobile: Moe defaults CLOSED. Desktop keeps it open (Moe is the pitch).
  // SSR renders it open to match the server, so this mount effect closes
  // it on phones — a 368px panel would otherwise bury the ~390px canvas.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.matchMedia("(max-width: 767px)").matches) {
      setMoeOpen(false);
      useWorkspaceStore.setState({ moePanelOpen: false });
    }
  }, []);

  function openGate() {
    openClerkAuth(clerk, "signUp", { authBaseUrl: APP_URL });
  }

  // S4 (D16) — the full-screen shortcuts moved out of CanvasArea into
  // the shell (see lib/use-fullscreen-editor-shortcuts.ts). In the demo
  // they open the sign-up gate rather than acting.
  useFullScreenEditorShortcuts({ demoMode: true, onDemoGate: openGate });

  function toggleWorkspace(id: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="flex h-dvh min-h-dvh flex-col overflow-hidden bg-paper-white text-ink-dark">
      <AppHeader
        demoMode
        onDemoGate={openGate}
        onDemoHome={() => setLandingCanvasPage("home")}
        onDemoSignIn={() => openClerkAuth(clerk, "signIn", { authBaseUrl: APP_URL })}
        onDemoSignUp={() => openClerkAuth(clerk, "signUp", { authBaseUrl: APP_URL })}
        onDemoMoeToggle={() => {
          setMoeOpen((value) => {
            const next = !value;
            useWorkspaceStore.setState({ moePanelOpen: next });
            return next;
          });
        }}
      />
      <div className="flex min-h-0 flex-1">
        <DemoSidebar
          collapsed={sidebarCollapsed}
          onToggleCollapsed={() => setSidebarCollapsed((value) => !value)}
          expanded={expanded}
          templateFolderExpanded={templateFolderExpanded}
          onToggleTemplateFolder={() => setTemplateFolderExpanded((value) => !value)}
          onToggleWorkspace={toggleWorkspace}
          onGate={openGate}
        />
        <MoePanel
          workspaceId={DEMO_WORKSPACE_ID}
          workspaceName={DEMO_WORKSPACE_NAME}
          demoMode
          demoOpen={moeOpen}
          onDemoClose={() => {
            setMoeOpen(false);
            useWorkspaceStore.setState({ moePanelOpen: false });
          }}
          onDemoGate={openGate}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <ReactFlowProvider>
            <DemoCanvasArea
              workspaceName={DEMO_WORKSPACE_NAME}
              workspaceId={DEMO_WORKSPACE_ID}
              blocks={blocks}
              nodes={landingNodes}
              moeOpen={moeOpen}
              onDemoGate={openGate}
            />
          </ReactFlowProvider>
          <DemoFooter activePage={landingCanvasPage} onSelectPage={setLandingCanvasPage} />
        </div>
      </div>
    </div>
  );
}

export function DemoFooter({
  activePage,
  onSelectPage,
}: {
  activePage: LandingCanvasPageId;
  onSelectPage: (page: LandingCanvasPageId) => void;
}) {
  const clerk = useClerk();
  const currentYear = new Date().getFullYear();
  // Pricing, Terms and Privacy are real links to their pages, as on the other marketing pages (staging smoke, 22 Oct):
  // a new tab, a copied link or a crawler gets the page. A plain click still opens the in-canvas panel, as before.
  // The Docs panel stays a canvas page.
  // In the footer's own order: Pricing · Docs · Privacy · Terms (review of #910, N5). `href` null = canvas only.
  const links = [
    { label: "Pricing", href: "/pricing", page: "pricing" },
    { label: "Docs", href: null, page: "docs" },
    { label: "Privacy", href: "/legal/privacy", page: "privacy" },
    { label: "Terms", href: "/legal/terms", page: "terms" },
  ] as const satisfies ReadonlyArray<{
    label: string;
    href: string | null;
    page: LandingCanvasPageId;
  }>;

  return (
    <footer className="flex min-h-8 shrink-0 items-center border-t border-paper-parchment bg-paper-white px-4 py-1">
      <nav
        aria-label="Marketing footer"
        className="flex w-full items-center justify-center gap-x-4 gap-y-1 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-light"
      >
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
          {links.map((link, index) => {
            const className = cn(
              "transition-colors hover:text-ink-dark",
              activePage === link.page ? "text-ink-dark underline underline-offset-4" : null
            );
            return (
              <span key={link.label} className="inline-flex items-center gap-4">
                {index > 0 ? <span className="text-ink-light/45">·</span> : null}
                {link.href ? (
                  <a
                    href={link.href}
                    onClick={(event) => {
                      // A plain click opens the panel in the canvas; a modified click (new tab or window) follows
                      // the link. (A middle click fires auxclick, not click, so it never reaches here.)
                      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      onSelectPage(link.page);
                    }}
                    aria-current={activePage === link.page ? "page" : undefined}
                    className={className}
                  >
                    {link.label}
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() => onSelectPage(link.page)}
                    aria-current={activePage === link.page ? "page" : undefined}
                    className={className}
                  >
                    {link.label}
                  </button>
                )}
              </span>
            );
          })}
          <span className="inline-flex items-center gap-4">
            <span className="text-ink-light/45">·</span>
            <AuthSlot
              signedIn={
                <a href={appHref("/dashboard")} className="transition-colors hover:text-ink-dark">
                  {OPEN_APP_LABEL}
                </a>
              }
              signedOut={
                <button
                  type="button"
                  onClick={() => openClerkAuth(clerk, "signIn", { authBaseUrl: APP_URL })}
                  className="transition-colors hover:text-ink-dark"
                >
                  Sign in
                </button>
              }
            />
          </span>
        </div>
        <span className="ml-auto whitespace-nowrap pl-4">&copy;&nbsp;{currentYear}</span>
      </nav>
    </footer>
  );
}

function DemoSidebar({
  collapsed,
  onToggleCollapsed,
  expanded,
  templateFolderExpanded,
  onToggleTemplateFolder,
  onToggleWorkspace,
  onGate,
}: {
  collapsed: boolean;
  onToggleCollapsed: () => void;
  expanded: Set<string>;
  templateFolderExpanded: boolean;
  onToggleTemplateFolder: () => void;
  onToggleWorkspace: (id: string) => void;
  onGate: () => void;
}) {
  return (
    <aside
      aria-label="Workspaces navigation"
      className={cn(
        "relative h-full shrink-0 border-r border-paper-parchment bg-paper-cream transition-[width] duration-base ease-out",
        collapsed ? "w-12" : "w-[256px]"
      )}
    >
      {!collapsed ? (
        <div className="flex h-8 items-center justify-end px-2">
          <button
            type="button"
            onClick={onToggleCollapsed}
            aria-label="Collapse sidebar"
            className="flex h-6 w-6 items-center justify-center rounded-md text-ink-medium hover:bg-paper-sand hover:text-ink-dark"
          >
            <ChevronLeft size={14} />
          </button>
        </div>
      ) : (
        <div className="flex justify-center px-3 py-1">
          <button
            type="button"
            onClick={onToggleCollapsed}
            aria-label="Expand sidebar"
            className="flex h-6 w-6 items-center justify-center rounded-md text-ink-medium hover:bg-paper-sand hover:text-ink-dark"
          >
            <ChevronRight size={14} />
          </button>
        </div>
      )}

      {!collapsed ? (
        <>
          <nav className="h-[calc(100%-44px)] overflow-y-auto px-2 pb-1">
            <div className="group/folder mb-0.5">
              <div className="flex items-center gap-1.5 rounded-md px-2 py-[6px] text-[13px] font-medium text-ink-dark transition-all duration-fast hover:bg-paper-sand">
                <button
                  type="button"
                  onClick={onToggleTemplateFolder}
                  className="shrink-0 text-ink-light transition-colors duration-fast hover:text-ink-dark"
                  aria-label={
                    templateFolderExpanded
                      ? "Collapse Workspace Templates"
                      : "Expand Workspace Templates"
                  }
                  aria-expanded={templateFolderExpanded}
                >
                  <ChevronRight
                    size={13}
                    className={cn(
                      "transition-transform duration-fast",
                      templateFolderExpanded && "rotate-90"
                    )}
                  />
                </button>
                <Folder size={12} className="shrink-0 text-ink-light" />
                <button
                  type="button"
                  onClick={onToggleTemplateFolder}
                  className="min-w-0 flex-1 truncate text-left"
                  title="Workspace Templates"
                >
                  Workspace Templates
                </button>
                <SidebarIconButton
                  icon={Pencil}
                  label="Rename folder Workspace Templates"
                  reveal="always"
                  disabled
                />
              </div>

              {templateFolderExpanded ? (
                <div className="ml-3 mt-0.5 min-h-[8px] border-l border-paper-parchment pl-1">
                  {DEMO_WORKSPACES.map((workspace) => {
                    const isExpanded = expanded.has(workspace.id);
                    const isActive = workspace.id === DEMO_WORKSPACE_ID;
                    return (
                      <div key={workspace.id}>
                        <div
                          className={cn(
                            "group/ws flex items-center gap-1.5 rounded-md px-2 py-[5px] text-[12px] font-medium text-ink-medium transition-all duration-fast",
                            isActive && "bg-paper-sand text-ink-dark"
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => onToggleWorkspace(workspace.id)}
                            aria-label={isExpanded ? "Collapse workspace" : "Expand workspace"}
                            className="flex h-4 w-4 items-center justify-center rounded text-ink-light hover:bg-paper-parchment hover:text-ink-dark"
                          >
                            <ChevronRight
                              size={12}
                              className={cn(
                                "transition-transform duration-fast",
                                isExpanded && "rotate-90"
                              )}
                            />
                          </button>
                          <span
                            className={cn("h-1.5 w-1.5 shrink-0 rounded-sm", workspace.colorClass)}
                          />
                          <button
                            type="button"
                            onClick={() => onToggleWorkspace(workspace.id)}
                            aria-expanded={isExpanded}
                            className="min-w-0 flex-1 truncate text-left"
                          >
                            {workspace.name}
                          </button>
                        </div>
                        {isExpanded && workspace.docs.length > 0 ? (
                          <div className="ml-7 mt-0.5 space-y-0.5">
                            {workspace.docs.map((doc) => (
                              <button
                                type="button"
                                key={doc.id}
                                onClick={onGate}
                                className="flex h-6 w-full items-center gap-1.5 rounded-md px-1.5 text-left text-[12px] text-ink-medium hover:bg-paper-sand hover:text-ink-dark"
                              >
                                <OfficeIcon kind={officeIconKind(doc.format)} size={14} />
                                <span className="min-w-0 truncate">{doc.title}</span>
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </nav>
        </>
      ) : (
        <nav className="mt-2 flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={onToggleCollapsed}
            className="flex h-6 w-6 items-center justify-center rounded-md text-ink-light hover:bg-paper-sand hover:text-ink-dark"
            aria-label="Expand Workspace Templates"
          >
            <Folder size={13} />
          </button>
          <div
            className="flex flex-col items-center gap-3 pt-1"
            aria-hidden="true"
            title="Workspace templates"
          >
            {DEMO_WORKSPACES.map((workspace) => (
              <span
                key={workspace.id}
                className={cn("h-1.5 w-1.5 rounded-sm", workspace.colorClass)}
              />
            ))}
          </div>
        </nav>
      )}
    </aside>
  );
}
