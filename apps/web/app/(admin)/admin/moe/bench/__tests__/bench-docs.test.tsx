// @vitest-environment jsdom

/**
 * The bench's documents (the DocPane, DocDiff, FilePreview and DocEval boards), against A's contract
 * (packages/shared/src/moe/bench-docs.ts) with its routes mocked: the Document tab on the real editor (stubbed here:
 * Yjs does not run in jsdom), the filed-part highlights and Show, the filing's parts before and after, the deck
 * preview under the plan, and the two arms' documents side by side.
 */

import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type {
  BenchFilingDocResponse,
  BenchJobThumbnailsResponse,
  EvalArmDocument,
} from "@simplesurface/shared";

const { apiFetchImpl, editorMounts } = vi.hoisted(() => ({
  apiFetchImpl: vi.fn(),
  editorMounts: [] as string[],
}));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
  API_URL: "http://api.test",
}));
// The app's editor, as far as the pane can see it: its prose root with the attributes the real one renders.
vi.mock("@/components/workspace/simpledoc/simpledoc-editor-lazy", () => ({
  SimpleDocEditorLazy: ({ documentId, isHidden }: { documentId: string; isHidden: boolean }) => {
    // A mount, not a render: the real editor opens its socket once per mount.
    useEffect(() => {
      editorMounts.push(documentId);
    }, [documentId]);
    return (
      <div
        data-testid="simpledoc-editor"
        data-document-id={documentId}
        data-hidden={String(isHidden)}
      >
        <div className="simpledoc-prose">
          <h2 data-sid="s1">1. Background</h2>
          <p>Old text.</p>
          <h2 data-sid="s3">3. Shortlist, cost and how to choose</h2>
          <p data-moefiling="fil-r1-aa">Shortlist: three hospitals.</p>
          <p>Cost: packages vary.</p>
          <h2 data-sid="s4">4. Sources</h2>
        </div>
      </div>
    );
  },
}));
vi.mock("@/lib/moe-bench/job-output", () => ({
  SlidePage: ({ page }: { page: { page: number } }) => (
    <div data-testid="layout-page">{page.page}</div>
  ),
  DownloadButton: () => <button type="button">Download</button>,
}));

import {
  openReport as _openReport,
  setFilingShowHost,
  showFiling,
} from "@/components/moe/filing/show-filing";
import { useDocumentStore } from "@/lib/document-store";

import { DOC_COPY, clearFilingCache } from "@/lib/moe-bench/docs-api";
import { DocEval, sentenceDiff, sentencesOf } from "../doc-eval";
import {
  DocumentPane,
  highlightCss,
  partBounds,
  showTarget,
  type DocHighlight,
} from "../document-pane";
import { partLines } from "@/lib/moe-bench/docs-api";
import { FilingDiff } from "../filing-diff";
import { JobPreview } from "../job-preview";
import type { JobView } from "../trace-shapes";

void _openReport;

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
  editorMounts.length = 0;
  clearFilingCache();
});

const doc = (id: string, title: string, over: Record<string, unknown> = {}) => ({
  id,
  workspaceId: "ws-bench",
  title,
  format: "simpledoc",
  mimeType: "",
  sizeBytes: 0,
  storagePath: null,
  fileId: null,
  position: 0,
  version: 1,
  createdAt: "2026-10-20T10:00:00.000Z",
  updatedAt: "2026-10-20T10:00:00.000Z",
  ...over,
});

const REPORTS = [
  doc("d-old", "Older report"),
  doc("d-new", "Maternity hospitals in Bangalore", { updatedAt: "2026-10-21T10:00:00.000Z" }),
  doc("d-word", "A Word file", { format: "docx" }),
  doc("d-else", "Another workspace's", { workspaceId: "ws-other" }),
];

function routes(over: Record<string, unknown> = {}) {
  apiFetchImpl.mockImplementation(
    async (path: string, init?: { method?: string; body?: string }) => {
      for (const [k, v] of Object.entries(over))
        if (path.includes(k)) return typeof v === "function" ? v(path, init) : v;
      if (path === "/workspaces/ws-bench/documents" && init?.method === "POST")
        return doc("d-created", "Untitled", { updatedAt: "2026-10-22T10:00:00.000Z" });
      if (path === "/workspaces/ws-bench/documents") return REPORTS;
      if (path.startsWith("/moe/file/thread/")) return { documentId: "d-old" };
      throw Object.assign(new Error("not found"), { status: 404 });
    }
  );
}

