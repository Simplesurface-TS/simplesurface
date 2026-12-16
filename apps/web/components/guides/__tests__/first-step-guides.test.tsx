// @vitest-environment jsdom

/**
 * First-step guides (Comms): each shows only where it applies, only once the server has answered and not hidden it,
 * never when the load fails; "Got it" hides it at once and saves it; doing the thing hides it; the example fills the
 * box and never sends; the invite guide is for an owner alone in a workspace, while working with colleagues is on.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CollabPerson } from "@simplesurface/shared";

const apiFetch = vi.fn();
vi.mock("@/lib/api", () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));

const state = {
  viewOnly: false,
  collabOn: true,
  role: "owner" as "owner" | "edit" | "view" | null,
  people: null as CollabPerson[] | null,
};
vi.mock("@/components/collab/team", () => ({ useCollabViewOnly: () => state.viewOnly }));
vi.mock("@/lib/collab/use-collab", () => ({
  useCollab: () => (state.collabOn ? { t: (id: string) => id } : null),
}));
vi.mock("@/lib/collab/people", () => ({
  useMyCollab: () => ({
    workspaceId: "ws-1",
    team: false,
    role: state.role,
    wsPays: true,
    ownerName: "",
  }),
  useWorkspacePeople: () =>
    state.people ? { status: "ok", data: { people: state.people } } : null,
}));

import { useCollabStore } from "@/lib/collab/store";
import { __resetGuidesForTests, markGuideDone } from "@/lib/guides";
import { FirstQuestionGuide, GUIDE_COPY, InviteGuide, SimpledocGuide } from "../first-step-guides";

const person = (id: string, kind: "member" | "invite" = "member"): CollabPerson => ({
  kind,
  id,
  name: id,
  email: `${id}@x.test`,
  role: id === "me" ? "owner" : "edit",
  pays: true,
});

/** GET /user/guides answers `hidden`; the dismiss POST answers nothing. */
function server(hidden: string[] = []) {
  apiFetch.mockImplementation(async (path: string) =>
    path === "/user/guides" ? { hidden } : undefined
  );
}

beforeEach(() => {
  __resetGuidesForTests();
  apiFetch.mockReset();
  Object.assign(state, { viewOnly: false, collabOn: true, role: "owner", people: null });
  useCollabStore.getState().reset();
});
afterEach(cleanup);

describe("first-question guide (an empty Moe chat)", () => {
  it("shows once the server answers, and the example fills the box without sending", async () => {
    server();
    const onTry = vi.fn();
    render(<FirstQuestionGuide onTry={onTry} />);
    fireEvent.click(await screen.findByTestId("guide-first-question-example"));
    expect(onTry).toHaveBeenCalledWith(GUIDE_COPY.firstQuestion.example);
    expect(apiFetch).toHaveBeenCalledTimes(1); // the load only: nothing is sent
    expect(screen.getByRole("link", { name: GUIDE_COPY.more }).getAttribute("href")).toBe(
      "/help/asking-moe"
    );
  });

  it("shows nothing before the server answers, or if it fails", async () => {
    let answer: (v: unknown) => void = () => {};
    apiFetch.mockReturnValueOnce(new Promise((r) => (answer = r)));
    render(<FirstQuestionGuide onTry={() => {}} />);
    expect(screen.queryByTestId("guide-first-question")).toBeNull();
    cleanup();
    __resetGuidesForTests();
    apiFetch.mockRejectedValueOnce(new Error("offline"));
    render(<FirstQuestionGuide onTry={() => {}} />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("guide-first-question")).toBeNull();
    answer({ hidden: [] });
  });

  it("stays hidden when the server says it was dismissed or done", async () => {
    server(["first-question"]);
    render(<FirstQuestionGuide onTry={() => {}} />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/user/guides"));
    expect(screen.queryByTestId("guide-first-question")).toBeNull();
  });

  it("is not shown to Can view, who has no composer", async () => {
    server();
    state.viewOnly = true;
    render(<FirstQuestionGuide onTry={() => {}} />);
    expect(screen.queryByTestId("guide-first-question")).toBeNull();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("Got it hides it at once and saves it on the server", async () => {
    server();
    render(<FirstQuestionGuide onTry={() => {}} />);
    fireEvent.click(await screen.findByTestId("guide-first-question-got-it"));
    expect(screen.queryByTestId("guide-first-question")).toBeNull();
    expect(apiFetch).toHaveBeenCalledWith("/user/guides/first-question/dismiss", {
      method: "POST",
    });
  });

  it("goes as soon as the person asks (markGuideDone)", async () => {
    server();
    render(<FirstQuestionGuide onTry={() => {}} />);
    await screen.findByTestId("guide-first-question");
    act(() => markGuideDone("first-question"));
    expect(screen.queryByTestId("guide-first-question")).toBeNull();
  });
});

describe("simpledoc guide (an answer that could go into a simpledoc)", () => {
  it("shows its words and links How Moe adds to the simpledoc", async () => {
    server();
    render(<SimpledocGuide />);
    expect((await screen.findByTestId("guide-simpledoc")).textContent).toContain(
      "Add to simpledoc"
    );
    expect(screen.getByRole("link", { name: GUIDE_COPY.more }).getAttribute("href")).toBe(
      "/help/how-moe-adds-to-the-simpledoc"
    );
  });

  it("stays hidden once the person has added an answer, here or before", async () => {
    server(["simpledoc"]);
    render(<SimpledocGuide />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(screen.queryByTestId("guide-simpledoc")).toBeNull();
    cleanup();
    __resetGuidesForTests();
    server();
    render(<SimpledocGuide />);
    await screen.findByTestId("guide-simpledoc");
    act(() => markGuideDone("simpledoc"));
    expect(screen.queryByTestId("guide-simpledoc")).toBeNull();
  });

  it("is not shown to Can view", () => {
    server();
    state.viewOnly = true;
    render(<SimpledocGuide />);
    expect(screen.queryByTestId("guide-simpledoc")).toBeNull();
  });
});

describe("invite guide (a workspace with one member)", () => {
  it("shows to the owner alone in the workspace; Add someone opens People", async () => {
    server();
    state.people = [person("me")];
    render(<InviteGuide />);
    fireEvent.click(await screen.findByTestId("guide-invite-add"));
    expect(useCollabStore.getState().peopleOpen).toBe(true);
    expect(screen.getByRole("link", { name: GUIDE_COPY.more }).getAttribute("href")).toBe(
      "/help/people-and-roles"
    );
  });

  it("never shows while working with colleagues is off", () => {
    server();
    state.collabOn = false;
    state.people = [person("me")];
    render(<InviteGuide />);
    expect(screen.queryByTestId("guide-invite")).toBeNull();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("never shows to someone who isn't the owner, or before People has loaded", () => {
    server();
    state.role = "edit";
    state.people = [person("me")];
    render(<InviteGuide />);
    expect(screen.queryByTestId("guide-invite")).toBeNull();
    cleanup();
    state.role = "owner";
    state.people = null;
    render(<InviteGuide />);
    expect(screen.queryByTestId("guide-invite")).toBeNull();
  });

  it("an open invite or a second member means the owner has invited: gone, here and in every workspace", async () => {
    server();
    state.people = [person("me"), person("pat@x.test", "invite")];
    render(<InviteGuide />);
    await waitFor(() => expect(screen.queryByTestId("guide-invite")).toBeNull());
    cleanup();
    // Another workspace where the owner is alone: the guide stays gone for this visit.
    state.people = [person("me")];
    render(<InviteGuide />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/user/guides"));
    expect(screen.queryByTestId("guide-invite")).toBeNull();
  });
});
