// @vitest-environment jsdom

/**
 * PDF snapshot persistence.
 *
 * Pre-fix, "Send to canvas" stored the snapshot as a transient blob
 * (`gcsPath: "snapshot:transient"` + an object URL), which vanished on
 * reload — the block then rendered "Loading image…" forever. The fix
 * uploads the bytes via the existing images/upload endpoint so the
 * block is a real `images` row rendered through the authed proxy and
 * survives a refresh.
 *
 * These tests pin: (1) the happy path uploads + spawns a persisted
 * image block (source=user-upload + imageId, no transient sentinel),
 * and (2) the no-workspace fallback keeps the pre-fix session-only
 * behavior rather than losing the capture.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";

const { uploadMock } = vi.hoisted(() => ({ uploadMock: vi.fn() }));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiUploadImage: uploadMock,
}));

import { PdfSnapshotPreview } from "../pdf-snapshot-preview";
import { useCanvasStore } from "@/lib/canvas-store";

beforeEach(() => {
  // jsdom doesn't implement the object-URL APIs the preview + transient
  // fallback use.
  global.URL.createObjectURL = vi.fn(() => "blob:test") as unknown as typeof URL.createObjectURL;
  global.URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL;
  uploadMock.mockReset();
  useCanvasStore.setState({ workspaceId: "ws-1", blocks: [] });
});

afterEach(() => cleanup());

function renderPreview() {
  const blob = new Blob(["x"], { type: "image/png" });
  const onDismiss = vi.fn();
  render(
    <PdfSnapshotPreview
      blob={blob}
      widthPx={400}
      heightPx={300}
      caption="Page 1 · deck.pdf"
      anchor={null}
      onDismiss={onDismiss}
    />
  );
  return { onDismiss };
}

describe("PdfSnapshotPreview — persistence", () => {
  it("uploads the snapshot and spawns a PERSISTED image block (source=user-upload + imageId)", async () => {
    uploadMock.mockResolvedValueOnce({
      imageId: "img-9",
      gcsPath: "images/ws-1/img-9.png",
      mimeType: "image/png",
      sizeBytes: 10,
      widthPx: 400,
      heightPx: 300,
    });

    const { onDismiss } = renderPreview();
    fireEvent.click(screen.getByTestId("pdf-snapshot-preview-confirm"));

    await waitFor(() => expect(onDismiss).toHaveBeenCalled());
    expect(uploadMock).toHaveBeenCalledWith("ws-1", expect.any(File));

    const blocks = useCanvasStore.getState().blocks;
    expect(blocks).toHaveLength(1);
    const data = blocks[0].data as {
      type: string;
      source?: string;
      imageId?: string;
      gcsPath: string;
    };
    expect(data.type).toBe("image");
    expect(data.source).toBe("user-upload");
    expect(data.imageId).toBe("img-9");
    expect(data.gcsPath).toBe("images/ws-1/img-9.png");
    // The durable fix: NOT the transient sentinel.
    expect(data.gcsPath).not.toBe("snapshot:transient");
  });

  it("falls back to a session-only block when there is no workspace context", async () => {
    useCanvasStore.setState({ workspaceId: null, blocks: [] });

    const { onDismiss } = renderPreview();
    fireEvent.click(screen.getByTestId("pdf-snapshot-preview-confirm"));

    await waitFor(() => expect(onDismiss).toHaveBeenCalled());
    expect(uploadMock).not.toHaveBeenCalled();

    const data = useCanvasStore.getState().blocks[0].data as { gcsPath: string };
    expect(data.gcsPath).toBe("snapshot:transient");
  });
});