const HIGHLIGHT: DocHighlight = {
  filingId: "fil-r1-aa",
  turn: 5,
  documentId: "d-old",
  sids: ["s3"],
  blocks: 4,
};

describe("the simpledoc tab", () => {
  const pane = (over: Partial<Parameters<typeof DocumentPane>[0]> = {}) => (
    <DocumentPane
      workspaceId="ws-bench"
      workspaceName={null}
      visible
      highlight={null}
      show={null}
      {...over}
    />
  );
  const listReads = () =>
    apiFetchImpl.mock.calls.filter(
      ([p, init]) =>
        p === "/workspaces/ws-bench/documents" && (init as { method?: string })?.method !== "POST"
    ).length;

  it("mounts the app's editor on the bench workspace's reports only, once shown, and opens nothing the admin did not pick", async () => {
    routes();
    const { rerender } = render(pane({ workspaceName: "bench dock", visible: false }));
    await waitFor(() => expect(screen.getByTestId("report-pick")).toBeTruthy());
    // Not mounted while the tab has never shown (each mount is a collaboration socket).
    expect(screen.queryByTestId("simpledoc-editor")).toBeNull();
    rerender(pane({ workspaceName: "bench dock" }));
    // Showing the tab opens nothing: no report is open until the admin opens one (stage-4 walk, Major 1).
    await waitFor(() =>
      expect(within(screen.getByTestId("report-pick")).getAllByRole("option")).toHaveLength(3)
    );
    expect(screen.queryByTestId("simpledoc-editor")).toBeNull();
    expect((screen.getByTestId("report-pick") as HTMLSelectElement).value).toBe("");
    expect(useDocumentStore.getState().activeDocumentId).toBeNull();
    expect(screen.getByText(DOC_COPY.caption)).toBeTruthy();
    const options = within(screen.getByTestId("report-pick")).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "No simpledoc open",
      "Maternity hospitals in Bangalore",
      "Older report",
    ]);
    // The store knows the reports (the title reads it).
    expect(useDocumentStore.getState().docsById["d-new"]?.title).toBe(
      "Maternity hospitals in Bangalore"
    );
    // Picked: open here, and the open document beside the chat.
    act(() => {
      fireEvent.change(screen.getByTestId("report-pick"), { target: { value: "d-old" } });
    });
    const editor = await screen.findByTestId("simpledoc-editor");
    expect(editor.getAttribute("data-document-id")).toBe("d-old");
    await waitFor(() => expect(useDocumentStore.getState().activeDocumentId).toBe("d-old"));
    // Another tab: hidden, never unmounted.
    rerender(pane({ workspaceName: "bench dock", visible: false }));
    expect(screen.getByTestId("simpledoc-editor").getAttribute("data-hidden")).toBe("true");
    expect(editorMounts.filter((d) => d === "d-old").length).toBe(1);
  });

  it("No simpledoc open closes the open simpledoc: nothing is open beside the chat", async () => {
    routes();
    render(pane());
    await waitFor(() =>
      expect(screen.getByTestId("report-pick")).not.toHaveProperty("disabled", true)
    );
    act(() => {
      fireEvent.change(screen.getByTestId("report-pick"), { target: { value: "d-new" } });
    });
    await waitFor(() => expect(useDocumentStore.getState().activeDocumentId).toBe("d-new"));
    act(() => {
      fireEvent.change(screen.getByTestId("report-pick"), { target: { value: "" } });
    });
    await waitFor(() => expect(useDocumentStore.getState().activeDocumentId).toBeNull());
    expect(screen.queryByTestId("simpledoc-editor")).toBeNull();
  });

  it("New simpledoc makes a simpledoc in the bench workspace and opens it", async () => {
    routes();
    render(pane());
    await waitFor(() => expect(listReads()).toBe(1));
    await act(async () => screen.getByTestId("new-report").click());
    const post = apiFetchImpl.mock.calls.find(
      ([, init]) => (init as { method?: string })?.method === "POST"
    )!;
    expect(post[0]).toBe("/workspaces/ws-bench/documents");
    expect(JSON.parse((post[1] as { body: string }).body)).toEqual({
      title: "Untitled",
      format: "simpledoc",
    });
    await waitFor(() =>
      expect(screen.getByTestId("simpledoc-editor").getAttribute("data-document-id")).toBe(
        "d-created"
      )
    );
  });

  it("the report Moe made for a filing is listed again and opens as New simpledoc from Moe", async () => {
    // The list read before the filing does not have it; the read the open asks for does.
    let reads = 0;
    routes({
      "/workspaces/ws-bench/documents": (_p: string, init?: { method?: string }) => {
        if (init?.method === "POST") throw new Error("no create here");
        reads += 1;
        return reads === 1 ? REPORTS : [doc("d-moe", "In two short paragraphs"), ...REPORTS];
      },
    });
    const { rerender } = render(pane());
    await waitFor(() => expect(reads).toBe(1));
    expect(screen.queryByTestId("simpledoc-editor")).toBeNull();
    rerender(pane({ open: { documentId: "d-moe", fromMoe: true, nonce: 1 } }));
    await waitFor(() =>
      expect(screen.getByTestId("simpledoc-editor").getAttribute("data-document-id")).toBe("d-moe")
    );
    expect(reads).toBe(2);
    expect(screen.getByTestId("from-moe-pill").textContent).toBe(DOC_COPY.fromMoe);
    await waitFor(() => expect(useDocumentStore.getState().activeDocumentId).toBe("d-moe"));
    // Another report picked: no longer Moe's new one.
    act(() => {
      fireEvent.change(screen.getByTestId("report-pick"), { target: { value: "d-old" } });
    });
    await waitFor(() => expect(screen.queryByTestId("from-moe-pill")).toBeNull());
  });

  it("reads the list again after every turn, and never changes the open report for it", async () => {
    routes();
    const { rerender } = render(pane({ refreshKey: 1 }));
    await waitFor(() => expect(listReads()).toBe(1));
    act(() => {
      fireEvent.change(screen.getByTestId("report-pick"), { target: { value: "d-old" } });
    });
    await screen.findByTestId("simpledoc-editor");
    rerender(pane({ refreshKey: 2 }));
    await waitFor(() => expect(listReads()).toBe(2));
    expect(screen.getByTestId("simpledoc-editor").getAttribute("data-document-id")).toBe("d-old");
  });

  it("lights a filing only in its own report: elsewhere it says where it went, and Open it opens that one", async () => {
    routes();
    const seen: string[] = [];
    const { rerender } = render(pane({ highlight: HIGHLIGHT, onSeeChange: (id) => seen.push(id) }));
    // Not opened for it, nothing lit, no pill.
    const line = await screen.findByTestId("doc-filed-elsewhere");
    expect(line.textContent).toContain("Turn 5 filed into “Older report”, which is not open here.");
    expect(screen.queryByTestId("simpledoc-editor")).toBeNull();
    expect(screen.queryByTestId("filed-pill")).toBeNull();
    expect(document.querySelector("style")!.textContent).toBe("");
    act(() => screen.getByTestId("doc-open-it").click());
    await waitFor(() =>
      expect(screen.getByTestId("simpledoc-editor").getAttribute("data-document-id")).toBe("d-old")
    );
    expect(screen.getByTestId("filed-pill").textContent).toBe("Filed in Turn 5 · 4 blocks");
    const style = document.querySelector("style")!.textContent ?? "";
    expect(style).toContain('[data-sid="s3"]');
    expect(style).toContain('content: "Filed in Turn 5"');
    // See change: the filing's before and after.
    act(() => screen.getByTestId("see-change").click());
    expect(seen).toEqual(["fil-r1-aa"]);
    // A filing whose report is not the open one: no pill on this one.
    rerender(
      pane({
        highlight: { ...HIGHLIGHT, documentId: "d-new" },
        onSeeChange: (id) => seen.push(id),
      })
    );
    await waitFor(() => expect(screen.queryByTestId("filed-pill")).toBeNull());
    expect(screen.getByTestId("doc-filed-elsewhere").textContent).toContain(
      "“Maternity hospitals in Bangalore”"
    );
    // A report not in the bench workspace: the list is read again once, then it is named as another report.
    rerender(pane({ highlight: { ...HIGHLIGHT, documentId: "d-else" } }));
    await waitFor(() => expect(listReads()).toBe(2));
    expect(screen.getByTestId("doc-filed-elsewhere").textContent).toContain("another simpledoc");
    expect(screen.queryByTestId("doc-open-it")).toBeNull();
  });

  it("with no report named yet, lights the filing only when the open report holds a block it marked", async () => {
    routes();
    const pending = { ...HIGHLIGHT, documentId: null, sids: [], blocks: null };
    render(pane({ highlight: pending }));
    await waitFor(() => expect(listReads()).toBe(1));
    expect(screen.queryByTestId("filed-pill")).toBeNull();
    act(() => {
      fireEvent.change(screen.getByTestId("report-pick"), { target: { value: "d-new" } });
    });
    // The stub editor's prose carries `data-moefiling="fil-r1-aa"`: this filing's block is in the open report.
    expect((await screen.findByTestId("filed-pill")).textContent).toBe("Filed in Turn 5");
    cleanup();
    render(pane({ highlight: { ...pending, filingId: "fil-r1-bb" } }));
    await waitFor(() => expect(listReads()).toBeGreaterThan(1));
    act(() => {
      fireEvent.change(screen.getByTestId("report-pick"), { target: { value: "d-new" } });
    });
    await screen.findByTestId("simpledoc-editor");
    expect(screen.queryByTestId("filed-pill")).toBeNull();
  });

  it("a report from another workspace is never opened", async () => {
    routes();
    render(pane({ open: { documentId: "d-else", fromMoe: false, nonce: 1 } }));
    expect((await screen.findByTestId("doc-note")).textContent).toBe(DOC_COPY.otherWorkspace);
    expect(screen.queryByTestId("simpledoc-editor")).toBeNull();
  });

  it("Show scrolls to the block the filing marked and flashes it", async () => {
    routes();
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.textContent ?? "");
    };
    render(pane({ show: { documentId: "d-new", filingId: "fil-r1-aa", sid: "s3", nonce: 1 } }));
    await waitFor(() => expect(scrolled).toEqual(["Shortlist: three hospitals."]));
    expect(screen.getByText("Shortlist: three hospitals.").className).toContain(
      "simpledoc-filing-flash"
    );
  });
});

