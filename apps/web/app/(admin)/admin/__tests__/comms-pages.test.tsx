// @vitest-environment jsdom

/**
 * The admin's Comms pages. Feedback: newest first with who, the workspace, the attached answer's text and the picture;
 * Reply says whether the email went. Notices: post, edit, end; a serious notice asks "Also email everyone?" in our own
 * dialog, and only a yes there emails.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { apiFetchImpl, fetchImageImpl } = vi.hoisted(() => ({
  apiFetchImpl: vi.fn(),
  fetchImageImpl: vi.fn(async (_url: string) => "blob:picture"),
}));
vi.mock("@/lib/api", () => ({
  API_URL: "https://api.test",
  apiFetch: (path: string, init?: RequestInit) => apiFetchImpl(path, init),
}));
vi.mock("@/lib/use-authed-image-url", () => ({
  fetchAuthedImageUrl: (url: string) => fetchImageImpl(url),
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));

import AdminFeedbackPage from "../feedback/page";
import AdminNoticesPage from "../notices/page";

// jsdom has no blob URLs; the picture's is revoked when the card goes.
URL.revokeObjectURL = vi.fn();

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
  fetchImageImpl.mockClear();
});

const ITEM = {
  id: "f1",
  createdAt: "2026-11-12T10:00:00.000Z",
  status: "new",
  text: "The total is wrong",
  pagePath: "/workspace/w1",
  user: { id: "u1", email: "ana@x.test", name: "Ana" },
  workspace: { id: "w1", name: "Client A" },
  threadId: "r1",
  messageId: "m1",
  answerText: "The market is $4bn.",
  hasPicture: true,
  replyText: null,
  repliedAt: null,
};

describe("/admin/feedback", () => {
  it("lists new feedback with the answer's text and the picture, and replies", async () => {
    apiFetchImpl.mockImplementation(async (path: string) => {
      if (path.startsWith("/admin/feedback?")) return { items: [ITEM], hasMore: false };
      if (path === "/admin/feedback/f1/reply") return { mailed: false, reason: "no_key" };
      throw new Error(path);
    });
    const user = userEvent.setup();
    render(<AdminFeedbackPage />);
    const card = await screen.findByTestId("feedback-item");
    expect(apiFetchImpl).toHaveBeenCalledWith("/admin/feedback?status=new", undefined);
    expect(card.textContent).toContain("Ana · ana@x.test");
    expect(within(card).getByTestId("feedback-origin").textContent).toBe(
      "About one answer in Client A, on /workspace/w1."
    );
    expect(within(card).getByText("The answer it is about")).toBeDefined();
    expect(within(card).getByText("The market is $4bn.")).toBeDefined();
    expect((await within(card).findByRole("img")).getAttribute("src")).toBe("blob:picture");
    expect(fetchImageImpl).toHaveBeenCalledWith("https://api.test/admin/feedback/f1/picture");
    expect(within(card).queryByRole("link", { name: /chat/i })).toBeNull();

    await user.type(within(card).getByLabelText("Reply"), "Fixed, thanks");
    await user.click(within(card).getByRole("button", { name: "Send reply" }));
    expect(apiFetchImpl).toHaveBeenCalledWith("/admin/feedback/f1/reply", {
      method: "POST",
      body: JSON.stringify({ text: "Fixed, thanks" }),
    });
    expect(
      await screen.findByText(
        "Saved and shown in the app. Email is not set up here, so no email went."
      )
    ).toBeDefined();
  });

  // Staging walk 12 Nov (rewritten on purpose): "Send feedback" with nothing attached read "Sent from a chat".
  it("says where feedback came from by what was attached: a chat, or nothing", async () => {
    apiFetchImpl.mockResolvedValue({
      items: [
        { ...ITEM, id: "f2", messageId: null, answerText: null, hasPicture: false },
        {
          ...ITEM,
          id: "f3",
          threadId: null,
          messageId: null,
          answerText: null,
          hasPicture: false,
          workspace: null,
          pagePath: "/dashboard",
        },
      ],
      hasMore: false,
    });
    render(<AdminFeedbackPage />);
    const [chat, none] = await screen.findAllByTestId("feedback-origin");
    expect(chat!.textContent).toBe(
      "Sent with “Send feedback” in Client A, on /workspace/w1, with the chat that was open."
    );
    expect(none!.textContent).toBe(
      "Sent with “Send feedback” on /dashboard. No chat or answer went with it."
    );
    expect(screen.queryByText(/Sent from a chat/)).toBeNull();
    expect(screen.queryByText("The answer it is about")).toBeNull();
  });

  it.each([
    [{ mailed: true }, "Sent. They will see it in the app and by email."],
    [
      { mailed: false, reason: "refused" },
      "Saved and shown in the app, but the email could not be sent.",
    ],
    [
      { mailed: false, reason: "failed" },
      "Saved and shown in the app, but the email could not be sent.",
    ],
    [{ mailed: false, reason: "no_account" }, "Saved. Their account is gone, so no email went."],
  ])("after Reply, says 'by email' only when the email went (%o)", async (answer, said) => {
    apiFetchImpl.mockImplementation(async (path: string) => {
      if (path.startsWith("/admin/feedback?")) return { items: [ITEM], hasMore: false };
      if (path === "/admin/feedback/f1/reply") return answer;
      throw new Error(path);
    });
    const user = userEvent.setup();
    render(<AdminFeedbackPage />);
    const card = await screen.findByTestId("feedback-item");
    await user.type(within(card).getByLabelText("Reply"), "Fixed");
    await user.click(within(card).getByRole("button", { name: "Send reply" }));
    expect(await screen.findByText(said)).toBeDefined();
    if (!answer.mailed) expect(screen.queryByText(/and by email/)).toBeNull();
  });

  it("switches to all, and says when there is nothing", async () => {
    apiFetchImpl.mockResolvedValue({ items: [], hasMore: false });
    const user = userEvent.setup();
    render(<AdminFeedbackPage />);
    expect(await screen.findByText("Nothing here.")).toBeDefined();
    await user.click(screen.getByRole("tab", { name: "All" }));
    await waitFor(() =>
      expect(apiFetchImpl).toHaveBeenCalledWith("/admin/feedback?status=all", undefined)
    );
  });
});

const NOTICE = {
  id: "n1",
  kind: "problem",
  title: "Moe is down",
  body: "A provider is out.",
  audience: "everyone",
  severity: "serious",
  startsAt: "2026-11-12T00:00:00.000Z",
  endsAt: null,
  emailedAt: null,
  createdAt: "2026-11-12T00:00:00.000Z",
  updatedAt: "2026-11-12T00:00:00.000Z",
  state: "showing",
  recipients: 42,
};

describe("/admin/notices", () => {
  it("a serious notice asks before emailing, and emails only on yes", async () => {
    let list: unknown[] = [];
    apiFetchImpl.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/admin/notices" && !init) return { notices: list };
      if (path === "/admin/notices" && init?.method === "POST") {
        list = [NOTICE];
        return { notice: NOTICE };
      }
      if (path === "/admin/notices/n1/email")
        return { recipients: 42, sent: 42, failed: 0, noKey: false };
      throw new Error(path);
    });
    const user = userEvent.setup();
    render(<AdminNoticesPage />);
    expect(await screen.findByText("No notices yet.")).toBeDefined();

    await user.click(screen.getByLabelText("Problem (the line under the top bar)"));
    await user.type(screen.getByLabelText("Title"), "Moe is down");
    await user.type(screen.getByLabelText("Text (short)"), "A provider is out.");
    await user.click(screen.getByLabelText(/^Serious/));
    await user.click(screen.getByRole("button", { name: "Post" }));

    const posted = apiFetchImpl.mock.calls.find((c) => c[1]?.method === "POST")!;
    expect(JSON.parse(posted[1].body)).toEqual({
      kind: "problem",
      title: "Moe is down",
      body: "A provider is out.",
      audience: "everyone",
      severity: "serious",
      endsAt: null,
    });
    const dialog = await screen.findByTestId("notice-email-dialog");
    expect(within(dialog).getByText("Also email everyone?")).toBeDefined();
    expect(dialog.textContent).toContain("to 42 people");
    expect(apiFetchImpl).not.toHaveBeenCalledWith("/admin/notices/n1/email", expect.anything());

    await user.click(within(dialog).getByRole("button", { name: "Send email" }));
    expect(apiFetchImpl).toHaveBeenCalledWith("/admin/notices/n1/email", { method: "POST" });
    expect(await screen.findByText("Emailed 42 people.")).toBeDefined();
  });

  it("Not now sends nothing; edit fills the form; End now asks first", async () => {
    apiFetchImpl.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/admin/notices" && !init) return { notices: [NOTICE] };
      if (path === "/admin/notices/n1/end")
        return { notice: { ...NOTICE, endsAt: NOTICE.startsAt, state: "ended" } };
      throw new Error(path);
    });
    const user = userEvent.setup();
    render(<AdminNoticesPage />);
    const row = await screen.findByTestId("admin-notice");
    expect(row.textContent).toContain("Problem · Serious · Showing · for everyone");

    await user.click(within(row).getByRole("button", { name: "Email it" }));
    await user.click(
      within(await screen.findByTestId("notice-email-dialog")).getByRole("button", {
        name: "Not now",
      })
    );
    expect(apiFetchImpl).not.toHaveBeenCalledWith("/admin/notices/n1/email", expect.anything());

    await user.click(within(row).getByRole("button", { name: "Edit" }));
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Moe is down");
    expect(screen.getByRole("button", { name: "Save" })).toBeDefined();

    await user.click(within(row).getByRole("button", { name: "End now" }));
    const end = await screen.findByTestId("notice-end-dialog");
    await user.click(within(end).getByRole("button", { name: "End now" }));
    expect(apiFetchImpl).toHaveBeenCalledWith("/admin/notices/n1/end", { method: "POST" });
    // Staging walk 12 Nov: the row takes the server's answer at once (no reload): Ended, and no End now.
    await waitFor(() =>
      expect(row.textContent).toContain("Problem · Serious · Ended · for everyone")
    );
    expect(within(row).queryByRole("button", { name: "End now" })).toBeNull();
    expect(apiFetchImpl.mock.calls.filter((c) => c[0] === "/admin/notices" && !c[1])).toHaveLength(
      1
    );
  });

  // Staging walk 12 Nov: a just-posted notice read "Scheduled" when the browser's clock was behind the server's.
  it("a posted notice shows the server's state in its row at once, whatever the browser's clock says", async () => {
    const ahead = new Date(Date.now() + 60_000).toISOString();
    const posted = { ...NOTICE, id: "n2", severity: "normal", startsAt: ahead, state: "showing" };
    apiFetchImpl.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/admin/notices" && !init) return { notices: [] };
      if (path === "/admin/notices" && init?.method === "POST") return { notice: posted };
      throw new Error(path);
    });
    const user = userEvent.setup();
    render(<AdminNoticesPage />);
    expect(await screen.findByText("No notices yet.")).toBeDefined();
    await user.type(screen.getByLabelText("Title"), "Moe is down");
    await user.click(screen.getByRole("button", { name: "Post" }));
    const row = await screen.findByTestId("admin-notice");
    expect(row.textContent).toContain("Showing");
    expect(row.textContent).not.toContain("Scheduled");
    expect(within(row).getByRole("button", { name: "End now" })).toBeDefined();
  });
});
