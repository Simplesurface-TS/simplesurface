"use client";

/**
 * Admin route group layout — Sprint 19 (Admin role for the App
 * Owner) PR 1 (hotfix: Clerk hydration race).
 *
 * The (admin) route group exists OUTSIDE the (app) route group
 * intentionally — the analyst shell (sidebar, header, canvas
 * chrome) doesn't belong on the admin surface, and conversely the
 * red "PLATFORM ADMIN" bar should never bleed into the analyst
 * surface. Two route groups, two completely separate layout chains.
 *
 * Auth gate (the load-bearing piece):
 *
 *   1. `clerkMiddleware()` in apps/web/middleware.ts has already
 *      ensured the caller is signed in. Hitting /admin/* without a
 *      session redirects to /sign-in BEFORE this component mounts.
 *   2. We WAIT for Clerk's client session to hydrate
 *      (`useAuth().isLoaded`) before issuing GET /admin/me. Without
 *      this gate, a hard-refresh on /admin races Clerk's hydration:
 *      our useEffect fires, apiFetch reads `window.Clerk` before
 *      it's populated, returns null token, API responds 401, our
 *      .catch() flips to "denied", and we redirect a real admin to
 *      /dashboard. This is the same race the analyst dashboard
 *      gates against — see the "Sprint 10.2 follow-on" comment in
 *      apps/web/app/(app)/dashboard/page.tsx.
 *   3. Once Clerk is loaded, GET /admin/me. The backend's
 *      `requirePlatformAdmin` preHandler returns 403 (with
 *      `{ error: "admin_required" }`) for non-admin callers, and
 *      200 with `{ isAdmin: true, ... }` for admin callers.
 *   4. 200 → admin shell. Anything else → /dashboard. The shell
 *      stays mounted but renders the "checking…" state until the
 *      gate resolves so we never flash admin chrome at a non-admin
 *      user.
 *
 * Why the gate is client-side rather than a server-component check:
 *   - Server-component fetches in App Router need to attach the
 *     Clerk JWT manually. Doing the gate client-side lets us reuse
 *     the existing `apiFetch` (which reads the Clerk session token
 *     from `window.Clerk`) without a new server-side auth path. PR
 *     2 can move this to a server component if perf becomes a
 *     concern; for the gate alone, one round-trip per mount is
 *     fine.
 *   - The 403 → /dashboard redirect surfaces in the same loading
 *     window, so analysts who fat-finger /admin in the URL bar see
 *     a brief "checking…" then land back on their dashboard. No
 *     hard 403 page.
 *
 * The red top bar is ALWAYS visible while the admin shell is
 * mounted — Joshua's directive (locked Sprint 19 decision #7) —
 * because the visual "you are wielding elevated privileges" cue is
 * the cheapest defence against muscle-memory mistakes.
 */

