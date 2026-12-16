// @vitest-environment jsdom

/**
 * /admin (Today): the heading, the "Needs you" strip in its empty and non-empty states, and the numbers from
 * GET /admin/overview, including the "How it's used" band. The AI cost line and the per-day lines are stubbed
 * (recharts draws nothing at jsdom's zero width).
 */

import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string) => apiFetchImpl(path),
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("../ai-cost-line", () => ({
  AiCostLine: ({ points }: { points: unknown[] }) => (
    <div data-testid="ai-cost-line">{points.length} days</div>
  ),
}));

vi.mock("../day-spark", () => ({
  DaySpark: ({ points, label }: { points: Array<{ count: number }>; label: string }) => (
    <div data-testid={`spark-${label}`}>{points.map((p) => p.count).join(",")}</div>
  ),
}));

import AdminTodayPage from "../page";

const NOTHING = {
  failedChats: { errored: 0, stopped: 0, latestRunId: null },
  failedPayments: { count: 0 },
  failedFileBuilds: { count: 0, latestChatId: null },
  newFeedback: { count: 0 },
  spendAlerts: { lineUsd: 25, day: "2026-10-28", over: [] },
};

const USAGE = {
  signups: 5,
  signupsAsked: 2,
  filesMade: 4,
  filesByFormat: [
    { format: "pptx", count: 3 },
    { format: "xlsx", count: 1 },
  ],
  topUps: 2,
  topUpsUsd: 21,
  rupeeTopUps: 0,
  usdInrRate: 83,
  daily: [
    { date: "2026-10-27", signups: 2, filesMade: 1, topUps: 0 },
    { date: "2026-10-28", signups: 3, filesMade: 3, topUps: 2 },
  ],
};

function overview(
  needsYou: typeof NOTHING | Record<string, unknown>,
  usage: Record<string, unknown> = USAGE
) {
  return {
    days: 30,
    counts: { orgs: 4, users: 12, workspaces: 9, activeUsers: 3 },
    totals: { chats: 22, aiCostUsd: 4.5, chargedUsd: 1.25 },
    dailySeries: [
      { date: "2026-10-27", aiCostUsd: 4.5 },
      { date: "2026-10-28", aiCostUsd: 0 },
    ],
    topOrgs: [
      {
        orgId: "org-1",
        name: "Bench Org",
        isPersonal: false,
        chats: 22,
        aiCostUsd: 4.5,
        chargedUsd: 1.25,
      },
    ],
    topUsers: [
      {
        userId: "user-1",
        email: "a@example.test",
        name: "Ana",
        chats: 22,
        aiCostUsd: 4.5,
        chargedUsd: 1.25,
      },
    ],
    needsYou,
    usage,
  };
}

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
});

