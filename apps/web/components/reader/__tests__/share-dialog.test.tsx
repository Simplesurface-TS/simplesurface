// @vitest-environment jsdom

/**
 * Sprinter brief follow-up (SPRINTER-BRIEF-DOC-SHARING-READER-FIX.md §1)
 * — the regression this pins down: opening the dialog must never mint a
 * share link as a side effect of rendering. `POST /documents/:id/share`
 * is a publishing action and may only fire from an explicit "Create
 * link" click. See `../share-dialog.tsx`'s module doc.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";

const { apiCreateShareMock, apiListSharesMock, apiRevokeShareMock, apiReactivateShareMock } =
  vi.hoisted(() => ({
    apiCreateShareMock: vi.fn(),
    apiListSharesMock: vi.fn(),
    apiRevokeShareMock: vi.fn(),
    apiReactivateShareMock: vi.fn(),
  }));

vi.mock("@/lib/api", () => ({
  apiCreateShare: apiCreateShareMock,
  apiListShares: apiListSharesMock,
  apiRevokeShare: apiRevokeShareMock,
  apiReactivateShare: apiReactivateShareMock,
}));

import { ShareDialog } from "../share-dialog";

function share(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "share-1",
    documentId: "doc-1",
    publishedVersion: 1,
    renditionAvailable: true,
    renditionBytes: 100,
    allowOriginalDownload: true,
    revoked: false,
    expired: false,
    viewCount: 3,
    downloadCount: 0,
    onwardShareCount: 0,
    copyClickCount: 0,
    createdAt: new Date("2026-07-01").toISOString(),
    updatedAt: new Date("2026-07-01").toISOString(),
    ...overrides,
  };
}

beforeEach(() => {
  apiCreateShareMock.mockReset();
  apiListSharesMock.mockReset();
  apiRevokeShareMock.mockReset();
  apiReactivateShareMock.mockReset();
  apiListSharesMock.mockResolvedValue({ shares: [] });
  apiCreateShareMock.mockResolvedValue({ ...share(), token: "plaintext-token-abc" });
  apiRevokeShareMock.mockResolvedValue(undefined);
  apiReactivateShareMock.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
});

describe("ShareDialog — list/create/revoke, never create-on-open", () => {
  it("opening the dialog issues no POST — only lists", async () => {
    render(<ShareDialog documentId="doc-1" onClose={vi.fn()} />);
    await waitFor(() => expect(apiListSharesMock).toHaveBeenCalledWith("doc-1"));
    expect(apiCreateShareMock).not.toHaveBeenCalled();
  });

  it('shows an empty state with a "Create link" button when there are no links yet', async () => {
    render(<ShareDialog documentId="doc-1" onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByText("No links yet.")).toBeTruthy());
    expect(screen.getByTestId("share-dialog-create")).toBeTruthy();
  });

  it('clicking "Create link" issues exactly one POST and reveals the URL once', async () => {
    render(<ShareDialog documentId="doc-1" onClose={vi.fn()} />);
    await waitFor(() => expect(apiListSharesMock).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId("share-dialog-create"));

    await waitFor(() => expect(apiCreateShareMock).toHaveBeenCalledTimes(1));
    expect(apiCreateShareMock).toHaveBeenCalledWith("doc-1");
    await waitFor(() =>
      expect(screen.getByTestId("share-dialog-url").textContent).toContain("plaintext-token-abc")
    );
    // Refreshes the list after creating.
    await waitFor(() => expect(apiListSharesMock).toHaveBeenCalledTimes(2));
  });

  it("a link just made is listed at once, even when the list read comes back empty", async () => {
    render(<ShareDialog documentId="doc-1" onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByText("No links yet.")).toBeTruthy());

    fireEvent.click(screen.getByTestId("share-dialog-create"));

    await waitFor(() => expect(screen.getByTestId("share-dialog-url")).toBeTruthy());
    // The re-read after the create returns nothing: the link on screen is still listed.
    await waitFor(() => expect(apiListSharesMock).toHaveBeenCalledTimes(2));
    expect(screen.getAllByTestId("share-dialog-row")).toHaveLength(1);
    expect(screen.queryByText("No links yet.")).toBeNull();
  });

  // S4 UI hygiene — the revoke guard is our own nested Dialog, not
  // window.confirm. These tests drive the real confirm UI; nothing here
  // stubs a browser dialog any more.
  it("confirming the in-app revoke dialog calls DELETE and refreshes the list", async () => {
    apiListSharesMock.mockResolvedValueOnce({ shares: [share()] });
    apiListSharesMock.mockResolvedValueOnce({ shares: [] });

    render(<ShareDialog documentId="doc-1" onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("share-dialog-row")).toBeTruthy());

    fireEvent.click(screen.getByTestId("share-dialog-revoke"));

    // The row button only opens the guard — it must not write.
    const confirmDialog = await waitFor(() => screen.getByTestId("share-dialog-revoke-confirm"));
    expect(confirmDialog.textContent).toContain("Revoke this link?");
    expect(apiRevokeShareMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("share-dialog-revoke-confirm-button"));

    await waitFor(() => expect(apiRevokeShareMock).toHaveBeenCalledWith("doc-1", "share-1"));
    await waitFor(() => expect(apiListSharesMock).toHaveBeenCalledTimes(2));
  });

  it("cancelling the in-app revoke dialog does not revoke", async () => {
    apiListSharesMock.mockResolvedValueOnce({ shares: [share()] });

    render(<ShareDialog documentId="doc-1" onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("share-dialog-row")).toBeTruthy());

    fireEvent.click(screen.getByTestId("share-dialog-revoke"));
    await waitFor(() => expect(screen.getByTestId("share-dialog-revoke-confirm")).toBeTruthy());

    fireEvent.click(screen.getByTestId("share-dialog-revoke-cancel"));

    await waitFor(() => expect(screen.queryByTestId("share-dialog-revoke-confirm")).toBeNull());
    expect(apiRevokeShareMock).not.toHaveBeenCalled();
    // The share survives, and so does the share dialog itself.
    expect(screen.getByTestId("share-dialog-row")).toBeTruthy();
  });

  it("revoking the just-created link tears down the one-time copy box", async () => {
    apiListSharesMock.mockResolvedValueOnce({ shares: [] }); // mount
    apiListSharesMock.mockResolvedValueOnce({ shares: [share()] }); // after create
    apiListSharesMock.mockResolvedValueOnce({ shares: [] }); // after revoke

    render(<ShareDialog documentId="doc-1" onClose={vi.fn()} />);
    await waitFor(() => expect(apiListSharesMock).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId("share-dialog-create"));
    await waitFor(() =>
      expect(screen.getByTestId("share-dialog-url").textContent).toContain("plaintext-token-abc")
    );
    await waitFor(() => expect(screen.getByTestId("share-dialog-row")).toBeTruthy());

    fireEvent.click(screen.getByTestId("share-dialog-revoke"));
    await waitFor(() => expect(screen.getByTestId("share-dialog-revoke-confirm")).toBeTruthy());
    fireEvent.click(screen.getByTestId("share-dialog-revoke-confirm-button"));

    await waitFor(() => expect(apiRevokeShareMock).toHaveBeenCalledWith("doc-1", "share-1"));
    // The bug: the dead url used to linger above "No links yet."
    await waitFor(() => expect(screen.queryByTestId("share-dialog-url")).toBeNull());
    expect(screen.queryByTestId("share-dialog-copy")).toBeNull();
    expect(screen.getByText("No links yet.")).toBeTruthy();
  });

  it("a list reload that no longer contains the just-created share clears the copy box", async () => {
    apiListSharesMock.mockResolvedValueOnce({ shares: [] }); // mount
    apiListSharesMock.mockResolvedValueOnce({ shares: [share({ expired: true })] }); // after create
    apiListSharesMock.mockResolvedValueOnce({ shares: [] }); // revoked elsewhere

    render(<ShareDialog documentId="doc-1" onClose={vi.fn()} />);
    await waitFor(() => expect(apiListSharesMock).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId("share-dialog-create"));
    await waitFor(() => expect(screen.getByTestId("share-dialog-url")).toBeTruthy());

    // Reactivate is a cheap way to trigger a plain reload without touching
    // the revoke path — the third list response drops the share.
    await waitFor(() => expect(screen.getByTestId("share-dialog-row")).toBeTruthy());
    fireEvent.click(screen.getByTestId("share-dialog-reactivate"));

    await waitFor(() => expect(screen.queryByTestId("share-dialog-url")).toBeNull());
  });

  it("closing the dialog without acting issues no writes", async () => {
    const onClose = vi.fn();
    render(<ShareDialog documentId="doc-1" onClose={onClose} />);
    await waitFor(() => expect(apiListSharesMock).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByLabelText("Close"));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(apiCreateShareMock).not.toHaveBeenCalled();
    expect(apiRevokeShareMock).not.toHaveBeenCalled();
  });

  it("Escape closes the dialog (shared Radix Dialog, not the old hand-rolled backdrop)", async () => {
    const onClose = vi.fn();
    render(<ShareDialog documentId="doc-1" onClose={onClose} />);
    await waitFor(() => expect(screen.getByTestId("share-dialog")).toBeTruthy());

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
      code: "Escape",
    });

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(apiCreateShareMock).not.toHaveBeenCalled();
    expect(apiRevokeShareMock).not.toHaveBeenCalled();
  });

  it('after creating a link the copy control is a labelled "Copy link" button', async () => {
    render(<ShareDialog documentId="doc-1" onClose={vi.fn()} />);
    await waitFor(() => expect(apiListSharesMock).toHaveBeenCalledTimes(1));

    expect(screen.queryByTestId("share-dialog-copy")).toBeNull();

    fireEvent.click(screen.getByTestId("share-dialog-create"));

    const copy = await waitFor(() => screen.getByTestId("share-dialog-copy"));
    expect(copy.tagName).toBe("BUTTON");
    expect(copy.textContent).toContain("Copy link");
  });

  it('a 409 "document has no content yet" renders the human message, not the raw error key (reader-polish §1.4)', async () => {
    apiCreateShareMock.mockRejectedValue(new Error("document_has_no_content_yet"));
    render(<ShareDialog documentId="doc-1" onClose={vi.fn()} />);
    await waitFor(() => expect(apiListSharesMock).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId("share-dialog-create"));

    await waitFor(() =>
      expect(screen.getByText("Save this document before sharing it.")).toBeTruthy()
    );
    expect(screen.queryByText("document_has_no_content_yet")).toBeNull();
  });

  it("an unrelated create error still surfaces its own message unchanged", async () => {
    apiCreateShareMock.mockRejectedValue(new Error("network_error"));
    render(<ShareDialog documentId="doc-1" onClose={vi.fn()} />);
    await waitFor(() => expect(apiListSharesMock).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId("share-dialog-create"));

    await waitFor(() => expect(screen.getByText("network_error")).toBeTruthy());
  });
});

describe("ShareDialog — expired links (reader-polish §2.6)", () => {
  it("marks an expired share and offers Reactivate", async () => {
    apiListSharesMock.mockResolvedValueOnce({ shares: [share({ expired: true })] });
    render(<ShareDialog documentId="doc-1" onClose={vi.fn()} />);

    await waitFor(() => expect(screen.getByTestId("share-dialog-expired-badge")).toBeTruthy());
    expect(screen.getByTestId("share-dialog-reactivate")).toBeTruthy();
  });

  it("does not offer Reactivate on a non-expired share", async () => {
    apiListSharesMock.mockResolvedValueOnce({ shares: [share({ expired: false })] });
    render(<ShareDialog documentId="doc-1" onClose={vi.fn()} />);

    await waitFor(() => expect(screen.getByTestId("share-dialog-row")).toBeTruthy());
    expect(screen.queryByTestId("share-dialog-reactivate")).toBeNull();
    expect(screen.queryByTestId("share-dialog-expired-badge")).toBeNull();
  });

  it("clicking Reactivate calls the reactivate route and refreshes the list", async () => {
    apiListSharesMock.mockResolvedValueOnce({ shares: [share({ expired: true })] });
    apiListSharesMock.mockResolvedValueOnce({ shares: [share({ expired: false })] });

    render(<ShareDialog documentId="doc-1" onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("share-dialog-reactivate")).toBeTruthy());

    fireEvent.click(screen.getByTestId("share-dialog-reactivate"));

    await waitFor(() => expect(apiReactivateShareMock).toHaveBeenCalledWith("doc-1", "share-1"));
    await waitFor(() => expect(apiListSharesMock).toHaveBeenCalledTimes(2));
  });

  it("reactivate never calls the revoke route — they are separate actions", async () => {
    apiListSharesMock.mockResolvedValueOnce({ shares: [share({ expired: true })] });
    render(<ShareDialog documentId="doc-1" onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("share-dialog-reactivate")).toBeTruthy());

    fireEvent.click(screen.getByTestId("share-dialog-reactivate"));

    await waitFor(() => expect(apiReactivateShareMock).toHaveBeenCalled());
    expect(apiRevokeShareMock).not.toHaveBeenCalled();
  });
});

describe("ShareDialog — a late, older list reply is ignored", () => {
  it("keeps the new link and its url when the slow mount read answers after the newer read", async () => {
    // The mount read hangs; the read after "Create link" answers first, with the new share in it.
    let answerMountRead: (v: { shares: unknown[] }) => void = () => {};
    apiListSharesMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerMountRead = resolve;
          })
      )
      .mockResolvedValueOnce({ shares: [share()] });

    render(<ShareDialog documentId="doc-1" onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId("share-dialog-create"));
    await waitFor(() => expect(apiListSharesMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getAllByTestId("share-dialog-row")).toHaveLength(1));

    // Now the older read answers, from before the link existed.
    answerMountRead({ shares: [] });
    await new Promise((r) => setTimeout(r, 0));

    expect(screen.queryByText("No links yet.")).toBeNull();
    expect(screen.getAllByTestId("share-dialog-row")).toHaveLength(1);
    expect(screen.getByTestId("share-dialog-url").textContent).toContain("/r/plaintext-token-abc");
  });
});
