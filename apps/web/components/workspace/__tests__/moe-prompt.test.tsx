// @vitest-environment jsdom

/**
 * MoePrompt's standalone pieces, rendered without mounting the whole chat (react-markdown, the SSE driver and ~20
 * stores): the segment renderer, the paused-run card, the canvas → message scroll hook, the attachment helpers and
 * the direct tool-run strip.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { connectorToolName, type ConnectorSummary } from "@simplesurface/shared";

// PR-B3 — DirectToolRunStrip owns a useConnectors() for its testConnector
// call. Mock the hook so the strip test never touches fetch; the other
// standalone subcomponents imported below don't consume it.
const useConnectorsMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/moe-studio/use-connectors", () => ({
  useConnectors: useConnectorsMock,
}));

import {
  DirectToolRunStrip,
  MoePausedResume,
  MessageSegments,
  type MessageSegment,
  classifyRunHydrationOutcome,
  filterImageFiles,
  usePendingScrollToMessage,
  validateAttachmentFile,
  MOE_MAX_ATTACHMENTS,
  MOE_MAX_IMAGE_BYTES,
  detectApplePlatform,
} from "../moe-prompt";
import type { MoeCitationLabel } from "@simplesurface/shared";
import type { ChatToolCall } from "../moe-tool-card";
import type { CanvasBlock, NoteBlockData } from "@simplesurface/shared";
import { useCanvasStore } from "../../../lib/canvas-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";

afterEach(() => cleanup());

const RUN_ID_A = "11111111-1111-4111-8111-111111111111";
const RUN_ID_B = "22222222-2222-4222-8222-222222222222";
const FIXED_NOW_MS = 1_700_000_010_000; // arbitrary fixed clock for deterministic elapsed

describe("MessageSegments — Phase 1c citation label threading", () => {
  // A cite-only segment array (no text segment) keeps ReactMarkdown out of
  // this render — we only assert that the per-cite label resolves from the
  // toolUseId-keyed map and reaches the marker as data-citation-label.
  const citeSegments: MessageSegment[] = [
    { type: "cite", toolUseId: "tu-1", sourceIds: ["s1"], claim: "claim one" },
    { type: "cite", toolUseId: "tu-2", sourceIds: ["s2"], claim: "claim two" },
  ];

  it("threads each cite's label from the map onto its marker by toolUseId", () => {
    const labels = new Map<string, MoeCitationLabel>([
      ["tu-1", "grounded"],
      ["tu-2", "inferred"],
    ]);
    render(<MessageSegments segments={citeSegments} citationLabels={labels} />);
    // Adjacent citations are one chip (contract §8.1); each source's verdict is on its card.
    const markers = screen.getAllByTestId("citation-marker");
    expect(markers).toHaveLength(1);
    fireEvent.focus(markers[0]!);
    expect(
      screen.getAllByTestId("citation-card-check").map((e) => e.getAttribute("data-citation-label"))
    ).toEqual(["grounded", "inferred"]);
  });

  it("renders label-less markers when no map is supplied (flag off)", () => {
    render(<MessageSegments segments={citeSegments} />);
    for (const marker of screen.getAllByTestId("citation-marker")) {
      expect(marker.hasAttribute("data-citation-label")).toBe(false);
    }
  });

  it("renders a label PERSISTED on the segment with no live map (reload path — 1c.2)", () => {
    const hydrated: MessageSegment[] = [
      { type: "cite", toolUseId: "tu-1", sourceIds: ["s1"], claim: "x", label: "inferred" },
    ];
    render(<MessageSegments segments={hydrated} />);
    expect(screen.getByTestId("citation-marker").getAttribute("data-citation-label")).toBe(
      "inferred"
    );
  });

  it("prefers the persisted segment label over the live map", () => {
    const hydrated: MessageSegment[] = [
      { type: "cite", toolUseId: "tu-1", sourceIds: ["s1"], claim: "x", label: "grounded" },
    ];
    const staleMap = new Map<string, MoeCitationLabel>([["tu-1", "inferred"]]);
    render(<MessageSegments segments={hydrated} citationLabels={staleMap} />);
    expect(screen.getByTestId("citation-marker").getAttribute("data-citation-label")).toBe(
      "grounded"
    );
  });

  // FIXES 2026-08-09 (3c) — two SEPARATE cite segments carrying the identical
  // sourceIds set: the model calling `cite` twice in a row with the same
  // claim/ids. Collapse the second one; a pure render change, no data change.
  it("collapses a cite segment carrying the same sourceIds as the one immediately before it", () => {
    const dupe: MessageSegment[] = [
      { type: "cite", toolUseId: "tu-a", sourceIds: ["s1"], claim: "same claim" },
      { type: "cite", toolUseId: "tu-b", sourceIds: ["s1"], claim: "same claim" },
    ];
    render(<MessageSegments segments={dupe} />);
    expect(screen.getAllByTestId("citation-marker")).toHaveLength(1);
  });

  it("groups two adjacent cite segments with different sources into one chip with the count", () => {
    const distinct: MessageSegment[] = [
      { type: "cite", toolUseId: "tu-a", sourceIds: ["s1"], claim: "claim a" },
      { type: "cite", toolUseId: "tu-b", sourceIds: ["s2"], claim: "claim b" },
    ];
    render(<MessageSegments segments={distinct} />);
    const chips = screen.getAllByTestId("citation-marker");
    expect(chips).toHaveLength(1);
    expect(chips[0]!.textContent).toBe("[1 +1]");
    fireEvent.focus(chips[0]!);
    expect(screen.getAllByTestId("citation-card-claim").map((e) => e.textContent)).toEqual([
      "\u201cclaim a\u201d",
      "\u201cclaim b\u201d",
    ]);
  });

  it("groups the cites at the end of a paragraph into one chip inside it", () => {
    const trailing: MessageSegment[] = [
      { type: "text", text: "Pods are 22% of spending." },
      { type: "cite", toolUseId: "tu-a", sourceIds: ["s1"], claim: "a" },
      { type: "cite", toolUseId: "tu-b", sourceIds: ["s2", "s3"], claim: "b" },
    ];
    render(<MessageSegments segments={trailing} />);
    const chips = screen.getAllByTestId("citation-marker");
    expect(chips).toHaveLength(1);
    expect(chips[0]!.textContent).toBe("[1 +2]");
    expect(chips[0]!.getAttribute("data-source-ids")).toBe("s1,s2,s3");
  });

  it("keeps two NON-adjacent cite segments with the same sourceIds (a text segment separates them)", () => {
    const separated: MessageSegment[] = [
      { type: "cite", toolUseId: "tu-a", sourceIds: ["s1"], claim: "first mention" },
      { type: "text", text: "More discussion. " },
      { type: "cite", toolUseId: "tu-b", sourceIds: ["s1"], claim: "second mention" },
    ];
    render(<MessageSegments segments={separated} />);
    expect(screen.getAllByTestId("citation-marker")).toHaveLength(2);
  });
});

describe("detectApplePlatform (Sprint M3-A / A4 — platform-aware send-mode glyph)", () => {
  it("returns false for undefined navigator (SSR-safe default)", () => {
    expect(detectApplePlatform(undefined)).toBe(false);
  });

  it("detects macOS via Client Hints userAgentData.platform", () => {
    expect(detectApplePlatform({ userAgentData: { platform: "macOS" } })).toBe(true);
  });

  it("detects macOS via the legacy navigator.platform string", () => {
    expect(detectApplePlatform({ platform: "MacIntel" })).toBe(true);
  });

  it("detects macOS via userAgent when platform is unavailable", () => {
    expect(
      detectApplePlatform({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
      })
    ).toBe(true);
  });

  it("detects iPad/iPhone as Apple platforms", () => {
    expect(detectApplePlatform({ platform: "iPhone" })).toBe(true);
    expect(detectApplePlatform({ platform: "iPad" })).toBe(true);
  });

  it("returns false for Windows", () => {
    expect(
      detectApplePlatform({
        platform: "Win32",
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      })
    ).toBe(false);
  });

  it("returns false for Linux", () => {
    expect(
      detectApplePlatform({
        platform: "Linux x86_64",
        userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36",
      })
    ).toBe(false);
  });
});

describe("classifyRunHydrationOutcome", () => {
  it("treats a 404 run_not_found as a recoverable reset-fresh (no error bubble)", () => {
    // This is the load-bearing case: the Sprint 37 auto-resume picks a
    // stale most-recent session id (common in the demo flow), the
    // detail fetch 404s, and `apiFetch` throws Error("run_not_found").
    // We must NOT surface a scary "something went wrong" bubble — we
    // drop the pointer and fall back to a fresh conversation.
    expect(classifyRunHydrationOutcome(new Error("run_not_found"))).toEqual({
      kind: "reset-fresh",
    });
  });

  it("surfaces a genuine failure (5xx / network) as show-error with the message", () => {
    expect(classifyRunHydrationOutcome(new Error("HTTP 500"))).toEqual({
      kind: "show-error",
      message: "HTTP 500",
    });
    expect(classifyRunHydrationOutcome(new Error("Failed to fetch"))).toEqual({
      kind: "show-error",
      message: "Failed to fetch",
    });
  });

  it("falls back to a generic message for non-Error throwables", () => {
    expect(classifyRunHydrationOutcome("weird string throw")).toEqual({
      kind: "show-error",
      message: "Failed to load conversation",
    });
    expect(classifyRunHydrationOutcome(undefined)).toEqual({
      kind: "show-error",
      message: "Failed to load conversation",
    });
  });
});

describe("MoePausedResume (#33)", () => {
  it("renders the calm Paused copy + Resume and Dismiss buttons", () => {
    render(<MoePausedResume onResume={() => {}} onDismiss={() => {}} />);
    const card = screen.getByTestId("moe-paused-resume");
    expect(card.textContent).toContain("Paused");
    expect(card.textContent).toContain("navigated away");
    expect(screen.getByTestId("moe-paused-resume-button")).toBeTruthy();
    expect(screen.getByTestId("moe-paused-dismiss")).toBeTruthy();
  });

  it("Resume fires onResume; Dismiss fires onDismiss", () => {
    const onResume = vi.fn();
    const onDismiss = vi.fn();
    render(<MoePausedResume onResume={onResume} onDismiss={onDismiss} />);

    fireEvent.click(screen.getByTestId("moe-paused-resume-button"));
    expect(onResume).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("moe-paused-dismiss"));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("disables Resume while a run is already streaming", () => {
    render(<MoePausedResume onResume={() => {}} onDismiss={() => {}} disabled />);
    const resume = screen.getByTestId("moe-paused-resume-button") as HTMLButtonElement;
    expect(resume.disabled).toBe(true);
  });

  // D9 — a run the analyst explicitly stopped must not claim "you navigated
  // away, or the connection dropped". `cancelled` swaps in the same
  // STOPPED_RUN_COPY the live cancel marker uses, keeping Resume/Dismiss.
  it("cancelled: shows the Stopped wording, not the interrupted copy, and keeps Resume", () => {
    render(<MoePausedResume onResume={() => {}} onDismiss={() => {}} cancelled />);
    const card = screen.getByTestId("moe-paused-resume");
    expect(card.textContent).toContain("Stopped by you.");
    expect(card.textContent).not.toContain("navigated away");
    expect(screen.getByTestId("moe-paused-resume-button")).toBeTruthy();
    expect(screen.getByTestId("moe-paused-dismiss")).toBeTruthy();
  });
});

/* ── Sprint 35E — usePendingScrollToMessage hook ─────────────────── */

