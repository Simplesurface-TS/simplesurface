// @vitest-environment jsdom

/**
 * K1 — every collaboration element from mock-up v2: absent while the switch is off, present while it is on, only the
 * People button in a solo workspace, and what each one does. People, the header count and the markers run on the
 * workspace's real people since K3 (GET /workspaces/:id/people, mocked here); check-out on real leases since K7
 * (GET /workspaces/:id/leases, mocked here). Plus the
 * anti-drift test (every line the web asks for exists in copy:collab.LINES), the words we never use, tokens only, and
 * the accents.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  COLLAB_LINES_DEFAULT,
  type CollabPerson,
  type ItemLease,
  type TeamLine,
} from "@simplesurface/shared";

const apiFetch = vi.fn();
vi.mock("@/lib/api", () => ({
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  apiListSimpleDocVersions: (id: string) => apiFetch(`/documents/${id}/simpledoc/versions`),
}));
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "u-test" }) }));

import { useLeaseStore } from "@/lib/collab/leases";
import {
  __resetCollabLinesForTests,
  __resetCollabSwitchForTests,
  accentFor,
  fillLine,
  useCollabEnabled,
} from "@/lib/collab/use-collab";
import { resetPeopleRetryForTests, usePeopleStore } from "@/lib/collab/people";
import { initialsOf } from "../parts";
import {
  REAL_PEOPLE,
  collabIds,
  collabSwitch,
  peopleOf,
  seedShared,
} from "@/lib/collab/__tests__/collab-test-utils";
import { useCommandsStore } from "@/lib/commands-store";
import { CollabHeaderCluster, CollabViewPill } from "../header-cluster";
import { CollabCanvasOverlay } from "../canvas-overlay";
import { OwnBlockMark } from "../own-block-mark";
import {
  CanViewComposer,
  PayHint,
  TeamPanelHost,
  TeamRow,
  TeamThread,
  useCollabViewOnly,
} from "../team";
import { MoeChatTabs } from "@/components/workspace/moe-chat-tabs";
import { TEAM_POLL_MS, useTeamStore } from "@/lib/collab/team";
import { LockMarker, PeopleMarker, WorkspaceRowMarks } from "../markers";
import { CollabCheckoutBar } from "../checkout-bar";
import { onBeforeCheckIn } from "@/lib/collab/checkout-kind";
import { OwnBlockMenuItems } from "../block-menu-items";
import { useCollab } from "@/lib/collab/use-collab";
import { useSharedStore as useSharedStoreForTest } from "@/lib/collab/shared";
import { useCanvasLiveStore } from "@/lib/collab/live";
import { AWAY_MS, resetCameBackForTests } from "@/lib/use-came-back";

const L = COLLAB_LINES_DEFAULT;
const f = fillLine;

function Header({
  canvas = true,
  onOpenCanvas = () => {},
}: {
  canvas?: boolean;
  onOpenCanvas?: () => void;
}) {
  const collab = useCollab();
  // Top bar B: the Can view pill sits with the workspace's name (left zone); the rest on the right.
  return collab ? (
    <>
      <CollabViewPill collab={collab} />
      <CollabHeaderCluster collab={collab} canvasVisible={canvas} onOpenCanvas={onOpenCanvas} />
    </>
  ) : null;
}
function Overlay() {
  const collab = useCollab();
  return collab ? <CollabCanvasOverlay collab={collab} /> : null;
}
/** What Can view changes around the Moe panel: the chat tabs' new chat, and the composer (as moe-prompt mounts it). */
function ViewerChrome() {
  const viewOnly = useCollabViewOnly();
  return (
    <>
      <MoeChatTabs workspaceId="ws-1" closeLabel="Close Moe" />
      {viewOnly ? <CanViewComposer /> : <div data-testid="moe-prompt-input-row" />}
    </>
  );
}
function RowMarks() {
  const w = useCommandsStore((s) => s.workspaces[0]);
  return w ? <WorkspaceRowMarks workspace={w} /> : null;
}

/** The mocked API: the lines, ws-1's real people as `me` sees them, its Team thread and its month of Moe. */
let me = "u-rahul";
/** ws-1's people for this test, when not REAL_PEOPLE. */
let peopleOverride: CollabPerson[] | null = null;
/** 0144 — is the workspace's invite link on (GET /workspaces/ws-1/invite-link). */
let inviteLinkOn = false;
let teamLines: TeamLine[] = [];
let teamPostRefusal: Error | null = null;
/** What GET /workspaces/ws-1/team/unread answers; marking read sets it to 0. */
let teamUnread = 0;
const teamLine = (n: number, authorId: string, authorName: string, text: string): TeamLine => ({
  id: `line-${n}`,
  authorId,
  authorName,
  text,
  createdAt: `2026-10-29T08:${String(50 + n).padStart(2, "0")}:00.000Z`,
});
/** K7 — ws-1's live check-outs (doc-1 is the simpledoc), and what the next lease action answers. */
const at = (h: number, m: number) => new Date(2026, 9, 30, h, m).toISOString();
const leaseBy = (holderId: string, holderName: string): ItemLease => ({
  itemId: "doc-1",
  itemType: "simpledoc",
  holderId,
  holderName,
  acquiredAt: at(14, 2),
  expiresAt: at(18, 2),
});
let leasesNow: ItemLease[] = [];
let leaseAnswer: (path: string) => Promise<unknown> = () => Promise.resolve({ lease: null });
const teamReads = () =>
  apiFetch.mock.calls.filter(
    ([p, init]) =>
      String(p).startsWith("/workspaces/ws-1/team") && !String(p).endsWith("/unread") && !init
  ).length;
const unreadAsks = () =>
  apiFetch.mock.calls.filter(([p]) => p === "/workspaces/ws-1/team/unread").length;
const readMarks = () =>
  apiFetch.mock.calls
    .filter(([p]) => p === "/workspaces/ws-1/team/read")
    .map(([, init]) => JSON.parse((init as { body: string }).body) as { through: string });
