// @vitest-environment jsdom

/**
 * Reader-polish brief §1.1/§2.5/§2.6 — this file's own tests:
 *   - `download` is passed to DocumentReader only when
 *     `allowOriginalDownload` is true (the flag governs the ORIGINAL
 *     file only; the PDF rendition itself is unaffected either way —
 *     see routes/public/shares.ts's rendition route).
 *   - a 410 (expired) renders a state distinct from a 404 (not found /
 *     revoked) — different copy, different meaning to the recipient.
 *
 * DocumentReader itself is shallow-mocked here — its own rendering
 * (react-pdf, the header layout) is covered by
 * components/reader/__tests__/document-reader.test.tsx. This file's
 * job is only to prove SharedDocumentClient passes the right props /
 * picks the right render branch.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const {
  apiGetPublicShareMock,
  apiGetPublicSimpleDocMock,
  apiGetPublicDeckMock,
  apiGetPublicDeckFiguresMock,
  apiGetPublicSlideBoxesMock,
  documentReaderMock,
  sharedSimpleDocMock,
  authState,
  clerkUser,
  pushMock,
  setActiveMock,
  setUpWorkspaceOrgMock,
  apiCopyShareMock,
  apiGetViewerContextMock,
  getActiveClerkTokenMock,
  FakeUnreachable,
} = vi.hoisted(() => {
  class FakeUnreachable extends Error {}
  return {
    apiGetPublicShareMock: vi.fn(),
    apiGetPublicSimpleDocMock: vi.fn(),
    apiGetPublicDeckMock: vi.fn(),
    // A deck's figures and a page's boxes (3.5.14): none unless a test gives them.
    apiGetPublicDeckFiguresMock: vi.fn(async (_token: string): Promise<unknown> => null),
    apiGetPublicSlideBoxesMock: vi.fn(
      async (_token: string, _slide: string): Promise<unknown> => null
    ),
    documentReaderMock: vi.fn(),
    sharedSimpleDocMock: vi.fn(),
    authState: { isSignedIn: false, orgId: null as string | null },
    clerkUser: {
      firstName: "Ana",
      reload: async () => undefined,
      organizationMemberships: [] as Array<{
        role: string;
        organization: { id: string; publicMetadata: Record<string, unknown> };
      }>,
    },
    pushMock: vi.fn(),
    setActiveMock: vi.fn(async () => undefined),
    setUpWorkspaceOrgMock: vi.fn(async (_args: unknown) => undefined),
    apiCopyShareMock: vi.fn(),
    apiGetViewerContextMock: vi.fn(),
    getActiveClerkTokenMock: vi.fn(async (_opts?: { fresh?: boolean }) => null as string | null),
    FakeUnreachable,
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), back: vi.fn() }),
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: authState.isSignedIn, orgId: authState.orgId }),
  useClerk: () => ({
    setActive: setActiveMock,
    user: clerkUser,
  }),
}));

vi.mock("@/lib/open-clerk-auth", () => ({
  openClerkAuth: vi.fn(),
}));

vi.mock("@/lib/personal-org", () => ({
  setUpWorkspaceOrg: setUpWorkspaceOrgMock,
}));

vi.mock("@/lib/api", () => ({
  apiGetPublicShare: apiGetPublicShareMock,
  apiGetPublicSimpleDoc: apiGetPublicSimpleDocMock,
  apiGetPublicDeck: apiGetPublicDeckMock,
  apiGetPublicDeckFigures: apiGetPublicDeckFiguresMock,
  apiGetPublicSlideBoxes: apiGetPublicSlideBoxesMock,
  apiPostShareCounter: vi.fn(async () => undefined),
  apiGetViewerContext: apiGetViewerContextMock,
  apiCopyShare: apiCopyShareMock,
  getActiveClerkToken: getActiveClerkTokenMock,
  ApiUnreachableError: FakeUnreachable,
  API_URL: "https://api.test",
}));

// The simpledoc page (Tiptap) has its own test; here only which branch renders, with what.
vi.mock("@/components/reader/shared-simpledoc-lazy", () => ({
  SharedSimpleDocLazy: (props: { json: unknown; token: string }) => {
    sharedSimpleDocMock(props);
    return <div data-testid="mock-shared-simpledoc" />;
  },
}));

vi.mock("@/components/reader/document-reader", () => ({
  DocumentReader: (props: { title: string; download?: { href: string; label?: string } }) => {
    documentReaderMock(props);
    return (
      <div data-testid="mock-document-reader">
        {props.download && (
          <a data-testid="mock-download-link" href={props.download.href}>
            download
          </a>
        )}
      </div>
    );
  },
}));

import {
  COPY_FAILED_LINE,
  LOAD_FAILED_LINE,
  SharedDocumentClient,
  copyErrorLine,
  ownPersonalOrgId,
} from "../shared-document-client";

function httpError(message: string, status: number) {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
}

function shareMeta(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    title: "Q3 Report.pdf",
    format: "pdf",
    allowOriginalDownload: true,
    renditionAvailable: true,
    revoked: false,
    ...overrides,
  };
}

beforeEach(() => {
  apiGetPublicShareMock.mockReset();
  apiGetPublicSimpleDocMock.mockReset();
  apiGetPublicDeckMock.mockReset();
  documentReaderMock.mockReset();
  sharedSimpleDocMock.mockReset();
  pushMock.mockReset();
  setUpWorkspaceOrgMock.mockReset();
  setUpWorkspaceOrgMock.mockResolvedValue(undefined);
  apiCopyShareMock.mockReset();
  apiGetViewerContextMock.mockReset();
  getActiveClerkTokenMock.mockReset();
  getActiveClerkTokenMock.mockImplementation(async (opts?: { fresh?: boolean }) =>
    opts?.fresh ? "fresh-token" : "cached-token"
  );
  authState.isSignedIn = false;
  authState.orgId = null;
  clerkUser.organizationMemberships = [];
  setActiveMock.mockClear();
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("SharedDocumentClient — download pass-through (reader-polish §1.1)", () => {
  it("passes a download prop to DocumentReader when allowOriginalDownload is true", async () => {
    apiGetPublicShareMock.mockResolvedValue(shareMeta({ allowOriginalDownload: true }));
    render(<SharedDocumentClient token="tok-1" />);
    await waitFor(() => expect(screen.getByTestId("mock-download-link")).toBeTruthy());
    expect(screen.getByTestId("mock-download-link").getAttribute("href")).toBe(
      "https://api.test/public/shares/tok-1/download"
    );
  });

  it("omits the download prop when allowOriginalDownload is false", async () => {
    apiGetPublicShareMock.mockResolvedValue(shareMeta({ allowOriginalDownload: false }));
    render(<SharedDocumentClient token="tok-2" />);
    await waitFor(() => expect(screen.getByTestId("mock-document-reader")).toBeTruthy());
    expect(screen.queryByTestId("mock-download-link")).toBeNull();
    const lastCall = documentReaderMock.mock.calls.at(-1)?.[0];
    expect(lastCall.download).toBeUndefined();
  });
});

describe("SharedDocumentClient — expired vs not-found (reader-polish §2.5/§2.6)", () => {
  it("renders a distinct expired state on a 410, not the not-found state", async () => {
    const err = new Error("share_expired") as Error & { status: number };
    err.status = 410;
    apiGetPublicShareMock.mockRejectedValue(err);
    render(<SharedDocumentClient token="tok-expired" />);
    await waitFor(() => expect(screen.getByTestId("reader-expired-state")).toBeTruthy());
    expect(screen.getByText("This link has expired.")).toBeTruthy();
    expect(screen.getByText("Ask the owner to reactivate it.")).toBeTruthy();
  });

  it("renders the not-found state on a 404 — distinct copy from expired", async () => {
    const err = new Error("share_not_found") as Error & { status: number };
    err.status = 404;
    apiGetPublicShareMock.mockRejectedValue(err);
    render(<SharedDocumentClient token="tok-missing" />);
    await waitFor(() => expect(screen.getByText("This link isn't available.")).toBeTruthy());
    expect(screen.queryByTestId("reader-expired-state")).toBeNull();
  });
});

describe("SharedDocumentClient — load failures that are not 404/410", () => {
  it("a dropped connection shows the connection line with Retry, not 'isn't available'", async () => {
    apiGetPublicShareMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    apiGetPublicShareMock.mockResolvedValueOnce(shareMeta());
    render(<SharedDocumentClient token="tok-net" />);
    await waitFor(() => expect(screen.getByTestId("reader-load-failed")).toBeTruthy());
    expect(screen.getByText(LOAD_FAILED_LINE)).toBeTruthy();
    expect(screen.queryByText("This link isn't available.")).toBeNull();

    fireEvent.click(screen.getByTestId("reader-load-retry"));
    await waitFor(() => expect(screen.getByTestId("mock-document-reader")).toBeTruthy());
    expect(apiGetPublicShareMock).toHaveBeenCalledTimes(2);
  });

  it("a server error (500) is a load failure too, and never shows the raw key", async () => {
    apiGetPublicShareMock.mockRejectedValue(httpError("internal_error", 500));
    render(<SharedDocumentClient token="tok-500" />);
    await waitFor(() => expect(screen.getByTestId("reader-load-failed")).toBeTruthy());
    expect(screen.queryByText("internal_error")).toBeNull();
    expect(screen.queryByText("This link isn't available.")).toBeNull();
  });
});

describe("SharedDocumentClient — copy after sign-up", () => {
  it("a new account with no org gets its org made, then copies with a fresh token", async () => {
    authState.isSignedIn = true;
    authState.orgId = null;
    window.sessionStorage.setItem("ss_pending_share_copy:tok-new", "1");
    apiGetPublicShareMock.mockResolvedValue(shareMeta());
    apiGetViewerContextMock.mockResolvedValue({ relationship: "stranger" });
    apiCopyShareMock.mockResolvedValue({ workspaceId: "ws-9", documentId: "doc-9" });

    render(<SharedDocumentClient token="tok-new" />);
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/workspace/ws-9?doc=doc-9"));
    expect(setUpWorkspaceOrgMock).toHaveBeenCalledTimes(1);
    expect(setUpWorkspaceOrgMock.mock.calls[0]![0]).toMatchObject({ name: "Ana's workspace" });
    expect(getActiveClerkTokenMock).toHaveBeenCalledWith({ fresh: true });
    expect(apiCopyShareMock).toHaveBeenCalledWith("tok-new", "fresh-token");
    expect(window.sessionStorage.getItem("ss_pending_share_copy:tok-new")).toBeNull();
  });

  it("an existing account with no active org: its own personal org is made active, never another person's", async () => {
    authState.isSignedIn = true;
    authState.orgId = null;
    clerkUser.organizationMemberships = [
      // Someone else's personal org it was let into: not it.
      {
        role: "org:member",
        organization: { id: "org_theirs", publicMetadata: { is_personal: true } },
      },
      {
        role: "org:admin",
        organization: { id: "org_mine", publicMetadata: { is_personal: true } },
      },
    ];
    window.sessionStorage.setItem("ss_pending_share_copy:tok-existing", "1");
    apiGetPublicShareMock.mockResolvedValue(shareMeta());
    apiGetViewerContextMock.mockResolvedValue({ relationship: "stranger" });
    apiCopyShareMock.mockResolvedValue({ workspaceId: "ws-3", documentId: "doc-3" });

    render(<SharedDocumentClient token="tok-existing" />);
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/workspace/ws-3?doc=doc-3"));
    expect(setActiveMock).toHaveBeenCalledWith({ organization: "org_mine" });
    expect(setUpWorkspaceOrgMock).not.toHaveBeenCalled();
    expect(apiCopyShareMock).toHaveBeenCalledWith("tok-existing", "fresh-token");
  });

  it("an existing account with only other people's orgs gets the dashboard's choice, not theirs", async () => {
    authState.isSignedIn = true;
    authState.orgId = null;
    clerkUser.organizationMemberships = [
      {
        role: "org:member",
        organization: { id: "org_theirs", publicMetadata: { is_personal: true } },
      },
    ];
    window.sessionStorage.setItem("ss_pending_share_copy:tok-invited", "1");
    apiGetPublicShareMock.mockResolvedValue(shareMeta());
    apiGetViewerContextMock.mockResolvedValue({ relationship: "stranger" });
    apiCopyShareMock.mockResolvedValue({ workspaceId: "ws-4", documentId: "doc-4" });

    render(<SharedDocumentClient token="tok-invited" />);
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/workspace/ws-4?doc=doc-4"));
    expect(setUpWorkspaceOrgMock).toHaveBeenCalledTimes(1);
    expect(setActiveMock).not.toHaveBeenCalledWith({ organization: "org_theirs" });
  });

  it("ownPersonalOrgId picks only a personal org the account administers", () => {
    expect(ownPersonalOrgId(undefined)).toBeNull();
    expect(
      ownPersonalOrgId([{ role: "org:admin", organization: { id: "co", publicMetadata: {} } }])
    ).toBeNull();
    expect(
      ownPersonalOrgId([
        { role: "org:member", organization: { id: "x", publicMetadata: { is_personal: true } } },
      ])
    ).toBeNull();
    expect(
      ownPersonalOrgId([
        { role: "org:admin", organization: { id: "me", publicMetadata: { is_personal: true } } },
      ])
    ).toBe("me");
  });

  it("an account with an org copies straight away", async () => {
    authState.isSignedIn = true;
    authState.orgId = "org_1";
    apiGetPublicShareMock.mockResolvedValue(shareMeta());
    apiGetViewerContextMock.mockResolvedValue({ relationship: "stranger" });
    apiCopyShareMock.mockResolvedValue({ workspaceId: "ws-1", documentId: "doc-1" });

    render(<SharedDocumentClient token="tok-org" />);
    await waitFor(() => expect(apiGetViewerContextMock).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("mock-document-reader")).toBeTruthy());
    const props = documentReaderMock.mock.calls.at(-1)?.[0];
    props.primaryAction.onClick();
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/workspace/ws-1?doc=doc-1"));
    expect(setUpWorkspaceOrgMock).not.toHaveBeenCalled();
    expect(apiCopyShareMock).toHaveBeenCalledWith("tok-org", "cached-token");
  });

  it("a stale token the server reads as org-less: sets up the org once and retries", async () => {
    authState.isSignedIn = true;
    authState.orgId = "org_1";
    window.sessionStorage.setItem("ss_pending_share_copy:tok-stale", "1");
    apiGetPublicShareMock.mockResolvedValue(shareMeta());
    apiGetViewerContextMock.mockResolvedValue({ relationship: "stranger" });
    apiCopyShareMock
      .mockRejectedValueOnce(httpError("active_org_required", 400))
      .mockResolvedValueOnce({ workspaceId: "ws-2", documentId: "doc-2" });

    render(<SharedDocumentClient token="tok-stale" />);
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/workspace/ws-2?doc=doc-2"));
    expect(setUpWorkspaceOrgMock).toHaveBeenCalledTimes(1);
    expect(apiCopyShareMock).toHaveBeenLastCalledWith("tok-stale", "fresh-token");
  });

  it("a failed copy shows a plain sentence, never the API's key, and keeps the resume flag", async () => {
    authState.isSignedIn = true;
    authState.orgId = "org_1";
    window.sessionStorage.setItem("ss_pending_share_copy:tok-fail", "1");
    apiGetPublicShareMock.mockResolvedValue(shareMeta());
    apiGetViewerContextMock.mockResolvedValue({ relationship: "stranger" });
    apiCopyShareMock.mockRejectedValue(httpError("internal_error", 500));

    render(<SharedDocumentClient token="tok-fail" />);
    await waitFor(() => expect(screen.getByText(COPY_FAILED_LINE)).toBeTruthy());
    expect(screen.queryByText("internal_error")).toBeNull();
    expect(window.sessionStorage.getItem("ss_pending_share_copy:tok-fail")).toBe("1");
  });

  it("copyErrorLine maps every failure to a sentence", () => {
    expect(copyErrorLine(httpError("active_org_required", 400))).toBe(COPY_FAILED_LINE);
    expect(copyErrorLine(httpError("share_not_found", 404))).toBe(
      "This link isn't available any more."
    );
    expect(copyErrorLine(new FakeUnreachable("x"))).toContain("Check your connection");
    expect(copyErrorLine("weird")).toBe(COPY_FAILED_LINE);
  });
});

describe("SharedDocumentClient — a shared simpledoc", () => {
  it("renders the read-only simpledoc page, not the PDF reader, and offers the .docx download", async () => {
    apiGetPublicShareMock.mockResolvedValue(
      shareMeta({ title: "Market scan", format: "simpledoc", renditionAvailable: false })
    );
    const json = { type: "doc", content: [{ type: "paragraph" }] };
    apiGetPublicSimpleDocMock.mockResolvedValue({ title: "Market scan", json });
    render(<SharedDocumentClient token="tok-sd" />);
    await waitFor(() => expect(screen.getByTestId("mock-shared-simpledoc")).toBeTruthy());
    expect(documentReaderMock).not.toHaveBeenCalled();
    expect(apiGetPublicSimpleDocMock).toHaveBeenCalledWith("tok-sd");
    expect(sharedSimpleDocMock.mock.calls.at(-1)?.[0]).toMatchObject({ json, token: "tok-sd" });
    expect(screen.getByText("Market scan")).toBeTruthy();
    expect(screen.getByTestId("reader-download-original").getAttribute("href")).toBe(
      "https://api.test/public/shares/tok-sd/download"
    );
    expect(screen.getByTestId("reader-primary-action")).toBeTruthy();
    // Pre-sign-in page: no assistant name, no "report".
    expect(document.body.textContent ?? "").not.toMatch(/\bMoe\b|report/i);
  });

  it("a simpledoc whose content read fails gets the load-failed state with Retry", async () => {
    apiGetPublicShareMock.mockResolvedValue(shareMeta({ format: "simpledoc" }));
    apiGetPublicSimpleDocMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    apiGetPublicSimpleDocMock.mockResolvedValueOnce({ title: "T", json: { type: "doc" } });
    render(<SharedDocumentClient token="tok-sd2" />);
    await waitFor(() => expect(screen.getByTestId("reader-load-failed")).toBeTruthy());
    fireEvent.click(screen.getByTestId("reader-load-retry"));
    await waitFor(() => expect(screen.getByTestId("mock-shared-simpledoc")).toBeTruthy());
  });
});

describe("SharedDocumentClient — a shared deck", () => {
  const deck = {
    title: "Q3 outlook",
    css: ".ss-title{}",
    slides: [
      { id: "s_c", html: "<h1>Cover page</h1>" },
      { id: "s_1", html: "<p>Second page</p>" },
      { id: "s_2", html: "<p>Third page</p>" },
    ],
  };
  // jsdom lays nothing out: give the reader's box a size so a page is drawn.
  const sizes = { clientWidth: 900, clientHeight: 700 };
  const saved = Object.fromEntries(
    Object.keys(sizes).map((k) => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)])
  );
  beforeEach(() => {
    for (const [k, v] of Object.entries(sizes))
      Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => v });
  });
  afterEach(() => {
    for (const [k, d] of Object.entries(saved))
      if (d) Object.defineProperty(HTMLElement.prototype, k, d);
  });

  const frameDoc = () => {
    const frame = screen.getByTitle(/^Slide \d+ of 3$/) as HTMLIFrameElement;
    return { frame, doc: frame.getAttribute("srcdoc") ?? "" };
  };

  it("shows one page at a time in the sandboxed frame, with the PDF download, and no editing", async () => {
    apiGetPublicShareMock.mockResolvedValue(
      shareMeta({ title: "Q3 outlook", format: "simpleslides", renditionAvailable: false })
    );
    apiGetPublicDeckMock.mockResolvedValue(deck);
    render(<SharedDocumentClient token="tok-deck" />);
    await waitFor(() => expect(screen.getByTestId("shared-deck-reader")).toBeTruthy());
    expect(documentReaderMock).not.toHaveBeenCalled();
    expect(apiGetPublicDeckMock).toHaveBeenCalledWith("tok-deck");
    const { frame, doc } = frameDoc();
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain("Cover page");
    expect(screen.getByTestId("shared-deck-place").textContent).toBe("1 / 3");
    expect(screen.getByTestId("reader-download-original").getAttribute("href")).toBe(
      "https://api.test/public/shares/tok-deck/pdf"
    );
    expect(screen.getByTestId("reader-download-original").textContent).toContain("Download PDF");
    expect(screen.getByTestId("reader-primary-action")).toBeTruthy();
    expect(screen.queryByText(/^Edit$|Versions/)).toBeNull();
    expect(document.body.textContent ?? "").not.toMatch(/\bMoe\b|report/i);
  });

  it("Next, Previous and the arrow keys move between pages, and stop at the ends", async () => {
    apiGetPublicShareMock.mockResolvedValue(shareMeta({ format: "simpleslides" }));
    apiGetPublicDeckMock.mockResolvedValue(deck);
    render(<SharedDocumentClient token="tok-deck2" />);
    await waitFor(() => expect(screen.getByTestId("shared-deck")).toBeTruthy());
    const prev = screen.getByTestId("shared-deck-prev") as HTMLButtonElement;
    expect(prev.disabled).toBe(true);
    fireEvent.click(screen.getByTestId("shared-deck-next"));
    expect(frameDoc().doc).toContain("Second page");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(frameDoc().doc).toContain("Third page");
    expect((screen.getByTestId("shared-deck-next") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByTestId("shared-deck-place").textContent).toBe("3 / 3");
    fireEvent.keyDown(window, { key: "Home" });
    expect(frameDoc().doc).toContain("Cover page");
    fireEvent.keyDown(window, { key: "End" });
    fireEvent.click(prev);
    expect(frameDoc().doc).toContain("Second page");
  });

  it("hides the download when the link does not allow it", async () => {
    apiGetPublicShareMock.mockResolvedValue(
      shareMeta({ format: "simpleslides", allowOriginalDownload: false })
    );
    apiGetPublicDeckMock.mockResolvedValue(deck);
    render(<SharedDocumentClient token="tok-deck3" />);
    await waitFor(() => expect(screen.getByTestId("shared-deck")).toBeTruthy());
    expect(screen.queryByTestId("reader-download-original")).toBeNull();
  });
});

describe("SharedDocumentClient — click a figure on a shared deck (3.5.14)", () => {
  const page =
    '<h1 class="ss-title">Rents rose</h1><main class="ss-body"><p>Rents rose ' +
    '<span class="fig" data-fig="S2:n7" data-src="S2">8.7%</span> and the memo says ' +
    '<span class="fig" data-fig="F1:n1" data-src="F1">412</span> MW.</p></main>';
  const deck = {
    title: "Rents",
    css: "",
    slides: [{ id: "s_p1", html: page }],
  };
  const line = (x: number) => ({ x, y: 300, w: 60, h: 30 });
  const boxes = {
    runs: [
      { k: 0, segs: ["Rents rose"], figs: [] },
      { k: 1, segs: ["Rents rose ", " and the memo says ", " MW."], figs: ["8.7%", "412"] },
    ],
    figs: [
      { k: 1, i: 0, text: "8.7%", box: line(200), lines: [line(200)] },
      { k: 1, i: 1, text: "412", box: line(500), lines: [line(500)] },
    ],
    charts: [],
  };
  const figures = {
    "S2:n7": {
      value: "8.7%",
      passage: "Private rents rose 8.7% in the year to March 2025",
      period: "2025",
      sources: [{ name: "ONS rents index", url: "https://www.ons.gov.uk/rents", year: "2025" }],
    },
    "F1:n1": {
      value: "412",
      passage: "",
      period: null,
      sources: [{ name: "ardent-memo.docx" }],
      withheld: true,
    },
  };
  const sizes = { clientWidth: 375, clientHeight: 667 };
  const saved = Object.fromEntries(
    Object.keys(sizes).map((k) => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)])
  );
  beforeEach(() => {
    for (const [k, v] of Object.entries(sizes))
      Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => v });
  });
  afterEach(() => {
    for (const [k, d] of Object.entries(saved))
      if (d) Object.defineProperty(HTMLElement.prototype, k, d);
  });

  it("on a phone-width screen, a tap on a figure shows its passage and source; the sender's own words stay out", async () => {
    apiGetPublicShareMock.mockResolvedValue(shareMeta({ title: "Rents", format: "simpleslides" }));
    apiGetPublicDeckMock.mockResolvedValue(deck);
    apiGetPublicDeckFiguresMock.mockResolvedValueOnce({ figures });
    apiGetPublicSlideBoxesMock.mockResolvedValueOnce({ slide: "s_p1", boxes });
    render(<SharedDocumentClient token="tok-figs" />);
    await waitFor(() => expect(screen.getAllByTestId("simpleslides-figure-spot")).toHaveLength(2));
    expect(apiGetPublicDeckFiguresMock).toHaveBeenCalledWith("tok-figs");
    expect(apiGetPublicSlideBoxesMock).toHaveBeenCalledWith("tok-figs", "s_p1");
    // The page fits the phone's width inside its 16px gutters; each figure's button is at least 24px, to be tapped.
    const frame = screen.getByTitle("Slide 1 of 1") as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("");
    const [rent, memo] = screen.getAllByTestId("simpleslides-figure-spot");
    expect(parseFloat(rent!.style.height)).toBeGreaterThanOrEqual(24);
    expect(rent!.getAttribute("aria-label")).toBe("8.7%: see where it comes from");

    fireEvent.click(rent!);
    const card = await screen.findByTestId("simpleslides-figure-card");
    expect(card.getAttribute("role")).toBe("dialog");
    expect(screen.getByTestId("simpleslides-figure-value").textContent).toBe("8.7%");
    expect(screen.getByTestId("simpleslides-figure-passage").textContent).toBe(
      "Private rents rose 8.7% in the year to March 2025"
    );
    expect(card.textContent).toContain("Period: 2025");
    const link = card.querySelector("a")!;
    expect(link.getAttribute("href")).toBe("https://www.ons.gov.uk/rents");
    expect(link.getAttribute("rel")).toContain("noopener");
    // The page stays where it is; Esc closes the card.
    expect(screen.getByTestId("shared-deck-place").textContent).toBe("1 / 1");
    fireEvent.keyDown(card, { key: "Escape" });
    expect(screen.queryByTestId("simpleslides-figure-card")).toBeNull();

    fireEvent.click(memo!);
    expect(screen.queryByTestId("simpleslides-figure-passage")).toBeNull();
    expect(screen.getByTestId("simpleslides-figure-no-passage").textContent).toContain(
      "sender's own material"
    );
    expect(screen.getByTestId("simpleslides-figure-card").textContent).toContain(
      "ardent-memo.docx"
    );
    // A click outside closes it.
    fireEvent.click(screen.getByTestId("simpleslides-figure-shade"));
    expect(screen.queryByTestId("simpleslides-figure-card")).toBeNull();
    expect(document.body.textContent ?? "").not.toMatch(/\bMoe\b|simpledoc/i);
  });

  it("with no boxes (the renderer can't measure now) the deck reads as before, with no buttons", async () => {
    apiGetPublicShareMock.mockResolvedValue(shareMeta({ format: "simpleslides" }));
    apiGetPublicDeckMock.mockResolvedValue(deck);
    apiGetPublicDeckFiguresMock.mockResolvedValueOnce({ figures });
    render(<SharedDocumentClient token="tok-nobox" />);
    await waitFor(() => expect(apiGetPublicSlideBoxesMock).toHaveBeenCalled());
    expect(screen.getByTestId("shared-deck")).toBeTruthy();
    expect(screen.queryByTestId("simpleslides-figure-spot")).toBeNull();
  });
});