describe("the highlight stylesheet", () => {
  const prose = () => {
    const el = document.createElement("div");
    el.className = "simpledoc-prose";
    el.innerHTML =
      '<h2 data-sid="a">A</h2><p>a</p><h3 data-sid="b">B</h3><p>b</p><h2 data-sid="c">C</h2><p>c</p>';
    return el;
  };

  it("bounds each part at the next heading, and the last at the end", () => {
    expect([...partBounds(prose(), ["a", "c"])]).toEqual([
      ["a", { start: 1, end: 3 }],
      ["c", { start: 5, end: null }],
    ]);
  });

  it("ends a part at a next heading that has no sid (an old document)", () => {
    const el = document.createElement("div");
    el.innerHTML = '<h2 data-sid="a">A</h2><p>a</p><h2>Old</h2><p>old</p>';
    expect(partBounds(el, ["a"]).get("a")).toEqual({ start: 1, end: 3 });
  });

  it("lights the part up to its bound and the filing's own blocks, and puts the marker on the heading", () => {
    const css = highlightCss(
      "x",
      { ...HIGHLIGHT, sids: ["a"] },
      new Map([["a", { start: 1, end: 3 }]])
    );
    expect(css).toContain(
      '[data-bench-doc="x"] .simpledoc-prose > :nth-child(n+1):not(:nth-child(n+3))'
    );
    expect(css).toContain('[data-moefiling="fil-r1-aa"]');
    expect(css).toContain('[data-sid="a"]::after { content: "Filed in Turn 5"');
    // No parts known: the marker goes on the filing's first marked block.
    expect(highlightCss("x", { ...HIGHLIGHT, sids: [] }, new Map())).toContain(
      ':not([data-moefiling="fil-r1-aa"] ~ [data-moefiling="fil-r1-aa"])::after'
    );
    expect(highlightCss("x", null, new Map())).toBe("");
  });

  it("finds the Show target by the filing's mark, else the part's heading", () => {
    const root = document.createElement("div");
    root.appendChild(prose());
    expect(showTarget(root, "fil-none", "b")?.textContent).toBe("B");
    expect(showTarget(root, "fil-none", null)).toBeNull();
  });
});

