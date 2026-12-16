// @vitest-environment jsdom

/**
 * Sprint 37A → Sprint 39E (B5+B6) — block-creation surface.
 *
 * History (preserved here for the curious; tests below assert the
 * current contract, not historical ones):
 *   - Pre-36B: 5 entries on a left-edge vertical pill.
 *   - 36B: Moe + Upload trimmed → 3 entries.
 *   - 37A: Image becomes the 4th entry, opens a hidden picker.
 *   - 39E: the always-visible vertical pill retires entirely. The
 *     new affordance is an "Add block" button at the canvas top-right
 *     that opens a DropdownMenu listing manual canvas primitives. The
 *     create-machinery (useCreateBlock + useCreateImageBlock) is
 *     unchanged, so the toast / store / coords behaviour is the same.
 *
 * What this file locks down:
 *   - The visible "Add" trigger renders with the right testid +
 *     aria-label and a "+ Add" caption (so the user can see
 *     what the affordance does at a glance).
 *   - The legacy 4-button vertical pill is GONE — no four
 *     always-visible buttons inside the toolbar wrapper.
 *   - The dropdown keeps only the settled manual primitives visible:
 *     Text, Table, Image. Note and Code remain supported internally
 *     but are hidden from manual creation until their product role is
 *     clearer.
 *   - The hidden image input is still mounted (the Image dropdown
 *     item triggers it) and accepts PNG/JPEG/WebP.
 *   - No Moe affordance leaks back in.
 *   - 19 Nov 2026: the separate new-file / upload icons are gone; the
 *     one "Add" menu has a "Blocks" group (text, table, image) and a
 *     "Files" group (new simpledoc, deck, spreadsheet, upload), with
 *     sentence-case headings.
 *
 * The menu items have stable testids
 * (`canvas-add-block-{text,table,image}`,
 * `canvas-create-{document,ppt,excel,upload}`) which other test
 * surfaces (canvas-area integration tests, e2e) can locate.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "@simplesurface/ui";

// useCanvasStore: provide selector-shape store with a no-op addBlock
// + focusBlock + empty blocks array. The palette only reads these
// inside the create handler; render-time it doesn't touch the store.
type FakeCanvasState = {
  blocks: unknown[];
  addBlock: ReturnType<typeof vi.fn>;
  focusBlock: ReturnType<typeof vi.fn>;
};
const fakeCanvasStoreState: FakeCanvasState = {
  blocks: [],
  addBlock: vi.fn(),
  focusBlock: vi.fn(),
};
vi.mock("@/lib/canvas-store", () => ({
  useCanvasStore: Object.assign(
    (selector?: (s: FakeCanvasState) => unknown) =>
      selector ? selector(fakeCanvasStoreState) : fakeCanvasStoreState,
    {
      // Some store consumers call .getState(); the create handler
      // does to count existing blocks for the slug.
      getState: () => fakeCanvasStoreState,
    }
  ),
}));

// useCanvasHistory: hook returns takeSnapshot + undo/redo no-ops.
vi.mock("@/lib/use-canvas-history", () => ({
  useCanvasHistory: () => ({
    takeSnapshot: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
  }),
}));

// React Flow: stub the hook used for screenToFlowPosition. We don't
// exercise the create flow in these tests, so a simple identity
// function is enough.
vi.mock("@xyflow/react", () => ({
  useReactFlow: () => ({
    screenToFlowPosition: ({ x, y }: { x: number; y: number }) => ({ x, y }),
  }),
}));

// Toast lives in @simplesurface/ui; stub to a no-op so the create
// path doesn't try to reach into a real renderer.
vi.mock("@simplesurface/ui", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@simplesurface/ui");
  return { ...actual, toast: vi.fn() };
});

// Sprint 37A — apiUploadImage isn't exercised in these render tests
// (we only assert button structure + the hidden input shape), but
// the hook imports it at module scope, so vitest tries to resolve
// the real module. Stub to keep the test hermetic.
vi.mock("@/lib/api", () => ({
  apiUploadImage: vi.fn(),
  API_URL: "http://localhost:8080",
}));

const fakeDocumentStoreState = {
  docOrder: [] as string[],
  docsById: {} as Record<string, { title: string }>,
  createSimpleDoc: vi.fn(async (_title: string) => "doc-simple"),
  createDocument: vi.fn(async (_title: string) => "doc-word"),
  uploadFile: vi.fn(async (_file: File) => "doc-file"),
};

vi.mock("@/lib/document-store", () => ({
  useDocumentStore: {
    getState: () => fakeDocumentStoreState,
  },
}));

const fakeWorkspaceStoreState = {
  setDocPanelOpen: vi.fn(),
};

vi.mock("@/lib/workspace-store", () => ({
  useWorkspaceStore: (selector: (s: typeof fakeWorkspaceStoreState) => unknown) =>
    selector(fakeWorkspaceStoreState),
}));

vi.mock("@/lib/blank-file-generators", () => ({
  uniqueDefaultName: vi.fn((_existing: string[], base: string, ext: string) => `${base}${ext}`),
  createBlankPptxFile: vi.fn(async (fileName: string) => new File(["ppt"], fileName)),
  createBlankXlsxFile: vi.fn(async (fileName: string) => new File(["xlsx"], fileName)),
}));

import { createBlankPptxFile } from "@/lib/blank-file-generators";
import { FloatingPalette } from "../floating-palette";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  fakeCanvasStoreState.blocks = [];
  fakeDocumentStoreState.docOrder = [];
  fakeDocumentStoreState.docsById = {};
});

describe("FloatingPalette — Sprint 39E (B5+B6) Add block popover", () => {
  it("renders a single 'Add' trigger button at the top-right", () => {
    render(<FloatingPalette workspaceId="w1" workspaceName="Q4 plan" />);
    const trigger = screen.getByTestId("canvas-add-block-trigger");
    expect(trigger).toBeTruthy();
    expect(trigger.getAttribute("aria-label")).toBe("Add");
    // The visible caption tells the user what the affordance does.
    expect(trigger.textContent).toBe("Add");
  });

  it("does NOT render the legacy always-visible 4-button rail", () => {
    render(<FloatingPalette workspaceId="w1" workspaceName="Q4 plan" />);
    // Pre-39E: 4 individual <button> children inside the toolbar
    // wrapper, each with a primitive aria-label. The new shape is a
    // single trigger that opens a dropdown — only ONE button should
    // render unconditionally inside the toolbar.
    // The pre-39E aria-labels MUST NOT render as visible buttons in
    // the resting state. They live inside the dropdown's portaled
    // content, which isn't open here.
    expect(screen.queryByRole("button", { name: "Text block" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Table block" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Note" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Image block" })).toBeNull();
  });

  it("does NOT render a Moe button", () => {
    render(<FloatingPalette workspaceId="w1" workspaceName="Q4 plan" />);
    expect(screen.queryByLabelText(/^Open Moe$/)).toBeNull();
    expect(screen.queryByLabelText(/^Moe$/)).toBeNull();
  });

  it("renders the hidden image file input wired to PNG/JPEG/WebP", () => {
    const { container } = render(<FloatingPalette workspaceId="w1" workspaceName="Q4 plan" />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(input!.accept).toBe("image/png,image/jpeg,image/webp");
    expect(input!.tabIndex).toBe(-1);
    expect(input!.getAttribute("aria-hidden")).toBe("true");
  });

  it("does NOT render the retired new-file / upload icon buttons outside the menu", () => {
    render(<FloatingPalette workspaceId="w1" workspaceName="Q4 plan" />);
    // 19 Nov 2026: the icons under the trigger folded into the Add menu.
    // With the menu closed, the toolbar holds the one trigger only.
    const toolbar = screen.getByRole("toolbar", { name: "Canvas palette" });
    expect(toolbar.querySelectorAll("button")).toHaveLength(1);
    for (const kind of ["document", "word", "ppt", "excel", "upload"]) {
      expect(screen.queryByTestId(`canvas-create-${kind}`)).toBeNull();
    }
  });

  it("shows two groups, Blocks and Files, each item with its icon", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<FloatingPalette workspaceId="w1" workspaceName="Q4 plan" />);

    await user.click(screen.getByTestId("canvas-add-block-trigger"));
    const menu = await screen.findByRole("menu");

    const groups = within(menu).getAllByRole("group");
    expect(groups).toHaveLength(2);
    expect(groups[0]!.textContent).toMatch(/^Blocks/);
    expect(groups[1]!.textContent).toMatch(/^Files/);

    const blockLabels = within(groups[0]!)
      .getAllByRole("menuitem")
      .map((el) => el.getAttribute("aria-label"));
    expect(blockLabels).toEqual(["Text block", "Table block", "Image block"]);

    const fileItems = within(groups[1]!).getAllByRole("menuitem");
    expect(fileItems.map((el) => el.getAttribute("aria-label"))).toEqual([
      "New simpledoc",
      "New DOCX",
      "New deck",
      "New spreadsheet",
      "Upload files…",
    ]);
    for (const item of [...within(groups[0]!).getAllByRole("menuitem"), ...fileItems]) {
      expect(item.querySelector("svg")).not.toBeNull();
    }
  });

  it("writes the group headings in sentence case, never all caps or letter-spaced", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<FloatingPalette workspaceId="w1" workspaceName="Q4 plan" />);

    await user.click(screen.getByTestId("canvas-add-block-trigger"));
    const menu = await screen.findByRole("menu");
    for (const name of ["Blocks", "Files"]) {
      const heading = within(menu).getByText(name);
      expect(heading.className).not.toMatch(/\buppercase\b|\btracking-/);
    }
  });

  it("creates a simpledoc from the menu and opens the document panel", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<FloatingPalette workspaceId="w1" workspaceName="Q4 plan" />);

    await user.click(screen.getByTestId("canvas-add-block-trigger"));
    await user.click(await screen.findByTestId("canvas-create-document"));

    await waitFor(() => {
      expect(fakeDocumentStoreState.createSimpleDoc).toHaveBeenCalledWith("Untitled");
      expect(fakeWorkspaceStoreState.setDocPanelOpen).toHaveBeenCalledWith(true);
    });
    // The menu closes on choice.
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("creates a DOCX from the menu, as the retired icon did", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<FloatingPalette workspaceId="w1" workspaceName="Q4 plan" />);

    await user.click(screen.getByTestId("canvas-add-block-trigger"));
    await user.click(await screen.findByTestId("canvas-create-word"));

    await waitFor(() => {
      expect(fakeDocumentStoreState.createDocument).toHaveBeenCalledWith("Untitled");
      expect(fakeWorkspaceStoreState.setDocPanelOpen).toHaveBeenCalledWith(true);
    });
  });

  it("creates a blank deck and a blank spreadsheet through the upload path", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<FloatingPalette workspaceId="w1" workspaceName="Q4 plan" />);

    await user.click(screen.getByTestId("canvas-add-block-trigger"));
    await user.click(await screen.findByTestId("canvas-create-ppt"));
    await waitFor(() => expect(fakeDocumentStoreState.uploadFile).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Created Untitled Presentation.pptx"));

    await user.click(screen.getByTestId("canvas-add-block-trigger"));
    await user.click(await screen.findByTestId("canvas-create-excel"));

    await waitFor(() => {
      expect(fakeDocumentStoreState.uploadFile).toHaveBeenCalledTimes(2);
    });
    expect(createBlankPptxFile).toHaveBeenCalledWith("Untitled Presentation.pptx");
    expect(fakeDocumentStoreState.uploadFile.mock.calls[0]?.[0].name).toBe(
      "Untitled Presentation.pptx"
    );
    expect(fakeDocumentStoreState.uploadFile.mock.calls[1]?.[0].name).toBe(
      "Untitled Spreadsheet.xlsx"
    );
    expect(fakeWorkspaceStoreState.setDocPanelOpen).toHaveBeenCalledWith(true);
  });

  it("Upload files… opens the multi-file picker", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const { container } = render(<FloatingPalette workspaceId="w1" workspaceName="Q4 plan" />);
    const uploadInput = container.querySelectorAll('input[type="file"]')[1] as HTMLInputElement;
    expect(uploadInput.multiple).toBe(true);
    const clickSpy = vi.spyOn(uploadInput, "click");

    await user.click(screen.getByTestId("canvas-add-block-trigger"));
    await user.click(await screen.findByTestId("canvas-create-upload"));

    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it("in demo mode the trigger gates instead of opening the menu", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onDemoGate = vi.fn();
    render(<FloatingPalette workspaceId="w1" demoMode onDemoGate={onDemoGate} />);

    await user.click(screen.getByTestId("canvas-add-block-trigger"));

    expect(onDemoGate).toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("uploads up to 5 files from the quick upload shortcut and opens the document panel", async () => {
    const { container } = render(<FloatingPalette workspaceId="w1" workspaceName="Q4 plan" />);
    const inputs = container.querySelectorAll('input[type="file"]');
    const uploadInput = inputs[1] as HTMLInputElement;
    const files = Array.from({ length: 5 }, (_, index) => new File(["x"], `file-${index}.pdf`));

    fireEvent.change(uploadInput, { target: { files } });

    await waitFor(() => {
      expect(fakeDocumentStoreState.uploadFile).toHaveBeenCalledTimes(5);
      expect(fakeWorkspaceStoreState.setDocPanelOpen).toHaveBeenCalledWith(true);
    });
  });

  it("rejects more than 5 files from the quick upload shortcut", async () => {
    const { container } = render(<FloatingPalette workspaceId="w1" workspaceName="Q4 plan" />);
    const inputs = container.querySelectorAll('input[type="file"]');
    const uploadInput = inputs[1] as HTMLInputElement;
    const files = Array.from({ length: 6 }, (_, index) => new File(["x"], `file-${index}.pdf`));

    fireEvent.change(uploadInput, { target: { files } });

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith("You can upload up to 5 files at a time");
    });
    expect(fakeDocumentStoreState.uploadFile).not.toHaveBeenCalled();
  });

  it("lists only the settled manual block types in the dropdown", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<FloatingPalette workspaceId="w1" workspaceName="Q4 plan" />);

    await user.click(screen.getByTestId("canvas-add-block-trigger"));

    expect(await screen.findByTestId("canvas-add-block-text")).toBeTruthy();
    expect(await screen.findByTestId("canvas-add-block-table")).toBeTruthy();
    expect(await screen.findByTestId("canvas-add-block-image")).toBeTruthy();
    expect(screen.queryByTestId("canvas-add-block-note")).toBeNull();
    expect(screen.queryByTestId("canvas-add-block-code")).toBeNull();
  });

  it("creates a starter table from the dropdown", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<FloatingPalette workspaceId="w1" workspaceName="Q4 plan" />);

    await user.click(screen.getByTestId("canvas-add-block-trigger"));
    await user.click(await screen.findByTestId("canvas-add-block-table"));

    expect(fakeCanvasStoreState.addBlock).toHaveBeenCalledTimes(1);
    const block = fakeCanvasStoreState.addBlock.mock.calls[0]![0] as {
      id: string;
      type: string;
      width: number;
      height: number;
      data: { type: string; title?: string; rows?: unknown[] };
    };
    expect(block.type).toBe("table");
    expect(block.width).toBe(640);
    expect(block.height).toBe(280);
    expect(block.data.title).toBe("Table 1");
    expect(block.data.rows).toHaveLength(2);
    expect(fakeCanvasStoreState.focusBlock).toHaveBeenCalledWith(block.id);
  });
});
