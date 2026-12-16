// @vitest-environment jsdom

/**
 * The workspace invite link on the web (API migration 0144): the owner's box in People (Can view by default, Copy
 * turns it on and copies, a role change on a live link, Turn off, the pay warning on Can edit); the public /join/<token>
 * page (keeps the token for the tab, moves on to /join); the signed-in /join page (waits for the Terms step, joins once
 * with the token in the body, drops it; a dead link, a full workspace: one plain line); and the resume after sign-up.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { COLLAB_LINES_DEFAULT } from "@simplesurface/shared";

const apiFetch = vi.fn();
vi.mock("@/lib/api", () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));
const replace = vi.fn();
const nav = vi.hoisted(() => ({ pathname: "/dashboard" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  useParams: () => ({ token: "T".repeat(43) }),
  usePathname: () => nav.pathname,
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { fillLine } from "@/lib/collab/use-collab";
import { useCommandsStore } from "@/lib/commands-store";
import { ConsentClearContext } from "@/components/shell/consent-gate";
import { PENDING_KEY, pendingJoin } from "@/lib/collab/invite-link";
import { InviteLinkBox } from "../invite-link-box";
import { PendingJoinResume } from "../pending-join";
import JoinByLinkPage from "../../../app/(app)/join/page";
import InviteLinkLanding from "../../../app/join/[token]/page";

const TOKEN = "T".repeat(43);
const hold = () =>
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ token: TOKEN, at: Date.now() }));

const t = (id: keyof typeof COLLAB_LINES_DEFAULT, vars?: Record<string, string | number>) =>
  fillLine(COLLAB_LINES_DEFAULT[id], vars);
const URL_A = "https://app.test/join/" + "a".repeat(43);

const refusal = (status: number, body: unknown) =>
  Object.assign(new Error(`HTTP ${status}`), { status, body });

beforeEach(() => {
  apiFetch.mockReset();
  replace.mockReset();
  sessionStorage.clear();
  nav.pathname = "/dashboard";
  Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => {}) } });
  useCommandsStore.setState({ invalidateWorkspaces: vi.fn(async () => {}) } as never);
});
afterEach(cleanup);

describe("InviteLinkBox (owner, in People)", () => {
  it("off: Can view by default; Copy turns it on with that role and copies the link", async () => {
    const onNotice = vi.fn();
    apiFetch.mockImplementation(async (_p: string, init?: { method?: string; body?: string }) =>
      init?.method === "PUT" ? { link: { url: URL_A, role: "view" } } : { link: null }
    );
    render(<InviteLinkBox t={t} workspaceId="ws1" onNotice={onNotice} />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/workspaces/ws1/invite-link", {}));
    expect((screen.getByTestId("collab-invite-link-role") as HTMLSelectElement).value).toBe("view");
    expect(screen.queryByTestId("collab-invite-link-off")).toBeNull();

    fireEvent.click(screen.getByTestId("collab-invite-link-copy"));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(URL_A));
    expect(apiFetch).toHaveBeenCalledWith("/workspaces/ws1/invite-link", {
      method: "PUT",
      body: JSON.stringify({ role: "view" }),
    });
    expect(onNotice).toHaveBeenLastCalledWith({
      kind: "ok",
      line: "link_copied",
      vars: { role: "Can view" },
    });
    expect((screen.getByTestId("collab-invite-link-url") as HTMLInputElement).value).toBe(URL_A);
    expect(screen.getByTestId("collab-invite-link-off")).toBeTruthy();
  });

  it("live: a role change goes to the server at once; Turn off takes the link away", async () => {
    const onNotice = vi.fn();
    apiFetch.mockImplementation(async (_p: string, init?: { method?: string; body?: string }) => {
      if (init?.method === "DELETE") return { link: null };
      if (init?.method === "PUT") return { link: { url: URL_A, role: "edit" } };
      return { link: { url: URL_A, role: "view" } };
    });
    render(<InviteLinkBox t={t} workspaceId="ws1" onNotice={onNotice} />);
    await screen.findByTestId("collab-invite-link-off");
    fireEvent.change(screen.getByTestId("collab-invite-link-role"), { target: { value: "edit" } });
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith("/workspaces/ws1/invite-link", {
        method: "PUT",
        body: JSON.stringify({ role: "edit" }),
      })
    );
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("collab-invite-link-off"));
    await waitFor(() => expect(screen.queryByTestId("collab-invite-link-url")).toBeNull());
    expect(apiFetch).toHaveBeenCalledWith("/workspaces/ws1/invite-link", { method: "DELETE" });
    expect(onNotice).toHaveBeenLastCalledWith({ kind: "ok", line: "link_off_done" });
  });

  it("Can edit shows whose balance the link's people ask Moe on; Can view doesn't", async () => {
    apiFetch.mockResolvedValue({ link: null });
    render(<InviteLinkBox t={t} workspaceId="ws1" onNotice={vi.fn()} />);
    expect(screen.queryByTestId("collab-invite-link-pays")).toBeNull();
    fireEvent.change(screen.getByTestId("collab-invite-link-role"), { target: { value: "edit" } });
    expect(screen.getByTestId("collab-invite-link-pays").textContent).toBe(
      "People who join with this link can use Moe on the workspace's balance."
    );
  });

  it("a refusal shows the server's line", async () => {
    const onNotice = vi.fn();
    apiFetch.mockImplementation(async (_p: string, init?: { method?: string }) => {
      if (init?.method === "PUT")
        throw refusal(403, { line: "owner_adds", vars: { name: "Olga" } });
      return { link: null };
    });
    render(<InviteLinkBox t={t} workspaceId="ws1" onNotice={onNotice} />);
    fireEvent.click(screen.getByTestId("collab-invite-link-copy"));
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith({
        kind: "bad",
        line: "owner_adds",
        vars: { name: "Olga" },
      })
    );
  });
});

describe("/join/<token> (public)", () => {
  it("keeps the token for this tab and moves on to /join, so no token rides a sign-in redirect", async () => {
    render(<InviteLinkLanding />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/join"));
    expect(pendingJoin()).toBe(TOKEN);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe("/join (signed in)", () => {
  it("waits for the Terms step, then joins once with the token in the body, drops it and opens the workspace", async () => {
    hold();
    apiFetch.mockImplementation(async (p: string) =>
      p === "/invite-links/join" ? { workspaceId: "ws9", joined: true } : { lines: {} }
    );
    const { rerender } = render(
      <ConsentClearContext.Provider value={false}>
        <JoinByLinkPage />
      </ConsentClearContext.Provider>
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(apiFetch.mock.calls.some((c) => c[0] === "/invite-links/join")).toBe(false);

    rerender(
      <ConsentClearContext.Provider value={true}>
        <JoinByLinkPage />
      </ConsentClearContext.Provider>
    );
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/workspace/ws9"));
    const joins = apiFetch.mock.calls.filter((c) => c[0] === "/invite-links/join");
    expect(joins).toEqual([
      ["/invite-links/join", { method: "POST", body: JSON.stringify({ token: TOKEN }) }],
    ]);
    expect(pendingJoin()).toBeNull();
  });

  it("no token held (storage refused, or opened by hand): the dead-link line, no call", async () => {
    render(<JoinByLinkPage />);
    expect((await screen.findByTestId("join-by-link-line")).textContent).toBe(
      COLLAB_LINES_DEFAULT.link_dead
    );
    expect(apiFetch.mock.calls.some((c) => c[0] === "/invite-links/join")).toBe(false);
  });

  it("a dead link (404, whatever it says) shows 'no longer works' and a way home; the token is dropped", async () => {
    hold();
    apiFetch.mockRejectedValue(refusal(404, { error: "workspace_not_found" }));
    render(<JoinByLinkPage />);
    expect((await screen.findByTestId("join-by-link-line")).textContent).toBe(
      COLLAB_LINES_DEFAULT.link_dead
    );
    expect(screen.getByText(COLLAB_LINES_DEFAULT.link_home).getAttribute("href")).toBe(
      "/dashboard"
    );
    expect(replace).not.toHaveBeenCalled();
    expect(pendingJoin()).toBeNull();
  });

  it("a full workspace shows the plain line with the owner's name", async () => {
    hold();
    apiFetch.mockRejectedValue(
      refusal(409, { error: "workspace_full", line: "link_full", vars: { name: "Olga", max: 5 } })
    );
    render(<JoinByLinkPage />);
    expect((await screen.findByTestId("join-by-link-line")).textContent).toBe(
      "This workspace is full. Ask Olga, the owner, to free a place."
    );
  });
});

describe("resume after sign-up", () => {
  it("sign-up landed elsewhere with a link held: on to /join", async () => {
    hold();
    render(<PendingJoinResume />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/join"));
  });

  it("nothing held, or already on /join: stays put", async () => {
    render(<PendingJoinResume />);
    hold();
    nav.pathname = "/join";
    render(<PendingJoinResume />);
    await new Promise((r) => setTimeout(r, 20));
    expect(replace).not.toHaveBeenCalled();
  });
});