describe("Show from the chat (show-filing.ts host)", () => {
  it("goes to the host while one is set, and back to the app's path once it is removed", () => {
    const host = vi.fn(() => true);
    const remove = setFilingShowHost(host);
    showFiling("d-1", "fil-1", "s1");
    expect(host).toHaveBeenCalledWith("d-1", "fil-1", "s1");
    remove();
    apiFetchImpl.mockImplementation(async () => doc("d-1", "R"));
    showFiling("d-1", "fil-1", "s1");
    expect(host).toHaveBeenCalledTimes(1);
  });
});

const FILING: BenchFilingDocResponse = {
  filingId: "fil-r1-aa",
  chatId: "r1",
  recordId: "rec-1",
  forRoundId: "round-5",
  parts: { documentId: "d-old", added: [], changed: ["s3"], removed: [], blocks: 4 },
  snapshot: {
    documentId: "d-old",
    parts: [
      {
        sid: "s3",
        number: "3",
        title: "Shortlist, cost and how to choose",
        change: "changed",
        before: "## 3. Shortlist, cost and how to choose\n\nParagraph one.\n\nParagraph two.",
        after:
          "## 3. Shortlist, cost and how to choose\n\nParagraph one.\n\nParagraph two.\n\nShortlist: three hospitals.\n\n| Hospital | NICU |",
      },
    ],
  },
};