import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import {
  Activity,
  Boxes,
  Building2,
  Cpu,
  CreditCard,
  FlaskConical,
  FlaskRound,
  Globe,
  LayoutDashboard,
  LayoutTemplate,
  Library,
  Megaphone,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  ScrollText,
  Server,
  TrendingUp,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { apiFetch } from "@/lib/api";

interface AdminMeResponse {
  isAdmin: boolean;
  userId: string;
  email: string;
  name: string | null;
}

type GateState = { kind: "checking" } | { kind: "ok"; me: AdminMeResponse } | { kind: "denied" };

/**
 * Cockpit navigation — grouped left sidebar (replaces the flat Sprint
 * 19 tab bar). Each item is `live` (a built surface) or `soon` (the
 * IA placeholder for a greenfield surface on the cockpit roadmap —
 * rendered disabled so the shape of the cockpit is legible without
 * dead links). All four greenfield tiles have now shipped and are `live`:
 * Spend (GCP cost from the BigQuery billing export), Payments, DevOps
 * (deploy/runtime + live CI/CD), and Settings.
 *
 * `Website` links to the marketing-owned landing editor (/admin/landing)
 * — the cockpit references it, the marketing workstream owns it.
 */
type NavStatus = "live" | "soon";
interface NavItem {
  href: string;
  label: string;
  /** The item's icon on the collapsed rail (its label is the tooltip and the accessible name). */
  icon: LucideIcon;
  status: NavStatus;
}
interface NavSection {
  heading: string | null;
  items: ReadonlyArray<NavItem>;
}

const NAV_SECTIONS: ReadonlyArray<NavSection> = [
  {
    // No heading: the "Today" item is the area's own label.
    heading: null,
    items: [{ href: "/admin", label: "Today", icon: LayoutDashboard, status: "live" }],
  },
  {
    heading: "People",
    items: [
      { href: "/admin/users", label: "Users", icon: Users, status: "live" },
      { href: "/admin/tenants", label: "Organizations", icon: Building2, status: "live" },
      { href: "/admin/runs", label: "Chats", icon: Activity, status: "live" },
    ],
  },
  {
    heading: "Comms",
    items: [
      { href: "/admin/feedback", label: "Feedback", icon: MessageSquare, status: "live" },
      { href: "/admin/notices", label: "Notices", icon: Megaphone, status: "live" },
    ],
  },
  {
    heading: "Money",
    items: [
      { href: "/admin/billing", label: "Billing", icon: Receipt, status: "live" },
      { href: "/admin/payments", label: "Payments", icon: CreditCard, status: "live" },
      { href: "/admin/profitability", label: "Profitability", icon: TrendingUp, status: "live" },
      { href: "/admin/inference-costs", label: "AI cost", icon: Cpu, status: "live" },
      { href: "/admin/spend", label: "Cloud cost", icon: Wallet, status: "live" },
    ],
  },
  {
    heading: "Moe",
    items: [
      { href: "/admin/moe/bench", label: "Bench", icon: FlaskConical, status: "live" },
      { href: "/admin/moe/bench-next", label: "Bench (preview)", icon: FlaskRound, status: "live" },
      { href: "/admin/moe/models", label: "Models allowed", icon: Boxes, status: "live" },
    ],
  },
  {
    heading: "Website & templates",
    items: [
      { href: "/admin/landing", label: "Website", icon: Globe, status: "live" },
      { href: "/admin/library", label: "Library", icon: Library, status: "live" },
      {
        href: "/admin/workspace-templates",
        label: "Workspace templates",
        icon: LayoutTemplate,
        status: "live",
      },
    ],
  },
  {
    heading: "Health",
    items: [{ href: "/admin/devops", label: "DevOps", icon: Server, status: "live" }],
  },
  {
    heading: "Records",
    items: [{ href: "/admin/audit-log", label: "Audit log", icon: ScrollText, status: "live" }],
  },
];

/**
 * Active-tab test. The Dashboard lives at the route-group root
 * (`/admin`), so a naive `startsWith("/admin")` would mark it active on
 * every child route. Match it exactly; match every other item on
 * exact-or-prefix so drill-in routes (e.g. /admin/tenants/:id) keep
 * their parent highlighted.
 */
function isNavItemActive(pathname: string, href: string): boolean {
  if (href === "/admin") return pathname === "/admin";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Where the nav's collapsed state is kept, per viewer (a convenience: storage can be empty or throw). */
const NAV_COLLAPSED_KEY = "admin-nav-collapsed";

/** Pages that need the width start with the nav as an icon rail, until the viewer opens it. */
function navStartsCollapsed(pathname: string): boolean {
  return ["/admin/moe/bench", "/admin/moe/bench-next"].some(
    (p) => pathname === p || pathname.startsWith(`${p}/`)
  );
}

function readNavCollapsed(): boolean | null {
  try {
    const v = window.localStorage.getItem(NAV_COLLAPSED_KEY);
    return v === "1" ? true : v === "0" ? false : null;
  } catch {
    return null;
  }
}

function writeNavCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(NAV_COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch {
    // Blocked storage: the choice holds for this visit only.
  }
}

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  // `isLoaded` flips true once Clerk's client SDK has read the
  // session from the host page (cookies + JWKS). `isSignedIn` is
  // the resolved boolean once that's done. Both come from the
  // ClerkProvider mounted in the root layout (apps/web/app/layout.tsx).
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [gate, setGate] = useState<GateState>({ kind: "checking" });
  // Phone widths: the nav folds away behind a Menu button in the red bar.
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);
  // Wide screens: the nav can collapse to an icon rail. The viewer's own choice wins; until they make one, the
  // bench starts collapsed (its dock, map and inspector need the width) and every other page open.
  const [collapsed, setCollapsed] = useState(() => navStartsCollapsed(pathname ?? ""));
  useEffect(() => {
    const saved = readNavCollapsed();
    setCollapsed(saved ?? navStartsCollapsed(pathname ?? ""));
  }, [pathname]);
  const toggleCollapsed = useCallback(() => {
    setCollapsed((c) => {
      writeNavCollapsed(!c);
      return !c;
    });
  }, []);
  // The phone menu always shows the whole nav.
  const rail = collapsed && !menuOpen;

  useEffect(() => {
    // GATE: don't issue /admin/me until Clerk has hydrated AND
    // confirmed a session. If `clerkLoaded` is false, window.Clerk
    // may not have a session callback installed yet → apiFetch
    // sends no Bearer → API 401 → false-denied redirect (the
    // shipped-PR-1 bug). If `clerkLoaded` is true but the user is
    // signed out, middleware will redirect to /sign-in anyway;
    // hitting /admin/me with no token is wasted work.
    if (!clerkLoaded) return;
    if (!isSignedIn) {
      // Middleware would redirect to /sign-in, but flag "denied"
      // so the effect below redirects to /dashboard if the user
      // somehow lands here signed-out (shouldn't happen).
      setGate({ kind: "denied" });
      return;
    }

    let cancelled = false;
    apiFetch<AdminMeResponse>("/admin/me")
      .then((me) => {
        if (cancelled) return;
        if (me?.isAdmin === true) {
          setGate({ kind: "ok", me });
        } else {
          setGate({ kind: "denied" });
        }
      })
      .catch(() => {
        // Any non-2xx (403 admin_required, 401 missing token, 5xx)
        // collapses to the same "not an admin" outcome from the
        // user's perspective. PR 3 may differentiate 5xx → "service
        // unavailable" once we have an admin status banner.
        if (!cancelled) setGate({ kind: "denied" });
      });
    return () => {
      cancelled = true;
    };
  }, [clerkLoaded, isSignedIn]);

  useEffect(() => {
    if (gate.kind === "denied") {
      router.replace("/dashboard");
    }
  }, [gate.kind, router]);

  return (
    <div className="flex flex-col h-screen overflow-hidden">
      {/* Red "PLATFORM ADMIN" bar — always visible. */}
      <div
        role="banner"
        aria-label="Platform admin mode"
        className="bg-red-600 text-white px-4 py-2 flex items-center justify-between text-sm font-medium"
      >
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMenuOpen((open) => !open)}
            aria-expanded={menuOpen}
            aria-controls="admin-nav"
            className="rounded border border-white/60 px-2 py-0.5 text-xs md:hidden"
          >
            Menu
          </button>
          <span className="uppercase tracking-wider font-bold text-xs px-2 py-0.5 bg-white text-red-700 rounded">
            Platform Admin
          </span>
          <span className="hidden opacity-90 sm:inline">Elevated privileges in effect</span>
        </div>
        <div className="hidden opacity-90 md:block">
          {gate.kind === "ok" ? (
            <span>
              Signed in as <strong>{gate.me.email}</strong>
            </span>
          ) : null}
        </div>
      </div>

      {/* Body: grouped sidebar + scrollable content. The whole nav is
          disabled until the gate resolves so we never render
          interactive admin chrome before confirming the caller. */}
      <div className="relative flex flex-1 overflow-hidden">
        <nav
          id="admin-nav"
          aria-label="Admin sections"
          data-collapsed={rail ? "true" : "false"}
          className={`${rail ? "w-14 px-2" : "w-56 px-3"} shrink-0 overflow-y-auto border-r border-gray-200 bg-white py-4 md:static md:block md:shadow-none ${
            menuOpen ? "absolute inset-y-0 left-0 z-30 shadow-lg" : "hidden"
          } ${gate.kind !== "ok" ? "pointer-events-none opacity-50" : ""}`}
        >
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={rail ? "Expand the admin menu" : "Collapse the admin menu"}
            aria-expanded={!rail}
            title={rail ? "Expand the menu" : "Collapse the menu"}
            className={`mb-3 hidden items-center gap-2 rounded-md px-2 py-1.5 text-sm text-gray-600 hover:bg-gray-100 hover:text-gray-900 md:flex ${
              rail ? "justify-center" : ""
            }`}
          >
            {rail ? (
              <PanelLeftOpen aria-hidden="true" className="h-4 w-4" />
            ) : (
              <PanelLeftClose aria-hidden="true" className="h-4 w-4" />
            )}
            {rail ? null : <span>Collapse</span>}
          </button>
          {NAV_SECTIONS.map((section) => (
            <div key={section.heading ?? "_root"} className={rail ? "mb-3" : "mb-5"}>
              {rail ? (
                section.heading ? (
                  <div aria-hidden="true" className="mx-2 mb-2 border-t border-gray-200" />
                ) : null
              ) : section.heading ? (
                <div className="px-2 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-gray-400">
                  {section.heading}
                </div>
              ) : null}
              <ul className="space-y-0.5">
                {section.items.map((item) => {
                  if (item.status === "soon") {
                    return (
                      <li
                        key={item.href}
                        title="Coming soon"
                        className="flex cursor-default items-center justify-between rounded-md px-2 py-1.5 text-sm text-gray-400"
                      >
                        <span>{item.label}</span>
                        <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wider text-gray-400">
                          soon
                        </span>
                      </li>
                    );
                  }
                  const isActive = isNavItemActive(pathname, item.href);
                  const Icon = item.icon;
                  if (rail) {
                    return (
                      <li key={item.href}>
                        <Link
                          href={item.href}
                          aria-label={item.label}
                          title={item.label}
                          aria-current={isActive ? "page" : undefined}
                          className={`flex h-9 items-center justify-center rounded-md transition-colors ${
                            isActive
                              ? "bg-red-50 text-red-700"
                              : "text-gray-600 hover:bg-gray-100 hover:text-gray-900"
                          }`}
                        >
                          <Icon aria-hidden="true" className="h-4 w-4" />
                        </Link>
                      </li>
                    );
                  }
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        aria-current={isActive ? "page" : undefined}
                        className={`block rounded-md px-2 py-1.5 text-sm transition-colors ${
                          isActive
                            ? "bg-red-50 font-medium text-red-700"
                            : "text-gray-700 hover:bg-gray-100 hover:text-gray-900"
                        }`}
                      >
                        {item.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <main className="flex-1 overflow-auto bg-gray-50">
          {gate.kind === "checking" ? (
            <div className="p-8 text-gray-500 text-sm">Checking admin access…</div>
          ) : gate.kind === "denied" ? (
            // The redirect effect handles the actual navigation; this
            // placeholder is what the user sees in the milliseconds
            // before the router push lands.
            <div className="p-8 text-gray-500 text-sm">Not authorized. Redirecting…</div>
          ) : (
            children
          )}
        </main>
      </div>
    </div>
  );
}
