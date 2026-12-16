// @vitest-environment jsdom

/**
 * The bench's file offers and outputs: the offer row (Start sends the picked answers, shows a refusal,
 * follows the job), the thread skipping a tool-only message, and the Files tab's previews and Download.
 * apiFetch is mocked by path; nothing touches a server.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { apiFetchImpl, downloadImpl } = vi.hoisted(() => ({
  apiFetchImpl: vi.fn(),
  downloadImpl: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: { method?: string; body?: string }) => apiFetchImpl(path, init),
  apiDownloadDocument: (...a: unknown[]) => downloadImpl(...a),
  ApiUnreachableError: class extends Error {},
}));

vi.mock("@/components/slide-design/designed-slide", () => ({
  DesignedSlide: () => <div data-testid="slide-art" />,
}));

import { FilesPanel } from "../files-panel";
import { OfferRow } from "@/lib/moe-bench/offer-row";
import { chipsOf, offerIdsOf } from "@/lib/moe-bench/thread";
import { ThreadView } from "../thread-view";

const OFFER = "offer-1";
const JOB = "job-1";
const DOC = "11111111-1111-4111-8111-111111111111";

const offer = (over: Record<string, unknown> = {}) => ({
  offerId: OFFER,
  threadId: "t1",
  format: "pptx",
  documentId: null,
  documentTitle: "Coffee",
  units: "about 10 slides",
  balanceUsd: 5,
  questions: [{ id: "look", label: "Look", options: ["Clean", "Bold"], picked: "Clean" }],
  partsWithMaterial: 3,
  partsTotal: 3,
  alternatives: [],
  blocked: null,
  status: "open",
  jobId: null,
  ...over,
});

const job = (over: Record<string, unknown> = {}) => ({
  id: JOB,
  threadId: "t1",
  format: "pptx",
  status: "done",
  steps: ["Planning", "Drawing"],
  stepIndex: 1,
  quoteUsd: 1,
  chargedUsd: 0.42,
  documentId: DOC,
  fileName: "coffee.pptx",
  units: "10 slides",
  flags: [],
  snapshotAt: "2026-10-17T10:00:00.000Z",
  reportChangedSince: false,
  endedNote: null,
  resultLine: "10 slides made.",
  preview: true,
  createdAt: "2026-10-17T10:00:00.000Z",
  updatedAt: "2026-10-17T10:01:05.000Z",
  ...over,
});

const page = (n: number) => ({ page: n, layout: {} });

beforeEach(() => {
  apiFetchImpl.mockReset();
  downloadImpl.mockReset();
});
afterEach(() => cleanup());

describe("chipsOf and offerIdsOf", () => {
  it("leaves the offer to its row and keeps document and job chips", () => {
    const segs = [
      { type: "file_offer", offerId: OFFER },
      { type: "file_job", jobId: "abcdef123456" },
      { type: "document", title: "Report", format: "docx" },
    ];
    expect(chipsOf(segs).map((c) => c.text)).toEqual([
      "File job abcdef12",
      "Document: Report (docx)",
    ]);
    expect(offerIdsOf(segs)).toEqual([OFFER]);
    expect(offerIdsOf([{ type: "file_offer" }, { type: "text", text: "x" }])).toEqual([]);
  });
});

describe("ThreadView", () => {
  it("skips an assistant message with no text, chips or offers", () => {
    const messages = [
      { id: "u", role: "user" as const, segments: [{ type: "text", text: "Hi" }] },
      { id: "a", role: "assistant" as const, segments: [{ type: "tool", name: "search" }] },
    ];
    render(<ThreadView messages={messages} sources={[]} running={false} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });
});

describe("OfferRow", () => {
  function routes(o = offer(), start?: () => unknown) {
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) => {
      if (path === `/moe/files/offers/${OFFER}`) return Promise.resolve(o);
      if (path === "/moe/files/jobs" && init?.method === "POST")
        return Promise.resolve(start?.() ?? job());
      if (path === `/moe/files/jobs/${JOB}`) return Promise.resolve(job());
      return Promise.reject(new Error(`unexpected ${path}`));
    });
  }

  it("shows the format, units and picked answers, and Start sends them", async () => {
    routes();
    const onSettled = vi.fn();
    render(<OfferRow offerId={OFFER} startable onSettled={onSettled} />);
    expect(await screen.findByText(/slides · about 10 slides · Look: Clean/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(onSettled).toHaveBeenCalled());

    const post = apiFetchImpl.mock.calls.find(
      ([p, i]) => p === "/moe/files/jobs" && i?.method === "POST"
    )!;
    expect(JSON.parse(post[1].body)).toEqual({
      offerId: OFFER,
      answers: { look: "Clean" },
      onlyPartsWithMaterial: false,
    });
    expect(screen.getByTestId("offer-status").textContent).toMatch(
      /10 slides made\. · \$0\.420 · 1 min 5 s/
    );
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
  });

  it("a stored one-option reader reads as the card's line, not its stored label", async () => {
    routes(
      offer({
        questions: [
          { id: "reader", label: "Who reads it", options: ["The board"], picked: "The board" },
        ],
      })
    );
    render(<OfferRow offerId={OFFER} startable />);
    expect(await screen.findByText("slides · about 10 slides · For The board")).toBeTruthy();
    expect(screen.queryByText(/Who reads it/)).toBeNull();
  });

  it("shows the server's words when the start is refused", async () => {
    routes();
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) => {
      if (path === `/moe/files/offers/${OFFER}`) return Promise.resolve(offer());
      if (path === "/moe/files/jobs" && init?.method === "POST") {
        return Promise.reject(
          Object.assign(new Error("x"), {
            status: 422,
            body: { message: "The report is too short." },
          })
        );
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    render(<OfferRow offerId={OFFER} startable />);
    fireEvent.click(await screen.findByRole("button", { name: "Start" }));
    expect(await screen.findByText("The report is too short.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
  });

  it("an older open offer says it is superseded and cannot start; a blocked one shows why", async () => {
    routes();
    const { unmount } = render(<OfferRow offerId={OFFER} startable={false} />);
    expect(await screen.findByText("Superseded by a newer offer")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
    unmount();

    routes(offer({ blocked: { reason: "too_short", text: "Slides need at least 150 words." } }));
    render(<OfferRow offerId={OFFER} startable />);
    expect(await screen.findByText("Slides need at least 150 words.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
  });
});

describe("FilesPanel", () => {
  const messages = [
    { id: "a", role: "assistant" as const, segments: [{ type: "file_job", jobId: JOB }] },
  ];
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
  });

  it("shows slide thumbnails, opens one larger, and downloads the file", async () => {
    apiFetchImpl.mockImplementation((path: string) => {
      if (path === `/moe/files/jobs/${JOB}`) return Promise.resolve(job());
      if (path === `/moe/files/jobs/${JOB}/preview`)
        return Promise.resolve([page(1), page(2), page(3)]);
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    downloadImpl.mockResolvedValue(new ArrayBuffer(4));
    render(<FilesPanel workspaceId="ws-1" messages={messages} refreshKey={0} />);

    const thumbs = await screen.findAllByTestId("job-preview-page");
    expect(thumbs).toHaveLength(3);
    fireEvent.click(thumbs[1]!);
    expect(screen.getByTestId("job-preview-overlay").textContent).toMatch(/Slide 2 of 3/);
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]!);
    expect(screen.queryByTestId("job-preview-overlay")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    await waitFor(() => expect(downloadImpl).toHaveBeenCalledWith("ws-1", DOC));
  });

  it("shows a plain summary and Download for an XLSX file, without asking for page images", async () => {
    apiFetchImpl.mockImplementation((path: string) => {
      if (path === `/moe/files/jobs/${JOB}`) {
        return Promise.resolve(
          job({
            format: "xlsx",
            fileName: "coffee.xlsx",
            units: "14 figures, 3 tables",
            flags: ["2 figures are worth checking."],
          })
        );
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    render(<FilesPanel workspaceId="ws-1" messages={messages} refreshKey={0} />);
    expect(
      await screen.findByText("14 figures, 3 tables · 2 figures are worth checking.")
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
    expect(apiFetchImpl.mock.calls.some(([p]) => String(p).endsWith("/preview"))).toBe(false);
  });
});