const JOB_VIEW = {
  jobId: "fil-r1-aa",
  chatId: "r1",
  rows: [],
  events: [
    { at: "2026-10-20T10:00:05.000Z", id: "e", kind: "decision", text: "asksForReport: pass" },
  ],
  parentJobId: null,
  parentInferred: false,
  children: [],
  material: [],
  count: null,
  slideRows: { plan: null, result: null },
  slides: [],
  calls: [
    {
      recordId: "rec-1",
      scope: "filing",
      step: { seq: 1, label: "filing", model: "GLM-5.3 Flash", ms: 900, usd: 0.001 },
    },
    {
      recordId: "rec-1",
      scope: "filing",
      step: { seq: 2, label: "filing.write", model: "GLM-5.3 Flash", ms: 1200, usd: 0.002 },
    },
  ],
  endedNote: null,
} as unknown as JobView;

describe("filing before and after", () => {
  it("marks what the filing added, numbered per side", () => {
    const { before, after } = partLines(FILING.snapshot.parts[0]!);
    expect(before.map((l) => l.mark)).toEqual(["same", "same", "same"]);
    expect(after.filter((l) => l.mark === "add").map((l) => [l.n, l.text])).toEqual([
      [4, "Shortlist: three hospitals."],
      [5, "| Hospital | NICU |"],
    ]);
  });

  it("shows the plan, the writers and the decision over the part, before and after, from the filing route", async () => {
    routes({ "/admin/moe/bench/filings/fil-r1-aa": FILING });
    const onShow = vi.fn();
    render(<FilingDiff filingId="fil-r1-aa" v={JOB_VIEW} onShowInDocument={onShow} />);
    const part = await screen.findByTestId("filing-part");
    expect(screen.getByText("Part 3, before and after")).toBeTruthy();
    expect(part.querySelectorAll('[data-mark="add"]').length).toBe(2);
    expect(part.textContent).toContain("2 lines added · 0 removed");
    const calls = screen.getByTestId("filing-calls").textContent ?? "";
    expect(calls).toContain("writer 1 of 1");
    expect(calls).toContain("asksForReport: pass");
    screen.getByTestId("show-in-document").click();
    expect(onShow).toHaveBeenCalledWith("fil-r1-aa");
  });

  it("reads a filing still being written again until its parts land, and never says it has none meanwhile", async () => {
    // The walk: the record was asked for 4 s before the filing finished, and its 404 stuck.
    let reads = 0;
    routes({
      "/admin/moe/bench/filings/fil-r1-aa": () => {
        reads += 1;
        if (reads < 3) throw Object.assign(new Error("filing_not_found"), { status: 404 });
        return FILING;
      },
    });
    vi.useFakeTimers();
    try {
      render(<FilingDiff filingId="fil-r1-aa" v={JOB_VIEW} />);
      await act(async () => void (await vi.advanceTimersByTimeAsync(400)));
      expect(screen.queryByTestId("filing-no-parts")).toBeNull();
      await act(async () => void (await vi.advanceTimersByTimeAsync(1200)));
    } finally {
      vi.useRealTimers();
    }
    expect(reads).toBe(3);
    expect(await screen.findByTestId("filing-part")).toBeTruthy();
    expect(screen.queryByTestId("filing-no-parts")).toBeNull();
  });

  it("says the record has no parts rather than making any up", async () => {
    routes();
    vi.useFakeTimers();
    try {
      render(<FilingDiff filingId="fil-r1-aa" v={JOB_VIEW} />);
      // The record may still be being written: asked again after 0.5, 1, 2 and 4 s, then it has no parts.
      await act(async () => void (await vi.advanceTimersByTimeAsync(7000)));
      expect(screen.queryByTestId("filing-no-parts")).toBeNull();
      await act(async () => void (await vi.advanceTimersByTimeAsync(600)));
    } finally {
      vi.useRealTimers();
    }
    const reads = apiFetchImpl.mock.calls.filter(([p]) => String(p).includes("/filings/"));
    expect(reads).toHaveLength(5);
    expect((await screen.findByTestId("filing-no-parts")).textContent).toContain("wrote nothing");
    expect(screen.queryByTestId("filing-part")).toBeNull();
  });
});