function routeApi(path: string, init?: { method?: string; body?: string }) {
  if (path === "/workspaces/collab-lines") return Promise.resolve({ lines: {} });
  if (path === "/workspaces/ws-1/people/spend")
    return Promise.resolve({
      since: "2026-10-01T00:00:00.000Z",
      people: [
        { userId: "u-priya", asks: 2, usd: 0.43 },
        { userId: "u-rahul", asks: 5, usd: 1.37 },
      ],
    });
  if (path === "/workspaces/ws-1/team/unread")
    return Promise.resolve({ unread: teamUnread, lastAt: teamLines.at(-1)?.createdAt ?? null });
  if (path === "/workspaces/ws-1/team/read") {
    teamUnread = 0;
    return Promise.resolve({ unread: 0, lastAt: teamLines.at(-1)?.createdAt ?? null });
  }
  if (path.startsWith("/workspaces/ws-1/team")) {
    if (init?.method === "POST") {
      if (teamPostRefusal) return Promise.reject(teamPostRefusal);
      const text = (JSON.parse(init.body ?? "{}") as { text: string }).text;
      const sent = teamLine(teamLines.length + 1, me, me === "u-meera" ? "Meera" : "Rahul", text);
      teamLines = [...teamLines, sent];
      return Promise.resolve({ sent });
    }
    const after = new URLSearchParams(path.split("?")[1] ?? "").get("after");
    const from = after ? teamLines.findIndex((l) => l.id === after) + 1 : 0;
    const lines = teamLines.slice(from);
    return Promise.resolve({ lines, cursor: lines.at(-1)?.id ?? after, maxChars: 2000 });
  }
  // The list refresh after a change: the same rows.
  if (path.startsWith("/workspaces?") || path === "/workspaces")
    return Promise.resolve(useCommandsStore.getState().workspaces);
  if (path === "/workspaces/ws-1/invite-link")
    return Promise.resolve({
      link: inviteLinkOn ? { url: "https://app.test/join/" + "a".repeat(43), role: "view" } : null,
    });
  if (path === "/workspaces/ws-1/people" && (!init?.method || init.method === "GET"))
    return Promise.resolve(peopleOf(me, peopleOverride ?? undefined));
  if (path === "/workspaces/ws-1/leases")
    return Promise.resolve({ me, team: true, lockHours: 6, leases: leasesNow });
  if (path === "/documents/doc-1/simpledoc/versions")
    return Promise.resolve([{ id: "v", reason: "x", checkinN: 7 }]);
  if (path.startsWith("/documents/doc-1/lease") && init?.method === "POST")
    return leaseAnswer(path);
  return Promise.resolve(undefined);
}
/** apiFetch's refusal: the error carries the server's body. */
const refusal = (line: string, vars?: Record<string, unknown>) =>
  Object.assign(new Error("refused"), { body: { error: "x", line, vars } });

/** Every element, mounted the way its host mounts it. */
function Everything() {
  return (
    <>
      <Header />
      <Overlay />
      <OwnBlockMark blockId="p-table" />
      <OwnBlockMark blockId="real-1" />
      <TeamRow />
      <PayHint />
      <PeopleMarker />
      <RowMarks />
      <LockMarker documentId="doc-1" />
      <CollabCheckoutBar documentId="doc-1" />
      <OwnBlockMenuItems blockId="real-1" itemStyle={{}} onClose={() => {}} />
    </>
  );
}

beforeEach(() => {
  __resetCollabLinesForTests();
  __resetCollabSwitchForTests();
  seedShared();
  me = "u-rahul";
  peopleOverride = null;
  inviteLinkOn = false;
  teamPostRefusal = null;
  teamUnread = 0;
  leasesNow = [leaseBy("u-priya", "Priya Rao")];
  leaseAnswer = () => Promise.resolve({ lease: null });
  useLeaseStore.setState({ byWorkspace: {}, notes: {} });
  teamLines = [
    teamLine(1, "u-rahul", "Rahul", "Rahul, can you pull charger counts by state?"),
    teamLine(2, "u-priya", "Priya Rao", "On it."),
  ];
  useTeamStore.setState({ byWorkspace: {}, unread: {}, readThrough: {} });
  apiFetch.mockReset();
  apiFetch.mockImplementation(routeApi);
});
afterEach(() => {
  cleanup();
  collabSwitch(false);
});

