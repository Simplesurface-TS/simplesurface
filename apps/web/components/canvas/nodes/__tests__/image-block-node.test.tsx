// @vitest-environment jsdom

/**
 * Image block — Phase 2 render contract.
 *
 * Pins the BlockShell migration:
 *   - Cross-block frame conformance (BlockCard 1px parchment + 4px
 *     radius + no shadow).
 *   - Selection via the shared `block-selected` utility.
 *   - Caption rendered in the new meta-row register.
 *   - P0.1: click on the <img> does NOT trigger any focus / modal.
 *   - The Expand slot focuses the block on the canvas (post-39E).
 *   - Image surface is `nodrag nopan` so the Grip is the only drag.
 *   - Alt-text edit pencil opens an inline editor.
 *   - Fallback panel does NOT expose the GCS path string.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ImageBlockData, CanvasBlock } from "@simplesurface/shared";
import { useCanvasStore } from "@/lib/canvas-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

vi.mock("@xyflow/react", () => ({
  Handle: () => null,
  Position: { Top: "top", Bottom: "bottom", Left: "left", Right: "right" },
  NodeResizer: () => null,
}));

vi.mock("@/lib/use-authed-image-url", () => ({
  useAuthedImageUrl: (srcUrl: string | null) => ({
    url: srcUrl,
    loading: false,
    error: null,
  }),
}));

import { ImageBlockNode } from "../image-block-node";

const NOW = new Date().toISOString();

function seedBlock(id: string, blockData: ImageBlockData) {
  const block: CanvasBlock = {
    id,
    type: "image",
    x: 0,
    y: 0,
    width: 320,
    height: 240,
    data: blockData,
    tags: [],
    locked: false,
    createdAt: NOW,
    updatedAt: NOW,
  };
  useCanvasStore.setState({
    workspaceId: "ws-test",
    blocks: [block],
    connections: [],
    viewport: { zoom: 1, panX: 0, panY: 0 },
    version: 0,
    isDirty: false,
    isSaving: false,
    lastSavedAt: null,
    saveError: null,
    blockCount: 1,
    pendingFocusBlockId: null,
  });
}

beforeEach(() => {
  useWorkspaceStore.setState({
    moePanelOpen: false,
    stagedMoePrompt: null,
    activeContext: null,
    pendingMoeAttachment: null,
  });
});

afterEach(() => cleanup());

function renderImageV2(
  blockData: ImageBlockData,
  opts?: { selected?: boolean; locked?: boolean; signedUrl?: string }
) {
  seedBlock("img-1", blockData);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const props: any = {
    id: "img-1",
    selected: opts?.selected ?? false,
    data: {
      blockData,
      tags: [],
      locked: opts?.locked ?? false,
      width: 320,
      height: 240,
      signedUrl: opts?.signedUrl,
    },
  };
  return render(<ImageBlockNode {...props} />);
}

describe("ImageBlockNode — frame conformance", () => {
  it("uses the shared <BlockCard> wrapper (no rounded-md, no shadow)", () => {
    renderImageV2({
      type: "image",
      source: "user-upload",
      imageId: "11111111-2222-3333-4444-555555555555",
      gcsPath: "images/ws/abc.png",
      widthPx: 320,
      heightPx: 240,
    });
    const card = screen.getByTestId("image-block-node");
    expect(card.className).toContain("block-card");
    expect(card.style.boxShadow).toBe("none");
    expect(card.style.borderRadius).toBe("var(--radius-md)");
  });

  it("applies block-selected class when selected", () => {
    renderImageV2(
      {
        type: "image",
        source: "user-upload",
        imageId: "11111111-2222-3333-4444-555555555555",
        gcsPath: "images/ws/abc.png",
        widthPx: 320,
        heightPx: 240,
      },
      { selected: true }
    );
    expect(screen.getByTestId("image-block-node").className).toContain("block-selected");
  });

  it("the BlockCard body is nodrag nopan (Grip is the only drag handle)", () => {
    renderImageV2({
      type: "image",
      source: "user-upload",
      imageId: "11111111-2222-3333-4444-555555555555",
      gcsPath: "images/ws/abc.png",
      widthPx: 320,
      heightPx: 240,
    });
    const card = screen.getByTestId("image-block-node");
    expect(card.className).toContain("nodrag");
    expect(card.className).toContain("nopan");
  });
});

describe("ImageBlockNode — fallback panel hides GCS path", () => {
  it("does not render the gcsPath in the fallback panel", () => {
    renderImageV2({
      type: "image",
      source: "pdf-extract",
      gcsPath: "extractions/ws/page-3-extra-secret.png",
      widthPx: 200,
      heightPx: 200,
    });
    const fallback = screen.getByTestId("image-block-fallback");
    expect(fallback.textContent).not.toContain("extractions/ws/");
    expect(fallback.textContent).not.toContain("page-3-extra-secret");
  });
});

describe("ImageBlockNode — P0.1 click does NOT focus the block", () => {
  it("clicking the <img> does not queue a canvas focus", () => {
    renderImageV2({
      type: "image",
      source: "user-upload",
      imageId: "11111111-2222-3333-4444-555555555555",
      gcsPath: "images/ws/abc.png",
      widthPx: 320,
      heightPx: 240,
    });
    expect(useCanvasStore.getState().pendingFocusBlockId).toBeNull();
    fireEvent.click(screen.getByTestId("image-block-img"));
    expect(useCanvasStore.getState().pendingFocusBlockId).toBeNull();
  });

  it("clicking the Expand button queues focusBlock on the canvas store", () => {
    renderImageV2({
      type: "image",
      source: "user-upload",
      imageId: "11111111-2222-3333-4444-555555555555",
      gcsPath: "images/ws/abc.png",
      widthPx: 320,
      heightPx: 240,
    });
    expect(useCanvasStore.getState().pendingFocusBlockId).toBeNull();
    fireEvent.click(screen.getByTestId("block-shell-slot-expand"));
    expect(useCanvasStore.getState().pendingFocusBlockId).toBe("img-1");
  });
});

describe("ImageBlockNode — Ask Moe wires image attach intent", () => {
  it("clicking Ask Moe opens the panel with block context for the image", async () => {
    renderImageV2({
      type: "image",
      source: "user-upload",
      imageId: "11111111-2222-3333-4444-555555555555",
      gcsPath: "images/ws/abc.png",
      widthPx: 320,
      heightPx: 240,
      alt: "Test alt",
    });
    fireEvent.click(screen.getByTestId("block-shell-slot-moe"));
    // The base Moe-open path runs synchronously; the image-bytes
    // fetch happens async and may fail in jsdom (no fetch impl for
    // /api/images), but the panel-open + activeContext side effect
    // is synchronous and we can assert that part.
    const ws = useWorkspaceStore.getState();
    expect(ws.moePanelOpen).toBe(true);
    expect(ws.activeContext?.blockId).toBe("img-1");
    expect(ws.activeContext?.label).toContain("Image");
  });
});

describe("ImageBlockNode — caption", () => {
  it("renders the caption with the new meta-row class", () => {
    renderImageV2({
      type: "image",
      source: "user-upload",
      imageId: "11111111-2222-3333-4444-555555555555",
      gcsPath: "images/ws/abc.png",
      widthPx: 320,
      heightPx: 240,
      caption: "Page 3 · acme-10k.pdf",
    });
    const cap = screen.getByTestId("image-block-caption");
    expect(cap.textContent).toBe("Page 3 · acme-10k.pdf");
    expect(cap.className).toContain("text-block-meta");
  });
});

describe("ImageBlockNode — caption editor (via shell edit slot)", () => {
  it("clicking the BlockShell edit slot opens the caption editor", () => {
    renderImageV2({
      type: "image",
      source: "user-upload",
      imageId: "11111111-2222-3333-4444-555555555555",
      gcsPath: "images/ws/abc.png",
      widthPx: 320,
      heightPx: 240,
      alt: "Test alt",
    });
    expect(screen.queryByTestId("image-block-caption-editor")).toBeNull();
    const pencil = screen.getByTestId("block-shell-slot-edit");
    expect(pencil.getAttribute("aria-label") ?? pencil.getAttribute("title")).toBe("Edit caption");
    fireEvent.click(pencil);
    expect(screen.getByTestId("image-block-caption-editor")).toBeTruthy();
    expect(screen.getByLabelText("Caption")).toBeTruthy();
  });

  // Live, 17 Nov — the pencil edited the hidden alt text only, so nothing on screen changed.
  const saved = () =>
    useCanvasStore.getState().blocks.find((b) => b.id === "img-1")!.data as ImageBlockData;
  const typeCaption = (text: string) => {
    fireEvent.click(screen.getByTestId("block-shell-slot-edit"));
    const input = screen.getByLabelText("Caption");
    fireEvent.change(input, { target: { value: text } });
    fireEvent.keyDown(input, { key: "Enter" });
  };

  it("saving sets the caption shown under the picture, and the alt text follows it when nothing set it", () => {
    renderImageV2({
      type: "image",
      source: "user-upload",
      imageId: "11111111-2222-3333-4444-555555555555",
      gcsPath: "images/ws/abc.png",
      widthPx: 320,
      heightPx: 240,
    });
    typeCaption("  Revenue by region, Q3  ");
    expect(saved().caption).toBe("Revenue by region, Q3");
    expect(saved().alt).toBe("Revenue by region, Q3");
  });

  it("keeps alt text something else set, and an empty caption removes the caption", () => {
    renderImageV2({
      type: "image",
      source: "user-upload",
      imageId: "11111111-2222-3333-4444-555555555555",
      gcsPath: "images/ws/abc.png",
      widthPx: 320,
      heightPx: 240,
      alt: "Bar chart of revenue",
      caption: "Old",
    });
    typeCaption("New caption");
    expect(saved()).toMatchObject({ caption: "New caption", alt: "Bar chart of revenue" });
    typeCaption("");
    expect(saved().caption).toBeUndefined();
  });

  it("locked blocks render the edit slot as disabled", () => {
    renderImageV2(
      {
        type: "image",
        source: "user-upload",
        imageId: "11111111-2222-3333-4444-555555555555",
        gcsPath: "images/ws/abc.png",
        widthPx: 320,
        heightPx: 240,
      },
      { locked: true }
    );
    const editBtn = screen.getByTestId("block-shell-slot-edit") as HTMLButtonElement;
    expect(editBtn.disabled).toBe(true);
  });
});

describe("ImageBlockNode — Sprint 39A aiProvenance", () => {
  const PROV: ImageBlockData["aiProvenance"] = {
    skillRunId: "11111111-2222-3333-4444-555555555555",
    skillName: "market-sizing",
    title: "TAM by segment",
    costUsd: 0.06,
    durationMs: 1500,
    modelId: "claude-sonnet-4-6",
    completedAt: "2026-05-08T12:00:00.000Z",
  };

  it("wraps the inline preview in <AIProvenanceShell> when aiProvenance is present", () => {
    renderImageV2({
      type: "image",
      source: "moe-generated",
      imageId: "11111111-2222-3333-4444-555555555555",
      gcsPath: "images/ws/abc.png",
      widthPx: 320,
      heightPx: 240,
      aiProvenance: PROV,
    });
    expect(screen.getByTestId("ai-provenance-shell")).toBeTruthy();
    expect(screen.getByTestId("ai-provenance-title").textContent).toBe("TAM by segment");
    const shell = screen.getByTestId("ai-provenance-shell");
    expect(shell.contains(screen.getByTestId("image-block-node"))).toBe(true);
  });

  it("renders without a shell when aiProvenance is absent (V1 path unchanged)", () => {
    renderImageV2({
      type: "image",
      source: "user-upload",
      imageId: "11111111-2222-3333-4444-555555555555",
      gcsPath: "images/ws/abc.png",
      widthPx: 320,
      heightPx: 240,
    });
    expect(screen.queryByTestId("ai-provenance-shell")).toBeNull();
    expect(screen.getByTestId("image-block-node")).toBeTruthy();
  });
});

describe("ImageBlockNode — a picture the analyst put on the canvas keeps its chat link", () => {
  const base = {
    type: "image" as const,
    source: "moe-generated" as const,
    imageId: "11111111-2222-3333-4444-555555555555",
    gcsPath: "images/ws/abc.png",
    widthPx: 320,
    heightPx: 240,
  };

  it("shows Find in chat and no Moe eyebrow when only chatLink is set", () => {
    renderImageV2({ ...base, chatLink: { runId: "run-1", sequenceNum: 4 } });
    expect(screen.getByTestId("ai-provenance-ask-moe").textContent).toBe("Find in chat");
    expect(screen.queryByText("Moe")).toBeNull();
  });

  it("keeps the Moe eyebrow on a picture Moe placed", () => {
    renderImageV2({ ...base, sessionId: "run-1", sourceMessageSequenceNum: 4 });
    expect(screen.getByTestId("ai-provenance-ask-moe")).toBeTruthy();
    expect(screen.getAllByText("Moe").length).toBeGreaterThan(0);
  });
});