const THUMBS = (over: Partial<BenchJobThumbnailsResponse> = {}): BenchJobThumbnailsResponse => ({
  jobId: "job-2",
  documentId: "doc-pptx",
  fileName: "Backup.pptx",
  available: true,
  cached: false,
  width: 320,
  height: 180,
  slides: [1, 2, 3].map((n) => ({ n, png: `data:image/png;base64,${n}` })),
  layoutPreview: true,
  ...over,
});

const LABELS = new Map([
  [1, { planned: "Cover", made: "Cover" }],
  [2, { planned: "[section 1]", made: "Section 1" }],
  [3, { planned: null, made: "An extra slide" }],
]);

describe("the deck preview", () => {
  it("labels each slide with its plan item and flags slides past the plan", async () => {
    routes({ "/thumbnails": THUMBS() });
    render(<JobPreview jobId="job-2" workspaceId="ws-bench" labels={LABELS} />);
    await screen.findAllByTestId("preview-slide");
    expect(screen.getAllByTestId("slide-label").map((l) => l.textContent)).toEqual([
      "Plan 1 · Cover",
      "Plan 2 · [section 1]",
      "not in planAn extra slide",
    ]);
    expect(screen.getByText("1 slide not in plan")).toBeTruthy();
    expect(screen.getByText("Preview from the file the job produced")).toBeTruthy();
    expect(screen.getByTestId("preview-open").getAttribute("href")).toBe(
      "/workspace/ws-bench?doc=doc-pptx"
    );
  });

  it("falls back to the job's laid-out pages when there is no renderer", async () => {
    routes({
      "/thumbnails": THUMBS({ available: false, reason: "no_renderer", slides: [] }),
      "/moe/files/jobs/job-2/preview": [
        { page: 1, layout: {} },
        { page: 2, layout: {} },
      ],
    });
    render(<JobPreview jobId="job-2" workspaceId="ws-bench" labels={LABELS} />);
    expect((await screen.findAllByTestId("layout-page")).length).toBe(2);
  });

  it("shows the server's line when there is neither", async () => {
    routes({
      "/thumbnails": THUMBS({
        available: false,
        reason: "no_renderer",
        slides: [],
        layoutPreview: false,
        message: "Preview unavailable: no slide renderer on this server.",
      }),
    });
    render(<JobPreview jobId="job-2" workspaceId="ws-bench" labels={LABELS} />);
    expect((await screen.findByTestId("preview-unavailable")).textContent).toBe(
      "Preview unavailable: no slide renderer on this server."
    );
  });
});