describe("the switch", () => {
  it("off: no collaboration element renders anywhere, and the lines are never fetched", () => {
    collabSwitch(false);
    const { container } = render(<Everything />);
    expect(collabIds(container)).toEqual([]);
    expect(container.innerHTML).toBe("");
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("on, team: every element renders", async () => {
    collabSwitch(true);
    render(<Everything />);
    // Who is here lists the real members (K5): it shows once People has loaded.
    await waitFor(() => expect(screen.getByTestId("collab-presence")).toBeTruthy());
    for (const id of [
      "collab-header",
      "collab-presence",
      "collab-shared-button",
      "collab-people-button",
      "collab-show-strip",
      "collab-author-mark",
      "collab-own-mark",
      "collab-team-row",
      "collab-pay-hint",
      "collab-people-marker",
      "collab-row-marks",
      "collab-lock-marker",
      "collab-checkout",
      "collab-menu-share",
    ])
      expect(screen.getAllByTestId(id).length, id).toBeGreaterThan(0);
  });

  // Top bar B (rewritten on purpose): solo gets Share (the People dialog's door), with no count.
  it("on, solo: the Share button is the only addition", () => {
    collabSwitch(true, "solo");
    const { container } = render(<Everything />);
    const ids = new Set(collabIds(container));
    expect([...ids].sort()).toEqual(["collab-header", "collab-people-button"].sort());
  });

  it("reads the Bench's words from GET /workspaces/collab-lines, over the shared defaults", async () => {
    // Top bar B (rewritten on purpose): the header's word is Share now (People has no button of its own).
    apiFetch.mockResolvedValue({ lines: { share: "Invite" } });
    collabSwitch(true);
    render(<Header />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/workspaces/collab-lines"));
    await waitFor(() => expect(screen.getByText("Invite")).toBeTruthy());
  });

  it("falls back to the shared defaults when the lines don't load", async () => {
    apiFetch.mockRejectedValue(new Error("down"));
    collabSwitch(true);
    render(<Header />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(screen.getByText(L.share)).toBeTruthy();
  });
});

describe("header", () => {
  it("shows who is here, the Shared count of blocks you haven't seen, and the People count", async () => {
    collabSwitch(true);
    // K5 — the live canvas's presence: Priya has it open; I (Rahul) am looking at it; Meera is not here.
    act(() => useCanvasLiveStore.setState({ here: ["u-priya"] }));
    render(<Header />);
    const presence = await waitFor(() => screen.getByTestId("collab-presence"));
    const avatars = within(presence).getAllByTestId("collab-avatar");
    expect(avatars.map((a) => a.getAttribute("data-person"))).toEqual([
      "u-priya",
      "u-rahul",
      "u-meera",
    ]);
    const titles = [...presence.children].map((c) => c.getAttribute("title"));
    expect(titles).toEqual([
      f(L.here_now, { name: "Priya Rao" }),
      f(L.here_now, { name: f(L.you, { name: "Rahul" }) }),
      f(L.not_here, { name: "Meera" }),
    ]);
    act(() => useCanvasLiveStore.setState({ here: [] }));
    // Two blocks of others are shared; Arjun has seen Priya's table in the list, not Rahul's note.
    act(() => useSharedStoreForTest.setState({ seen: ["p-table"] }));
    expect(screen.getByTestId("collab-shared-count").textContent).toBe("1");
    // Top bar B: no People count in the bar; the faces and Share both open People.
    expect(screen.queryByTestId("collab-people-count")).toBeNull();
    expect(screen.getByTestId("collab-people-button").textContent).toBe(L.share);
  });

  // Top bar B (rewritten on purpose): Shared used to vanish with the canvas, shifting everything right of it. It
  // shows for a team whatever the canvas state; its click opens the canvas first, where the list lives.
  it("shows the Shared button with the canvas closed, and opens the canvas on click", () => {
    collabSwitch(true);
    const openCanvas = vi.fn();
    render(<Header canvas={false} onOpenCanvas={openCanvas} />);
    fireEvent.click(screen.getByTestId("collab-shared-button"));
    expect(openCanvas).toHaveBeenCalledTimes(1);
    expect(useSharedStoreForTest.getState().open).toBe(true);
    act(() => useSharedStoreForTest.getState().setOpen(false));
  });
});

describe("People (real people, K3)", () => {
  const open = async (as: string) => {
    me = as;
    render(<Header />);
    fireEvent.click(screen.getByTestId("collab-people-button"));
    const dialog = screen.getByTestId("collab-people-dialog");
    await waitFor(() => expect(within(dialog).getAllByTestId("collab-person")).toHaveLength(4));
    return dialog;
  };
  const calls = (method: string) =>
    apiFetch.mock.calls.filter(
      ([, init]) => (init as { method?: string } | undefined)?.method === method
    );
  const notice = () => screen.getByTestId("collab-people-notice").textContent;

  it("lists the workspace's people and its counts, with no sample line", async () => {
    collabSwitch(true);
    const dialog = await open("u-rahul");
    expect(within(dialog).queryByText(L.preview)).toBeNull();
    expect(screen.getByTestId("collab-people-counts").textContent).toBe(
      `${f(L.people_count, { count: 4, max: 5 })} · ${f(L.domain_count, { count: 2, max: 2 })}`
    );
    expect(within(dialog).getByText(f(L.you, { name: "Rahul" }))).toBeTruthy();
    expect(within(dialog).getByText(L.invited)).toBeTruthy();
  });

  it("for the owner: an add shows the server's line, refused or held", async () => {
    collabSwitch(true, "team", "owner");
    await open("u-priya");
    const add = async (email: string, reply: () => Promise<unknown>, line: string) => {
      apiFetch.mockImplementationOnce(reply);
      fireEvent.change(screen.getByTestId("collab-add-email"), { target: { value: email } });
      fireEvent.click(screen.getByTestId("collab-add"));
      await waitFor(() => expect(notice()).toBe(line));
    };
    await add(
      "aman@gmail.com",
      () => Promise.reject(refusal("domains", { max: 2 })),
      f(L.domains, { max: 2 })
    );
    await add(
      "dev@ardent.co",
      () => Promise.reject(refusal("full", { max: 5 })),
      f(L.full, { max: 5 })
    );
    // No line from the server (offline, a 500): the plain failure line, never a code.
    await add("x@ardent.co", () => Promise.reject(new Error("HTTP 500")), L.people_failed);
    await add(
      "dev@ardent.co",
      () =>
        Promise.resolve({
          person: REAL_PEOPLE[3],
          mailed: false,
          line: "invite_not_sent",
          vars: { name: "dev@ardent.co" },
        }),
      f(L.invite_not_sent, { name: "dev@ardent.co" })
    );
    expect(calls("POST")[0]![1]).toMatchObject({
      body: JSON.stringify({ email: "aman@gmail.com", role: "edit", pays: true }),
    });
  });

  it("for the owner: role, pay switch, remove after a confirm, cancel an invite", async () => {
    collabSwitch(true, "team", "owner");
    await open("u-priya");
    fireEvent.change(screen.getByLabelText(`${L.role_head}: Rahul`), {
      target: { value: "view" },
    });
    await waitFor(() => expect(notice()).toBe(f(L.role_now_view, { name: "Rahul" })));
    expect(calls("PATCH")[0]).toEqual([
      "/workspaces/ws-1/people/u-rahul",
      { method: "PATCH", body: JSON.stringify({ role: "view" }) },
    ]);
    fireEvent.click(screen.getByLabelText(`${L.pays_head}: Rahul`));
    await waitFor(() => expect(calls("PATCH")).toHaveLength(2));
    expect(calls("PATCH")[1]![1]).toEqual({
      method: "PATCH",
      body: JSON.stringify({ pays: false }),
    });

    fireEvent.click(screen.getByLabelText(f(L.remove_person, { name: "Rahul" })));
    expect(screen.getByText(f(L.remove_body, { name: "Rahul" }))).toBeTruthy();
    fireEvent.click(screen.getByTestId("collab-remove-confirm-confirm"));
    await waitFor(() => expect(notice()).toBe(f(L.removed, { name: "Rahul" })));
    expect(calls("DELETE")[0]![0]).toBe("/workspaces/ws-1/people/u-rahul");

    fireEvent.click(screen.getByLabelText(f(L.cancel_invite, { name: "kavya@ardent.co" })));
    fireEvent.click(screen.getByTestId("collab-remove-confirm-confirm"));
    await waitFor(() => expect(calls("DELETE")).toHaveLength(2));
    expect(calls("DELETE")[1]![0]).toBe("/workspaces/ws-1/invites/inv-1");
  });

  it("0144: removing someone while the invite link is on says they can join again with it", async () => {
    collabSwitch(true, "team", "owner");
    inviteLinkOn = true;
    await open("u-priya");
    await screen.findByTestId("collab-invite-link-off");
    fireEvent.click(screen.getByLabelText(f(L.remove_person, { name: "Rahul" })));
    expect(
      screen.getByText(`${f(L.remove_body, { name: "Rahul" })} ${L.remove_link_on}`)
    ).toBeTruthy();
  });

  it("S3: a full workspace shows the full line before Add is pressed, and Add is off", async () => {
    collabSwitch(true, "team", "owner");
    peopleOverride = [
      ...REAL_PEOPLE,
      { ...REAL_PEOPLE[3]!, id: "inv-2", name: "dev@ardent.co", email: "dev@ardent.co" },
    ];
    me = "u-priya";
    render(<Header />);
    fireEvent.click(screen.getByTestId("collab-people-button"));
    const dialog = screen.getByTestId("collab-people-dialog");
    await waitFor(() => expect(within(dialog).getAllByTestId("collab-person")).toHaveLength(5));
    expect(screen.getByTestId("collab-add-full").textContent).toBe(f(L.full, { max: 5 }));
    const button = screen.getByTestId("collab-add") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByTestId("collab-add-email"), {
      target: { value: "one-more@ardent.co" },
    });
    fireEvent.keyDown(screen.getByTestId("collab-add-email"), { key: "Enter" });
    expect(calls("POST")).toHaveLength(0);
  });

  it("S3: Remove keeps its confirm open and busy until the server answers, then says so", async () => {
    collabSwitch(true, "team", "owner");
    await open("u-priya");
    let answer: (v: unknown) => void = () => {};
    apiFetch.mockImplementation((path: string, init?: { method?: string }) =>
      init?.method === "DELETE"
        ? new Promise((resolve) => {
            answer = resolve;
          })
        : routeApi(path, init)
    );
    fireEvent.click(screen.getByLabelText(f(L.remove_person, { name: "Rahul" })));
    // The confirm is a dialog of its own, opened from inside the People dialog: its press reaches the server.
    fireEvent.click(screen.getByTestId("collab-remove-confirm-confirm"));
    await waitFor(() => expect(calls("DELETE")).toHaveLength(1));
    expect(calls("DELETE")[0]![0]).toBe("/workspaces/ws-1/people/u-rahul");
    // While it is with the server: still open, both buttons busy; a second press sends nothing.
    expect(screen.getByTestId("collab-remove-confirm")).toBeTruthy();
    const confirmBtn = screen.getByTestId("collab-remove-confirm-confirm") as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);
    expect((screen.getByTestId("collab-remove-confirm-cancel") as HTMLButtonElement).disabled).toBe(
      true
    );
    fireEvent.click(confirmBtn);
    expect(calls("DELETE")).toHaveLength(1);
    await act(async () => answer(undefined));
    await waitFor(() => expect(screen.queryByTestId("collab-remove-confirm")).toBeNull());
    await waitFor(() => expect(notice()).toBe(f(L.removed, { name: "Rahul" })));
  });

  it("a refused change shows the server's line (a 403 reads as the owner's line, never a code)", async () => {
    collabSwitch(true, "team", "owner");
    await open("u-priya");
    apiFetch.mockImplementationOnce(() =>
      Promise.reject(refusal("owner_adds", { name: "Priya Rao" }))
    );
    fireEvent.change(screen.getByLabelText(`${L.role_head}: Rahul`), {
      target: { value: "view" },
    });
    await waitFor(() => expect(notice()).toBe(f(L.owner_adds, { name: "Priya Rao" })));
  });

  it("for everyone else: read-only, the owner's line, and Leave on their own row", async () => {
    collabSwitch(true);
    await open("u-rahul");
    expect(screen.queryByTestId("collab-add-box")).toBeNull();
    expect(screen.queryByTestId("collab-role-select")).toBeNull();
    expect(screen.queryByTestId("collab-pay-switch")).toBeNull();
    expect(screen.getByTestId("collab-owner-adds").textContent).toBe(
      f(L.owner_adds, { name: "Priya Rao" })
    );
    fireEvent.click(screen.getByTestId("collab-leave"));
    expect(screen.getByText(L.leave_body)).toBeTruthy();
    fireEvent.click(screen.getByTestId("collab-remove-confirm-confirm"));
    await waitFor(() => expect(calls("DELETE")[0]![0]).toBe("/workspaces/ws-1/people/u-rahul"));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/dashboard"));
  });

  it("Can view: the one line, shown once, and the Can view pill", async () => {
    collabSwitch(true, "team", "viewer");
    await open("u-meera");
    expect(screen.getByText(L.can_view)).toBeTruthy();
    expect(screen.getByTestId("collab-view-pill")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Dismiss"));
    expect(screen.queryByText(L.can_view)).toBeNull();
  });
});

describe("markers (real people, K3)", () => {
  it("someone else's shared workspace: the count and the owner's by-line", () => {
    collabSwitch(true);
    render(<RowMarks />);
    expect(screen.getByTestId("collab-people-marker").textContent).toBe("4");
    expect(screen.getByTestId("collab-byline").textContent).toBe(f(L.byline, { name: "Priya" }));
  });

  it("your own: the count, no by-line; a workspace of one: nothing", () => {
    collabSwitch(true, "team", "owner");
    const { unmount } = render(<RowMarks />);
    expect(screen.getByTestId("collab-people-marker")).toBeTruthy();
    expect(screen.queryByTestId("collab-byline")).toBeNull();
    unmount();
    collabSwitch(true, "solo", "owner");
    const { container } = render(<RowMarks />);
    expect(container.innerHTML).toBe("");
  });
});

describe("Moe's work here (K6, real spend, the owner only)", () => {
  it("the owner's People shows this month per person from the workspace's funding; Can view says no Moe", async () => {
    collabSwitch(true, "team", "owner");
    me = "u-priya";
    render(<Header />);
    fireEvent.click(screen.getByTestId("collab-people-button"));
    const section = await screen.findByTestId("collab-moes-work");
    expect(apiFetch).toHaveBeenCalledWith("/workspaces/ws-1/people/spend");
    expect(within(section).getByText(f(L.spend_title, { time: "October" }))).toBeTruthy();
    expect(section.textContent).toContain("$1.80");
    const rows = within(section).getAllByTestId("collab-moes-work-row");
    expect(rows.map((r) => r.textContent)).toEqual([
      // Each row: the avatar's initials (two letters since top bar B), the name, the asks and the dollars.
      `PR${f(L.you, { name: "Priya Rao" })}${f(L.spend_asks, { count: 2 })}$0.43`,
      `RARahul${f(L.spend_asks, { count: 5 })}$1.37`,
      `MEMeera${L.spend_view}`,
    ]);
  });

  it("is not shown to anyone but the owner", async () => {
    collabSwitch(true);
    me = "u-rahul";
    render(<Header />);
    fireEvent.click(screen.getByTestId("collab-people-button"));
    await waitFor(() => expect(screen.getAllByTestId("collab-person")).toHaveLength(4));
    expect(screen.queryByTestId("collab-moes-work")).toBeNull();
    expect(apiFetch).not.toHaveBeenCalledWith("/workspaces/ws-1/people/spend");
  });
});

describe("Team (K6, real thread)", () => {
  it("pinned, opens on real lines, and a line you send is posted and read back", async () => {
    collabSwitch(true);
    render(
      <>
        <TeamRow />
        <TeamThread />
      </>
    );
    expect(screen.getByText(L.your_chats)).toBeTruthy();
    await waitFor(() => expect(screen.getAllByTestId("collab-team-line")).toHaveLength(2));
    const first = screen.getAllByTestId("collab-team-line")[0]!.textContent;
    expect(first).toContain("Rahul, can you pull charger counts by state?");
    // My own line reads "Rahul (you)".
    expect(first).toContain(f(L.you, { name: "Rahul" }));
    fireEvent.change(screen.getByTestId("collab-team-input"), { target: { value: "Done." } });
    fireEvent.click(screen.getByTestId("collab-team-send"));
    await waitFor(() => expect(screen.getAllByTestId("collab-team-line")).toHaveLength(3));
    expect(apiFetch).toHaveBeenCalledWith("/workspaces/ws-1/team", {
      method: "POST",
      body: JSON.stringify({ text: "Done." }),
    });
    // The read after the send asks only for what is new since the cursor.
    expect(apiFetch).toHaveBeenCalledWith("/workspaces/ws-1/team?after=line-2");
    expect(screen.getByText(L.team_free)).toBeTruthy();
  });

  it("re-reads when the tab comes back after a while away (not on a quick look away), and on Refresh", async () => {
    resetCameBackForTests();
    collabSwitch(true);
    render(<TeamThread />);
    await waitFor(() => expect(teamReads()).toBe(1));
    const backAfter = (ms: number) => {
      const left = Date.now();
      act(() => {
        window.dispatchEvent(new Event("blur"));
      });
      const spy = vi.spyOn(Date, "now").mockReturnValue(left + ms);
      try {
        act(() => {
          document.dispatchEvent(new Event("visibilitychange"));
          window.dispatchEvent(new Event("focus"));
        });
      } finally {
        spy.mockRestore();
      }
    };
    backAfter(5_000);
    await new Promise((r) => setTimeout(r, 20));
    expect(teamReads()).toBe(1);
    backAfter(AWAY_MS + 1_000);
    await waitFor(() => expect(teamReads()).toBe(2));
    fireEvent.click(screen.getByTestId("collab-team-refresh"));
    await waitFor(() => expect(teamReads()).toBe(3));
  });

  it("a refused line shows the server's line", async () => {
    collabSwitch(true);
    render(<TeamThread />);
    await waitFor(() => expect(screen.getAllByTestId("collab-team-line")).toHaveLength(2));
    teamPostRefusal = refusal("team_too_long", { max: 2000 });
    fireEvent.change(screen.getByTestId("collab-team-input"), { target: { value: "long" } });
    fireEvent.click(screen.getByTestId("collab-team-send"));
    await waitFor(() =>
      expect(screen.getByTestId("collab-team-notice").textContent).toBe(
        f(L.team_too_long, { max: 2000 })
      )
    );
  });

  it("Can view writes in Team; has no Moe composer and no new chat, with the one line", async () => {
    collabSwitch(true, "team", "viewer");
    me = "u-meera";
    render(
      <>
        <TeamThread />
        <ViewerChrome />
      </>
    );
    await waitFor(() => expect(screen.getByTestId("collab-can-view-composer")).toBeTruthy());
    expect(screen.getByTestId("collab-can-view-composer").textContent).toBe(L.can_view);
    expect(screen.queryByTestId("moe-chat-tabs-new")).toBeNull();
    expect(screen.queryByTestId("moe-prompt-input-row")).toBeNull();
    await waitFor(() => expect(screen.getAllByTestId("collab-team-line")).toHaveLength(2));
    fireEvent.change(screen.getByTestId("collab-team-input"), { target: { value: "A note." } });
    fireEvent.click(screen.getByTestId("collab-team-send"));
    await waitFor(() => expect(screen.getAllByTestId("collab-team-line")).toHaveLength(3));
  });

  it("Can edit keeps the composer and the new chat", async () => {
    collabSwitch(true);
    render(<ViewerChrome />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/workspaces/ws-1/people"));
    expect(screen.queryByTestId("collab-can-view-composer")).toBeNull();
    expect(screen.getByTestId("moe-chat-tabs-new")).toBeTruthy();
    expect(screen.getByTestId("moe-prompt-input-row")).toBeTruthy();
  });
});

describe("who pays (K6): the hint under the composer reads the real switch", () => {
  it("on: the workspace pays; off: your balance pays; the owner: the workspace", async () => {
    collabSwitch(true);
    const first = render(<PayHint />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/workspaces/ws-1/people"));
    await waitFor(() => expect(screen.getByTestId("collab-pay-hint").textContent).toBe(L.ws_pays));
    first.unmount();
    peopleOverride = REAL_PEOPLE.map((p) => (p.id === "u-rahul" ? { ...p, pays: false } : p));
    collabSwitch(true);
    const second = render(<PayHint />);
    await waitFor(() => expect(screen.getByTestId("collab-pay-hint").textContent).toBe(L.you_pay));
    second.unmount();
    peopleOverride = null;
    collabSwitch(true, "team", "owner");
    me = "u-priya";
    render(<PayHint />);
    await waitFor(() => expect(screen.getByTestId("collab-pay-hint").textContent).toBe(L.ws_pays));
  });

  it("Can view: no pay hint (no Moe)", async () => {
    collabSwitch(true, "team", "viewer");
    me = "u-meera";
    const { container } = render(<PayHint />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/workspaces/ws-1/people"));
    await act(async () => {});
    expect(container.innerHTML).toBe("");
  });
});

describe("solo vs two people (K6): nothing but People until a second member is in", () => {
  const hosts: Array<[string, () => React.ReactElement, string]> = [
    ["header presence", () => <Header />, "collab-presence"],
    ["header Shared button", () => <Header />, "collab-shared-button"],
    ["canvas Show strip and Shared list", () => <Overlay />, "collab-show-strip"],
    [
      "author chip on a shared block",
      () => <OwnBlockMark blockId="p-table" />,
      "collab-author-mark",
    ],
    ["Only you on my block", () => <OwnBlockMark blockId="real-1" />, "collab-own-mark"],
    [
      "Share in the block menu",
      () => <OwnBlockMenuItems blockId="real-1" itemStyle={{}} onClose={() => {}} />,
      "collab-menu-share",
    ],
    ["Team row", () => <TeamRow />, "collab-team-row"],
    ["sidebar people marker", () => <PeopleMarker />, "collab-people-marker"],
    ["pay hint", () => <PayHint />, "collab-pay-hint"],
    ["lock marker", () => <LockMarker documentId="doc-1" />, "collab-lock-marker"],
    ["check-out bar", () => <CollabCheckoutBar documentId="doc-1" />, "collab-checkout"],
  ];
  for (const [what, Host, id] of hosts)
    it(`${what}: absent with one member, present with two`, async () => {
      // The owner, one member and an open invite: still a workspace of one.
      me = "u-priya";
      peopleOverride = [REAL_PEOPLE[0]!, REAL_PEOPLE[3]!];
      collabSwitch(true, "team", "owner");
      const solo = render(<Host />);
      await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/workspaces/ws-1/people"));
      await act(async () => {});
      expect(solo.queryAllByTestId(id)).toHaveLength(0);
      solo.unmount();
      // Two members.
      peopleOverride = [REAL_PEOPLE[0]!, REAL_PEOPLE[1]!];
      collabSwitch(true, "team", "owner");
      render(<Host />);
      await waitFor(() => expect(screen.getAllByTestId(id).length).toBeGreaterThan(0));
    });
});

describe("check-out", () => {
  const leasePosts = () =>
    apiFetch.mock.calls
      .filter(([p, init]) => String(p).startsWith("/documents/doc-1/lease") && init)
      .map(([p]) => String(p));

  it("someone else holds it: the holder line and the lock marker; only the owner can release", async () => {
    collabSwitch(true);
    render(
      <>
        <LockMarker documentId="doc-1" />
        <CollabCheckoutBar documentId="doc-1" />
      </>
    );
    await waitFor(() =>
      expect(screen.getByTestId("collab-holder-line").textContent).toBe(
        `${f(L.holder, { name: "Priya Rao", time: "14:02" })} ${f(L.holder_ask, { name: "Priya Rao" })}`
      )
    );
    expect(screen.getByTestId("collab-lock-marker").textContent).toBe("Priya Rao");
    expect(screen.queryByTestId("collab-release")).toBeNull();
    expect(screen.queryByTestId("collab-check-out")).toBeNull();
  });

  it("the owner releases someone else's check-out, and the version is named", async () => {
    me = "u-priya";
    leasesNow = [leaseBy("u-rahul", "Rahul")];
    leaseAnswer = () => {
      leasesNow = [];
      return Promise.resolve({ lease: null, version: 7 });
    };
    collabSwitch(true, "team", "owner");
    render(<CollabCheckoutBar documentId="doc-1" />);
    fireEvent.click(await screen.findByTestId("collab-release"));
    fireEvent.click(within(screen.getByTestId("collab-release-confirm")).getByText(L.release));
    await waitFor(() =>
      expect(screen.getByText(f(L.released, { name: "Rahul", count: 7 }))).toBeTruthy()
    );
    expect(leasePosts()).toEqual(["/documents/doc-1/lease/release"]);
  });

  it("the holder checks in a version; then anyone with Can edit checks it out", async () => {
    me = "u-priya";
    leaseAnswer = (p) => {
      if (p.endsWith("/checkin")) {
        leasesNow = [];
        return Promise.resolve({ lease: null, version: 7 });
      }
      leasesNow = [leaseBy("u-priya", "Priya Rao")];
      return Promise.resolve({ lease: leasesNow[0] });
    };
    collabSwitch(true, "team", "owner");
    render(<CollabCheckoutBar documentId="doc-1" docTitle="EV charging market in India" />);
    fireEvent.click(await screen.findByTestId("collab-check-in"));
    // Sentence case, never all caps (founder, 18 Nov).
    const label = screen.getByText(L.checkin_what);
    expect(label.className).not.toMatch(/uppercase|tracking-/);
    fireEvent.click(screen.getByTestId("collab-checkin-confirm"));
    await waitFor(() => expect(screen.getByText(f(L.checked_in, { count: 7 }))).toBeTruthy());
    fireEvent.click(screen.getByTestId("collab-check-out"));
    await waitFor(() => expect(screen.getByText(/since 14:02/)).toBeTruthy());
    expect(leasePosts()).toEqual(["/documents/doc-1/lease/checkin", "/documents/doc-1/lease"]);
  });

  it("one bar for every file kind: a deck's words still waiting are saved before the check-in ends the lease", async () => {
    me = "u-priya";
    leasesNow = [leaseBy("u-priya", "Priya Rao")];
    const order: string[] = [];
    leaseAnswer = (p) => {
      order.push(p);
      leasesNow = [];
      return Promise.resolve({ lease: null, version: 3 });
    };
    const undo = onBeforeCheckIn("doc-1", async () => {
      order.push("saved words");
    });
    collabSwitch(true, "team", "owner");
    render(<CollabCheckoutBar documentId="doc-1" docTitle="Battery deck" kind="file" />);
    fireEvent.click(await screen.findByTestId("collab-check-in"));
    fireEvent.click(screen.getByTestId("collab-checkin-confirm"));
    await waitFor(() => expect(order).toEqual(["saved words", "/documents/doc-1/lease/checkin"]));
    undo();
  });

  it("someone got there first: the check-out is refused with their line", async () => {
    leasesNow = [];
    leaseAnswer = () => {
      const priya = leaseBy("u-priya", "Priya Rao");
      leasesNow = [priya];
      return Promise.reject(
        Object.assign(new Error("409"), {
          body: { error: "checked_out", line: "holder", lease: priya },
        })
      );
    };
    collabSwitch(true);
    render(<CollabCheckoutBar documentId="doc-1" />);
    fireEvent.click(await screen.findByTestId("collab-check-out"));
    await waitFor(() => expect(screen.getByTestId("collab-holder-line")).toBeTruthy());
  });

  it("Can view: the short holder line, the Can view line, and no Check out", async () => {
    me = "u-meera";
    collabSwitch(true, "team", "viewer");
    render(<CollabCheckoutBar documentId="doc-1" />);
    await waitFor(() =>
      expect(screen.getByTestId("collab-holder-line").textContent).toBe(
        f(L.editing_short, { name: "Priya Rao", time: "14:02" })
      )
    );
    expect(screen.getByText(L.can_view)).toBeTruthy();
    leasesNow = [];
    await act(async () => {
      await useLeaseStore.getState().load("ws-1");
    });
    expect(screen.queryByTestId("collab-check-out")).toBeNull();
  });

  it("my check-out ran out: the line names the hours (setting) and the version it saved", async () => {
    me = "u-rahul";
    leasesNow = [
      { ...leaseBy("u-rahul", "Rahul"), expiresAt: new Date(Date.now() - 60_000).toISOString() },
    ];
    collabSwitch(true);
    render(<CollabCheckoutBar documentId="doc-1" />);
    await screen.findByTestId("collab-check-in");
    leasesNow = [];
    await act(async () => {
      await useLeaseStore.getState().load("ws-1");
    });
    await waitFor(() =>
      expect(screen.getByText(f(L.expired, { hours: 6, count: 7 }))).toBeTruthy()
    );
    expect(L.expired).toContain("{{hours}}");
  });

  it("an Office file's editor reopens when whether I hold it changes", async () => {
    leasesNow = [];
    leaseAnswer = () => {
      leasesNow = [{ ...leaseBy("u-rahul", "Rahul"), itemType: "file" }];
      return Promise.resolve({ lease: leasesNow[0] });
    };
    const reopen = vi.fn();
    collabSwitch(true);
    render(<CollabCheckoutBar documentId="doc-1" kind="file" onMineChange={reopen} />);
    fireEvent.click(await screen.findByTestId("collab-check-out"));
    await waitFor(() => expect(reopen).toHaveBeenCalledTimes(1));
  });
});

describe("top bar B: who is here", () => {
  // A People read left hanging (the loading test) must not answer for the next test.
  afterEach(() => resetPeopleRetryForTests());

  it("solo: Share opens the People dialog; no count and no team wording", async () => {
    collabSwitch(true, "solo");
    render(<Header />);
    const share = screen.getByTestId("collab-people-button");
    expect(share.textContent).toBe(L.share);
    expect(share.getAttribute("aria-label")).toBe(L.share);
    expect(screen.getByTestId("collab-header").textContent).not.toMatch(/\d/);
    expect(screen.queryByTestId("collab-presence")).toBeNull();
    expect(screen.queryByTestId("collab-presence-pending")).toBeNull();
    fireEvent.click(share);
    expect(screen.getByTestId("collab-people-dialog")).toBeTruthy();
  });

  // Team in the top bar (19 Nov, rewritten on purpose): the faces are the Team button now; Share still opens People.
  it("team: the faces carry two-letter initials and are the Team button; Share sits beside them", async () => {
    collabSwitch(true);
    render(
      <>
        <Header />
        <TeamPanelHost />
      </>
    );
    const presence = await waitFor(() => screen.getByTestId("collab-presence"));
    const letters = within(presence)
      .getAllByTestId("collab-avatar")
      .map((a) => a.textContent);
    expect(letters).toEqual(["RA", "PR", "ME"]);
    const button = screen.getByTestId("collab-team-button");
    expect(button.tagName).toBe("BUTTON");
    expect(button.contains(presence)).toBe(true);
    expect(screen.getByTestId("collab-people-button").textContent).toBe(L.share);
    fireEvent.click(button);
    expect(screen.getByTestId("collab-team-panel")).toBeTruthy();
    expect(screen.queryByTestId("collab-people-dialog")).toBeNull();
    fireEvent.click(screen.getByTestId("collab-people-button"));
    expect(screen.getByTestId("collab-people-dialog")).toBeTruthy();
  });

  it("two people with the same first name no longer read the same", () => {
    expect(initialsOf("Joshua Soans")).toBe("JS");
    expect(initialsOf("Joshua Abraham")).toBe("JA");
    expect(initialsOf("Meera")).toBe("ME");
    expect(initialsOf("  ")).toBe("?");
  });

  it("while People loads, the faces' slot is already its size, and Share already works", async () => {
    collabSwitch(true);
    apiFetch.mockImplementation((path: string, init?: { method?: string; body?: string }) =>
      path === "/workspaces/ws-1/people" ? new Promise(() => {}) : routeApi(path, init)
    );
    render(<Header />);
    const pending = screen.getByTestId("collab-presence-pending");
    // The list says four people are in: three circles, the most the bar shows.
    expect(pending.children).toHaveLength(3);
    expect(screen.queryByTestId("collab-presence")).toBeNull();
    fireEvent.click(screen.getByTestId("collab-people-button"));
    expect(screen.getByTestId("collab-people-dialog")).toBeTruthy();
  });

  it("couldn't refresh: the last known faces stay, with a quiet dot that tries again", async () => {
    collabSwitch(true);
    render(<Header />);
    await waitFor(() => screen.getByTestId("collab-presence"));
    expect(screen.queryByTestId("collab-presence-stale")).toBeNull();
    apiFetch.mockImplementation((path: string, init?: { method?: string; body?: string }) =>
      path === "/workspaces/ws-1/people" ? Promise.reject(new Error("down")) : routeApi(path, init)
    );
    await act(async () => {
      await usePeopleStore.getState().load("ws-1");
    });
    expect(
      within(screen.getByTestId("collab-presence")).getAllByTestId("collab-avatar")
    ).toHaveLength(3);
    const dot = screen.getByTestId("collab-presence-stale");
    expect(dot.getAttribute("aria-label")).toBe("Couldn't refresh who is here. Try again");
    apiFetch.mockImplementation(routeApi);
    await act(async () => {
      fireEvent.click(dot);
    });
    await waitFor(() => expect(screen.queryByTestId("collab-presence-stale")).toBeNull());
  });

  it("the Can view pill renders apart from the right cluster (it sits with the name)", async () => {
    collabSwitch(true, "team", "viewer");
    me = "u-meera";
    render(<Header />);
    const pill = await waitFor(() => screen.getByTestId("collab-view-pill"));
    expect(screen.getByTestId("collab-header").contains(pill)).toBe(false);
  });
});

describe("Team in the top bar", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetPeopleRetryForTests();
  });
  const Shell = () => (
    <>
      <Header />
      <TeamPanelHost />
    </>
  );

  it("the button shows what others wrote since I last read; opening it marks read, × and Esc close it", async () => {
    teamUnread = 1;
    collabSwitch(true);
    render(<Shell />);
    const button = await screen.findByTestId("collab-team-button");
    await waitFor(() => expect(screen.getByTestId("collab-team-count").textContent).toBe("1"));
    // 19 Nov: the faces are the button; its name is Team, the count a badge on its corner (its title says it too).
    expect(button.getAttribute("aria-label")).toBe(L.team);
    expect(button.getAttribute("title")).toBe(f(L.team_new, { count: 1 }));
    expect(button.contains(screen.getByTestId("collab-team-count"))).toBe(true);
    expect(screen.getByTestId("collab-team-count").className.split(/\s+/)).toContain("absolute");
    expect(button.className.split(/\s+/)).toContain("relative");
    expect(screen.queryByTestId("collab-team-panel")).toBeNull();
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    const panel = screen.getByTestId("collab-team-panel");
    await waitFor(() => expect(within(panel).getAllByTestId("collab-team-line")).toHaveLength(2));
    // Read through the newest line it shows; the count goes.
    await waitFor(() => expect(readMarks()).toEqual([{ through: "line-2" }]));
    expect(screen.queryByTestId("collab-team-count")).toBeNull();
    expect(button.getAttribute("aria-label")).toBe(L.team);
    expect(button.getAttribute("title")).toBe(L.team);
    // In the panel, no way "back to chats": a × that closes it.
    expect(within(panel).queryByLabelText(L.back_to_chats)).toBeNull();
    fireEvent.click(within(panel).getByTestId("collab-team-close"));
    expect(screen.queryByTestId("collab-team-panel")).toBeNull();
    fireEvent.click(button);
    expect(screen.getByTestId("collab-team-panel")).toBeTruthy();
    // Esc in something beside the panel (a document, the canvas) leaves it open; Esc in the panel closes it.
    const beside = document.createElement("input");
    document.body.appendChild(beside);
    beside.focus();
    fireEvent.keyDown(beside, { key: "Escape" });
    expect(screen.getByTestId("collab-team-panel")).toBeTruthy();
    beside.remove();
    screen.getByTestId("collab-team-input").focus();
    fireEvent.keyDown(screen.getByTestId("collab-team-input"), { key: "Escape" });
    expect(screen.queryByTestId("collab-team-panel")).toBeNull();
    // The button toggles too.
    fireEvent.click(button);
    fireEvent.click(button);
    expect(screen.queryByTestId("collab-team-panel")).toBeNull();
  });

  // 19 Nov (founder's pick): one Team control, the faces. Under 640px one icon stands in for them, badge and all.
  it("the faces are the only Team control; on a phone one icon stands in for them", async () => {
    teamUnread = 2;
    collabSwitch(true);
    render(<Shell />);
    const button = await screen.findByTestId("collab-team-button");
    await waitFor(() => expect(screen.getByTestId("collab-presence")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("collab-team-count").textContent).toBe("2"));
    expect(screen.getAllByRole("button", { name: L.team })).toEqual([button]);
    expect(screen.getByTestId("collab-header").textContent).not.toContain(L.team);
    // The faces wait for 640px; below it the icon shows, and the icon goes at 640px and up.
    const faces = screen.getByTestId("collab-presence");
    expect(faces.className.split(/\s+/)).toEqual(expect.arrayContaining(["hidden", "sm:flex"]));
    const icon = button.querySelector("svg")!;
    expect(icon.getAttribute("class")?.split(/\s+/)).toContain("sm:hidden");
    // Each face keeps its own hover: name and here or not.
    expect([...faces.children].every((c) => c.getAttribute("title"))).toBe(true);
  });

  it("while it is open, a count above zero reads the new line and marks it read", async () => {
    collabSwitch(true);
    render(<Shell />);
    fireEvent.click(await screen.findByTestId("collab-team-button"));
    await waitFor(() => expect(readMarks()).toHaveLength(1));
    teamLines = [...teamLines, teamLine(3, "u-priya", "Priya Rao", "Pulled them.")];
    teamUnread = 1;
    await act(async () => {
      await useTeamStore.getState().loadUnread("ws-1");
    });
    await waitFor(() => expect(screen.getAllByTestId("collab-team-line")).toHaveLength(3));
    expect(apiFetch).toHaveBeenCalledWith("/workspaces/ws-1/team?after=line-2");
    await waitFor(() => expect(readMarks().at(-1)).toEqual({ through: "line-3" }));
    expect(screen.queryByTestId("collab-team-count")).toBeNull();
  });

  it("asks for the count about once a minute, only while the tab shows", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    collabSwitch(true);
    render(<TeamPanelHost />);
    await vi.waitFor(() => expect(unreadAsks()).toBe(1));
    await act(async () => {
      vi.advanceTimersByTime(TEAM_POLL_MS / 2);
    });
    expect(unreadAsks()).toBe(1);
    await act(async () => {
      vi.advanceTimersByTime(TEAM_POLL_MS / 2);
    });
    expect(unreadAsks()).toBe(2);
    const vis = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => {
      vi.advanceTimersByTime(TEAM_POLL_MS * 3);
    });
    expect(unreadAsks()).toBe(2);
    vis.mockRestore();
    await act(async () => {
      vi.advanceTimersByTime(TEAM_POLL_MS);
    });
    expect(unreadAsks()).toBe(3);
  });

  it("solo: no Team button, and nothing asked", async () => {
    me = "u-priya";
    peopleOverride = [REAL_PEOPLE[0]!, REAL_PEOPLE[3]!];
    collabSwitch(true, "solo", "owner");
    render(<Shell />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/workspaces/ws-1/people"));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("collab-team-button")).toBeNull();
    expect(unreadAsks()).toBe(0);
  });

  it("the pinned row in History shows the count too, and opening it there marks read", async () => {
    teamUnread = 3;
    collabSwitch(true);
    render(
      <>
        <TeamPanelHost />
        <TeamRow />
      </>
    );
    const row = screen.getByTestId("collab-team-row");
    await waitFor(() => expect(within(row).getByTestId("collab-team-count").textContent).toBe("3"));
    cleanup();
    render(<TeamThread />);
    await waitFor(() => expect(readMarks()).toEqual([{ through: "line-2" }]));
  });

  it("a held simpledoc's 'ask … in Team' opens the Team panel", async () => {
    collabSwitch(true);
    render(
      <>
        <CollabCheckoutBar documentId="doc-1" />
        <TeamPanelHost />
      </>
    );
    const link = await screen.findByTestId("collab-team-link");
    expect(link.textContent).toBe(L.team);
    expect(screen.getByTestId("collab-holder-line").textContent).toContain(
      f(L.holder_ask, { name: "Priya Rao" })
    );
    fireEvent.click(link);
    expect(screen.getByTestId("collab-team-panel")).toBeTruthy();
  });
});

describe("top bar B: the last known switch (S1)", () => {
  function Probe() {
    return <span data-testid="switch">{useCollabEnabled() ? "on" : "off"}</span>;
  }

  it("a failed GET /workspaces keeps the switch it last read, instead of reading off", async () => {
    collabSwitch(true);
    render(<Probe />);
    expect(screen.getByTestId("switch").textContent).toBe("on");
    // The next read fails before any list is on screen (a reload, say): still on.
    act(() => useCommandsStore.setState({ workspaces: [], workspacesStatus: "error" }));
    expect(screen.getByTestId("switch").textContent).toBe("on");
    act(() => useCommandsStore.setState({ workspaces: [], workspacesStatus: "loading" }));
    expect(screen.getByTestId("switch").textContent).toBe("on");
  });

  it("before the first read starts it reads off (the server's HTML has nothing either)", () => {
    collabSwitch(true);
    const first = render(<Probe />);
    first.unmount();
    act(() => useCommandsStore.setState({ workspaces: [], workspacesStatus: "idle" }));
    render(<Probe />);
    expect(screen.getByTestId("switch").textContent).toBe("off");
  });

  it("a list that answers wins: the switch turned off reads off", () => {
    collabSwitch(true);
    render(<Probe />);
    act(() => collabSwitch(false));
    expect(screen.getByTestId("switch").textContent).toBe("off");
    act(() => useCommandsStore.setState({ workspaces: [], workspacesStatus: "error" }));
    expect(screen.getByTestId("switch").textContent).toBe("off");
  });
});

describe("design coherence", () => {
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  const WEB = path.resolve(HERE, "../../..");
  const read = (dir: string): { file: string; text: string }[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? e.name === "__tests__"
          ? []
          : read(path.join(dir, e.name))
        : /\.tsx?$/.test(e.name)
          ? [
              {
                file: path.join(dir, e.name),
                text: fs.readFileSync(path.join(dir, e.name), "utf8"),
              },
            ]
          : []
    );
  const sources = [
    ...read(path.join(WEB, "components/collab")),
    ...read(path.join(WEB, "lib/collab")),
  ];

  it("anti-drift: every line the web asks for exists in copy:collab.LINES", () => {
    const used = new Set<string>();
    for (const { text } of sources) {
      for (const m of text.matchAll(/\bt\(\s*"([a-z_]+)"/g)) used.add(m[1]!);
      for (const m of text.matchAll(/\bline:\s*"([a-z_]+)"/g)) used.add(m[1]!);
      // A line picked by a condition inside t(…): t(x ? "a" : "b").
      for (const lineText of text.split("\n").filter((l) => /\bt\(/.test(l)))
        for (const m of lineText.matchAll(/\? "([a-z_]+)" : "([a-z_]+)"/g)) {
          used.add(m[1]!);
          used.add(m[2]!);
        }
    }
    expect(used.size).toBeGreaterThan(60);
    const missing = [...used].filter((id) => !(id in COLLAB_LINES_DEFAULT));
    expect(missing).toEqual([]);
  });

  it("the words we never use appear in no collaboration line", () => {
    const banned =
      /\b(credits?|reports?|reviewers?|verified|hallucinat\w*|defensible|ai-powered|drafts?)\b/i;
    for (const [id, text] of Object.entries(COLLAB_LINES_DEFAULT))
      expect(banned.test(text), `${id}: ${text}`).toBe(false);
  });

  it("tokens only: no raw colours in the collaboration components", () => {
    for (const { file, text } of sources)
      expect(/#[0-9a-f]{3,8}\b|rgba?\(/i.test(text), path.basename(file)).toBe(false);
  });

  it("each person keeps one accent, and these four differ", () => {
    const ids = ["sample-priya", "sample-rahul-2", "sample-arjun", "sample-meera-1"];
    const names = ids.map((id) => accentFor(id).name);
    expect(new Set(names).size).toBe(4);
    expect(accentFor("sample-priya").name).toBe("cobalt");
    expect(accentFor("sample-priya")).toBe(accentFor("sample-priya"));
  });
});