/**
 * Test harness component: mounts the hook with the given props and
 * renders synthetic message rows so the hook's DOM query has
 * something to find. The hook itself doesn't render anything; the
 * <div data-msg-seq=N> children stand in for the real chat messages.
 */
function ScrollHarness({
  hint,
  currentRunId,
  clearHint,
  onDeletedRun,
  seqs,
}: {
  hint: { runId: string; sequenceNum: number } | null;
  currentRunId: string | null;
  clearHint: () => void;
  onDeletedRun: () => void;
  seqs: number[];
}) {
  usePendingScrollToMessage({
    pendingScrollToMessage: hint,
    currentRunId,
    clearHint,
    onDeletedRun,
  });
  return (
    <div>
      {seqs.map((n) => (
        <div key={n} data-msg-seq={n} data-testid={`msg-${n}`}>
          message {n}
        </div>
      ))}
    </div>
  );
}

describe("usePendingScrollToMessage (Sprint 35E)", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({ pendingScrollToMessage: null });
    useSessionsStore.setState({ currentRunId: null });
    // jsdom doesn't implement scrollIntoView; install a spyable stub.
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("scrolls + flashes the matching message after the run id matches and the 200ms timer fires", () => {
    vi.useFakeTimers();
    const clearHint = vi.fn();
    const onDeletedRun = vi.fn();

    render(
      <ScrollHarness
        hint={{ runId: "run-A", sequenceNum: 5 }}
        currentRunId="run-A"
        clearHint={clearHint}
        onDeletedRun={onDeletedRun}
        seqs={[3, 4, 5, 6]}
      />
    );

    const target = screen.getByTestId("msg-5");
    const scrollSpy = target.scrollIntoView as unknown as ReturnType<typeof vi.fn>;

    // Before the 200ms timer, nothing has happened yet.
    expect(scrollSpy).not.toHaveBeenCalled();
    expect(target.classList.contains("bg-accent-amber/20")).toBe(false);

    // Advance past the 200ms commit-deferment.
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(scrollSpy).toHaveBeenCalledTimes(1);
    expect(target.classList.contains("bg-accent-amber/20")).toBe(true);
    expect(target.classList.contains("transition-colors")).toBe(true);
    expect(clearHint).toHaveBeenCalledTimes(1);
    expect(onDeletedRun).not.toHaveBeenCalled();

    // After 1.5s the highlight class drops; the transition class is
    // held for one more second so the fade-out actually plays.
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(target.classList.contains("bg-accent-amber/20")).toBe(false);
    expect(target.classList.contains("transition-colors")).toBe(true);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(target.classList.contains("transition-colors")).toBe(false);

    vi.useRealTimers();
  });

  it("does NOT scroll while currentRunId still differs from the hint's runId", () => {
    vi.useFakeTimers();
    const clearHint = vi.fn();
    const onDeletedRun = vi.fn();

    render(
      <ScrollHarness
        hint={{ runId: "run-A", sequenceNum: 5 }}
        currentRunId="run-B"
        clearHint={clearHint}
        onDeletedRun={onDeletedRun}
        seqs={[5]}
      />
    );

    const scrollSpy = screen.getByTestId("msg-5").scrollIntoView as unknown as ReturnType<
      typeof vi.fn
    >;

    // Even after the 200ms timer would have fired, no scroll because
    // the run id never matched.
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(scrollSpy).not.toHaveBeenCalled();
    expect(clearHint).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("clears the hint silently (no flash) when the run matches but the message isn't in the DOM", () => {
    vi.useFakeTimers();
    const clearHint = vi.fn();
    const onDeletedRun = vi.fn();

    render(
      <ScrollHarness
        hint={{ runId: "run-A", sequenceNum: 99 }} // not in seqs
        currentRunId="run-A"
        clearHint={clearHint}
        onDeletedRun={onDeletedRun}
        seqs={[1, 2, 3]}
      />
    );

    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(clearHint).toHaveBeenCalledTimes(1);
    // Pre-existing siblings should not have picked up the flash.
    expect(screen.getByTestId("msg-1").classList.contains("bg-accent-amber/20")).toBe(false);
    expect(onDeletedRun).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("fires onDeletedRun + clears the hint after 3s when currentRunId never matches the hint's runId", () => {
    vi.useFakeTimers();
    const clearHint = vi.fn();
    const onDeletedRun = vi.fn();

    // Seed the workspace store with the hint so the in-timer
    // re-read finds it (the hook re-reads the store inside the
    // failTimer to dodge stale closures).
    useWorkspaceStore.setState({ pendingScrollToMessage: { runId: "run-X", sequenceNum: 7 } });
    useSessionsStore.setState({ currentRunId: "run-Y" });

    render(
      <ScrollHarness
        hint={{ runId: "run-X", sequenceNum: 7 }}
        currentRunId="run-Y"
        clearHint={clearHint}
        onDeletedRun={onDeletedRun}
        seqs={[]}
      />
    );

    // Before 3s, nothing happens.
    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(onDeletedRun).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(2);
    });
    expect(onDeletedRun).toHaveBeenCalledTimes(1);
    expect(clearHint).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("does NOT fire the deleted-run fallback if the scroll effect already consumed the hint", () => {
    vi.useFakeTimers();
    const clearHint = vi.fn(() => {
      // Mirror the production wiring: clearing the hint flips the
      // store-side slot to null so the fail-timer's re-read finds null.
      useWorkspaceStore.setState({ pendingScrollToMessage: null });
    });
    const onDeletedRun = vi.fn();

    useWorkspaceStore.setState({ pendingScrollToMessage: { runId: "run-A", sequenceNum: 5 } });
    useSessionsStore.setState({ currentRunId: "run-A" });

    render(
      <ScrollHarness
        hint={{ runId: "run-A", sequenceNum: 5 }}
        currentRunId="run-A"
        clearHint={clearHint}
        onDeletedRun={onDeletedRun}
        seqs={[5]}
      />
    );

    // 200ms — scroll effect fires, clearHint flips the store slot.
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(clearHint).toHaveBeenCalledTimes(1);

    // 3s — fail-timer fires but sees stillPending=null and bails.
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(onDeletedRun).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

// ── Sprint 36 polish — drag-drop filter helper ─────────────────────
//
// `filterImageFiles` is the only new symbol added by Sprint 36 polish.
// It gates the drop-handler so non-image files (folders, text, etc.)
// don't reach `validateAttachmentFile` and toast spuriously. Per-file
// format + size validation downstream is the existing 36C
// `validateAttachmentFile` pipeline, exercised here as well so we
// confirm the drop pipeline contract end-to-end:
//   1. drop a fake image File → passes filter, passes validation.
//   2. drop a non-image File → filtered out before validation.
//   3. drop a too-large image → passes filter, rejected by validator.
//   4. drop > MOE_MAX_ATTACHMENTS files → filter passes them all
//      through; the COUNT cap is enforced inside `tryStageFiles` (not
//      tested here without mounting the component).
function makeFile(name: string, type: string, size = 1024): File {
  // Construct a real-ish File with a controlled byte length. Vitest
  // jsdom doesn't materialize the bytes, but `.size` is honored via
  // the constructor's content array length, so we pad accordingly.
  const blob = new Blob([new Uint8Array(size)], { type });
  return new File([blob], name, { type });
}

describe("filterImageFiles (Sprint 36 polish drag-drop helper)", () => {
  it("keeps only files whose MIME type starts with image/", () => {
    const files = [
      makeFile("a.png", "image/png"),
      makeFile("b.txt", "text/plain"),
      makeFile("c.jpg", "image/jpeg"),
      makeFile("d.pdf", "application/pdf"),
    ];
    const out = filterImageFiles(files);
    expect(out.map((f) => f.name)).toEqual(["a.png", "c.jpg"]);
  });

  it("returns an empty array when no image-typed entries are present", () => {
    const files = [makeFile("a.txt", "text/plain"), makeFile("b.bin", "")];
    expect(filterImageFiles(files)).toEqual([]);
  });

  it("accepts a FileList-like (Array.from-able) iterable", () => {
    // Real DataTransfer.files is a FileList — array-like, not an
    // Array. The helper uses Array.from internally; verify that path.
    const arr = [makeFile("only.gif", "image/gif")];
    const fakeFileList = {
      length: arr.length,
      item: (i: number) => arr[i] ?? null,
      0: arr[0],
      [Symbol.iterator]: function* () {
        for (const f of arr) yield f;
      },
    } as unknown as FileList;
    const out = filterImageFiles(fakeFileList);
    expect(out).toHaveLength(1);
    expect(out[0]!.name).toBe("only.gif");
  });

  it("a filtered image still has to clear validateAttachmentFile (oversized PNG rejected)", () => {
    const tooBig = makeFile("huge.png", "image/png", MOE_MAX_IMAGE_BYTES + 1);
    const filtered = filterImageFiles([tooBig]);
    expect(filtered).toHaveLength(1);
    // The drop handler stages via tryStageFiles → validateAttachmentFile.
    // Confirm the validator rejects this so the drop pipeline doesn't
    // bypass the size cap.
    expect(validateAttachmentFile(tooBig)).toMatch(/too large/i);
  });

  it("a filtered image with an unsupported MIME (image/svg+xml) is rejected by the validator", () => {
    // SVG IS an image MIME, so the filter passes it; the validator's
    // allowlist (PNG/JPEG/WebP/GIF) rejects it. Important: the user
    // wouldn't see a silent drop — they'd get the format toast.
    const svg = makeFile("logo.svg", "image/svg+xml");
    const filtered = filterImageFiles([svg]);
    expect(filtered).toHaveLength(1);
    expect(validateAttachmentFile(svg)).toMatch(/Unsupported image type/i);
  });

  it("dropping more than MOE_MAX_ATTACHMENTS images is the count-cap concern; filter is count-agnostic", () => {
    // The filter doesn't enforce the count cap — that's tryStageFiles'
    // job (it inspects the live attachedImages state). We just verify
    // the filter hands all images through so the cap can act on the
    // full set.
    const many = Array.from({ length: MOE_MAX_ATTACHMENTS + 2 }, (_, i) =>
      makeFile(`img-${i}.png`, "image/png")
    );
    expect(filterImageFiles(many)).toHaveLength(MOE_MAX_ATTACHMENTS + 2);
  });
});

/* ── PR-B3 — DirectToolRunStrip (run a connector from the composer) ── */

function makeStripConnector(
  partial: Partial<ConnectorSummary> & { id: string; name: string }
): ConnectorSummary {
  return {
    description: "",
    method: "GET",
    urlTemplate: "https://example.com",
    headersTemplate: {},
    bodyTemplate: null,
    authType: "none",
    authConfig: null,
    hasSecret: false,
    inputSchema: [],
    outputMapping: { type: "raw_text" },
    sendsDataExternallyAck: true,
    enabled: true,
    createdAt: "2026-06-08T00:00:00Z",
    updatedAt: "2026-06-08T00:00:00Z",
    ...partial,
  } as ConnectorSummary;
}

function setStripConnectors(testConnector: ReturnType<typeof vi.fn>) {
  useConnectorsMock.mockReturnValue({
    connectors: [],
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    createConnector: vi.fn(),
    updateConnector: vi.fn(),
    removeConnector: vi.fn(),
    testConnector,
  });
}

describe("DirectToolRunStrip", () => {
  beforeEach(() => {
    useConnectorsMock.mockReset();
  });

  const CONNECTOR_ID = "11111111-1111-4111-8111-111111111111";

  it("renders a labelled input per declared input and gates Run on required fields", () => {
    setStripConnectors(vi.fn());
    const connector = makeStripConnector({
      id: CONNECTOR_ID,
      name: "Weather API",
      inputSchema: [
        { name: "city", label: "City", description: "Which city", required: true },
        { name: "units", label: "Units", description: "", required: false },
      ],
    });
    render(<DirectToolRunStrip connector={connector} onDone={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByText("Run Weather API")).toBeTruthy();
    expect(screen.getByTestId("moe-tool-run-input-city")).toBeTruthy();
    expect(screen.getByTestId("moe-tool-run-input-units")).toBeTruthy();
    // Required-field gate: Run disabled until the required "city" is filled.
    const runBtn = screen.getByTestId("moe-tool-run-button") as HTMLButtonElement;
    expect(runBtn.disabled).toBe(true);
    fireEvent.change(screen.getByTestId("moe-tool-run-input-city"), {
      target: { value: "London" },
    });
    expect(runBtn.disabled).toBe(false);
  });

  it("on Run calls testConnector with the inputs and fires onDone with the readable tool-call", async () => {
    const testConnector = vi
      .fn()
      .mockResolvedValue({ ok: true, mappedText: "Sunny, 22C", output: "WRAPPED" });
    setStripConnectors(testConnector);
    const onDone = vi.fn();
    const connector = makeStripConnector({
      id: CONNECTOR_ID,
      name: "Weather API",
      inputSchema: [{ name: "city", label: "City", description: "", required: true }],
    });
    render(<DirectToolRunStrip connector={connector} onDone={onDone} onCancel={vi.fn()} />);

    fireEvent.change(screen.getByTestId("moe-tool-run-input-city"), {
      target: { value: "London" },
    });
    fireEvent.click(screen.getByTestId("moe-tool-run-button"));

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(testConnector).toHaveBeenCalledWith(CONNECTOR_ID, { city: "London" });
    const call = onDone.mock.calls[0]![0] as ChatToolCall;
    // The synthetic call MUST carry the connector tool name (so the card
    // resolves the connector) and the CLEAN mappedText as output.
    expect(call.name).toBe(connectorToolName(CONNECTOR_ID));
    expect(call.input).toEqual({ city: "London" });
    expect(call.output).toBe("Sunny, 22C");
    expect(typeof call.tool_use_id).toBe("string");
  });

  it("on a failed run shows the error inline and keeps the strip open (no onDone)", async () => {
    const testConnector = vi
      .fn()
      .mockResolvedValue({ ok: false, error: "egress_blocked", message: "Host not allowed" });
    setStripConnectors(testConnector);
    const onDone = vi.fn();
    const connector = makeStripConnector({
      id: CONNECTOR_ID,
      name: "Weather API",
      inputSchema: [{ name: "city", label: "City", description: "", required: true }],
    });
    render(<DirectToolRunStrip connector={connector} onDone={onDone} onCancel={vi.fn()} />);

    fireEvent.change(screen.getByTestId("moe-tool-run-input-city"), {
      target: { value: "London" },
    });
    fireEvent.click(screen.getByTestId("moe-tool-run-button"));

    await waitFor(() => expect(screen.getByTestId("moe-tool-run-error")).toBeTruthy());
    expect(screen.getByText("Host not allowed")).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    // Strip stays mounted so the analyst can retry / cancel.
    expect(screen.getByTestId("moe-tool-run-strip")).toBeTruthy();
  });

  it("Cancel (×) clears the strip via onCancel", () => {
    setStripConnectors(vi.fn());
    const onCancel = vi.fn();
    const connector = makeStripConnector({ id: CONNECTOR_ID, name: "Weather API" });
    render(<DirectToolRunStrip connector={connector} onDone={vi.fn()} onCancel={onCancel} />);
    fireEvent.click(screen.getByTestId("moe-tool-run-cancel"));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