describe("the deck preview's unavailable reasons", () => {
  const gone = (reason: string, layoutPreview = true) =>
    THUMBS({
      available: false,
      reason: reason as never,
      slides: [],
      layoutPreview,
      message: `server: ${reason}`,
    });

  it("busy: says so and tries again on a click", async () => {
    routes({ "/thumbnails": gone("busy") });
    render(<JobPreview jobId="job-2" workspaceId="ws-bench" labels={LABELS} />);
    expect((await screen.findByTestId("preview-busy")).textContent).toContain("Preview busy");
    let release!: () => void;
    routes({
      "/thumbnails": () =>
        new Promise((r) => {
          release = () => r(THUMBS());
        }),
    });
    act(() => screen.getByTestId("preview-retry").click());
    // While it runs: "Trying…", and no button to fire a second request.
    expect(screen.getByTestId("preview-loading").textContent).toBe("Trying…");
    expect(screen.queryByTestId("preview-retry")).toBeNull();
    await act(async () => release());
    expect((await screen.findAllByTestId("preview-slide")).length).toBe(3);
  });

  it("over the slide limit: the laid-out pages", async () => {
    routes({
      "/thumbnails": gone("too_many_slides"),
      "/moe/files/jobs/job-2/preview": [{ page: 1, layout: {} }],
    });
    render(<JobPreview jobId="job-2" workspaceId="ws-bench" labels={LABELS} />);
    expect((await screen.findAllByTestId("layout-page")).length).toBe(1);
  });

  it("deleted: says so, with no Open or Download", async () => {
    routes({ "/thumbnails": gone("deleted") });
    render(<JobPreview jobId="job-2" workspaceId="ws-bench" labels={LABELS} />);
    expect((await screen.findByTestId("preview-unavailable")).textContent).toBe(
      "This deck was deleted"
    );
    expect(screen.queryByTestId("preview-open")).toBeNull();
  });
});

describe("draft vs live simpledoc", () => {
  const arm = (text: string): EvalArmDocument => ({
    documentId: "d",
    filingIds: ["fil-1"],
    parts: [{ sid: "s3", number: "3", title: "Shortlist", change: "changed", markdown: text }],
  });

  it("keeps a decimal inside its sentence", () => {
    expect(sentencesOf("Prices rose 3.2% in 2025. Then they fell!").map((x) => x.trim())).toEqual([
      "Prices rose 3.2% in 2025.",
      "Then they fell!",
    ]);
  });

  it("tints only the sentences that differ, on both sides", () => {
    const d = sentenceDiff("One. Two is live. Three.", "One. Two is draft. Three.");
    expect(d.live.filter((s) => s.changed).map((s) => s.text.trim())).toEqual(["Two is live."]);
    expect(d.draft.filter((s) => s.changed).map((s) => s.text.trim())).toEqual(["Two is draft."]);
    expect(d.changed).toBe(1);
  });

  it("draws the two documents side by side", () => {
    render(
      <DocEval
        live={arm("One. Two is live. Three.")}
        draft={arm("One. Two is draft. Three.")}
        liveScore="5 of 6"
        draftScore="6 of 6"
      />
    );
    expect(
      within(screen.getByTestId("doc-pane-live"))
        .getByTestId("changed-sentence")
        .textContent?.trim()
    ).toBe("Two is live.");
    expect(
      within(screen.getByTestId("doc-pane-draft"))
        .getByTestId("changed-sentence")
        .textContent?.trim()
    ).toBe("Two is draft.");
    expect(screen.getByText("1 changed sentence")).toBeTruthy();
  });
});