describe("/admin Today page", () => {
  it("says nothing needs you when every count is zero, and shows the window's numbers", async () => {
    apiFetchImpl.mockResolvedValue(overview(NOTHING));
    render(<AdminTodayPage />);

    expect(screen.getByRole("heading", { level: 1, name: "Today" })).toBeTruthy();
    const strip = await screen.findByRole("region", { name: "Needs you" });
    expect(within(strip).getByText("Nothing needs you.")).toBeTruthy();
    expect(within(strip).queryAllByRole("listitem")).toHaveLength(0);

    expect(apiFetchImpl).toHaveBeenCalledWith("/admin/overview?days=30");
    expect(screen.getAllByText("$4.50").length).toBeGreaterThan(0);
    expect(screen.getAllByText("$1.25").length).toBeGreaterThan(0);
    expect(screen.getByText("Charged to customers")).toBeTruthy();
    expect(screen.getByTestId("ai-cost-line").textContent).toBe("2 days");
    expect(screen.getByRole("link", { name: "Bench Org" }).getAttribute("href")).toBe(
      "/admin/tenants/org-1"
    );
    expect(document.body.textContent).not.toMatch(/credits/i);
  });

  it("shows how it's used: sign-ups, first questions, files made by kind and money added", async () => {
    apiFetchImpl.mockResolvedValue(overview(NOTHING));
    render(<AdminTodayPage />);

    const band = await screen.findByRole("region", { name: "How it's used" });
    const card = (label: string) => within(band).getByText(label).parentElement!;

    expect(card("Sign-ups").textContent).toContain("5");
    expect(card("Sign-ups").textContent).toContain("new accounts");
    expect(within(band).getByTestId("spark-Sign-ups").textContent).toBe("2,3");

    expect(card("Asked a first question").textContent).toContain("2");
    // "chatted in all" is the page's active-people count, not a second number.
    expect(card("Asked a first question").textContent).toContain(
      "of 5 sign-ups · 3 people chatted in all"
    );

    expect(card("Files made").textContent).toContain("4");
    expect(card("Files made").textContent).toContain("3 decks · 1 XLSX sheet");
    expect(within(band).getByTestId("spark-Files made").textContent).toBe("1,3");

    expect(card("Money added").textContent).toContain("$21.00");
    expect(card("Money added").textContent).toContain("from 2 top-ups");
    expect(card("Money added").textContent).not.toMatch(/rupee/i);
    expect(within(band).getByTestId("spark-Top-ups").textContent).toBe("0,2");

    expect(within(band).getByText("Everyone is counted, our own accounts included.")).toBeTruthy();
    // No raw format keys, no rupee sign, no credits: plain words and dollars only.
    expect(band.textContent).not.toMatch(/pptx|xlsx|docx|₹|INR/);
    expect(band.textContent).not.toMatch(/credits/i);
  });

  it("says when rupee top-ups are in the dollar total, and leaves quiet numbers plain", async () => {
    apiFetchImpl.mockResolvedValue(
      overview(NOTHING, {
        ...USAGE,
        filesMade: 0,
        filesByFormat: [],
        topUps: 1,
        topUpsUsd: 1,
        rupeeTopUps: 1,
      })
    );
    render(<AdminTodayPage />);

    const band = await screen.findByRole("region", { name: "How it's used" });
    const card = (label: string) => within(band).getByText(label).parentElement!;
    expect(card("Money added").textContent).toContain("$1.00");
    expect(card("Money added").textContent).toContain(
      "from 1 top-up · 1 paid in rupees, counted at 83 to the dollar"
    );
    expect(card("Files made").textContent).not.toMatch(/deck|sheet|DOCX|PDF/);
  });

  it("lists each thing that needs you with its count, line and link", async () => {
    apiFetchImpl.mockResolvedValue(
      overview({
        failedChats: { errored: 2, stopped: 1, latestRunId: "run-9" },
        failedPayments: { count: 1 },
        failedFileBuilds: { count: 1, latestChatId: "chat-7" },
        newFeedback: { count: 2 },
        spendAlerts: { lineUsd: 25, day: "2026-10-28", over: [{ userId: "team-1", usd: 31.2 }] },
      })
    );
    render(<AdminTodayPage />);

    const strip = await screen.findByRole("region", { name: "Needs you" });
    expect(within(strip).queryByText("Nothing needs you.")).toBeNull();
    const items = within(strip).getAllByRole("listitem");
    expect(items).toHaveLength(5);

    expect(items[0]!.textContent).toContain("3");
    expect(items[0]!.textContent).toContain(
      "2 chats ended in an error and 1 chat was stopped in the last 30 days."
    );
    expect(within(items[0]!).getByRole("link").getAttribute("href")).toBe("/admin/runs");

    expect(items[1]!.textContent).toContain("1 payment failed in the last 30 days.");
    expect(within(items[1]!).getByRole("link").getAttribute("href")).toBe("/admin/payments");

    expect(items[2]!.textContent).toContain("1 file failed to build in the last 30 days.");
    expect(within(items[2]!).getByRole("link").getAttribute("href")).toBe("/admin/runs/chat-7");

    expect(items[3]!.textContent).toContain("2 pieces of feedback are waiting for a reply.");
    expect(within(items[3]!).getByRole("link").getAttribute("href")).toBe("/admin/feedback");

    expect(items[4]!.textContent).toContain("1 team account is over $25 of AI cost today.");
    expect(within(items[4]!).getByRole("link").getAttribute("href")).toBe("/admin/users/team-1");
  });
});
