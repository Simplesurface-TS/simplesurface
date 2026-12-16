// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/react";
import { common, createLowlight } from "lowlight";
import * as Y from "yjs";
import {
  addUploadPlaceholder,
  editorExtensions,
  findUploadPlaceholder,
  removeUploadPlaceholder,
} from "@simplesurface/simpledoc/client";
import { applyDocJSONToDoc, deriveSnapshot } from "@simplesurface/simpledoc";
import { API_URL } from "@/lib/api";

const fetchAuthedImageUrl = vi.fn();
vi.mock("@/lib/use-authed-image-url", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/use-authed-image-url")>();
  return { ...actual, fetchAuthedImageUrl: (...args: unknown[]) => fetchAuthedImageUrl(...args) };
});

import { withAuthedImages } from "../authed-image";

const lowlight = createLowlight(common);
// jsdom has no object URLs.
URL.revokeObjectURL = vi.fn();
let editor: Editor | null = null;

afterEach(() => {
  editor?.destroy();
  editor = null;
  fetchAuthedImageUrl.mockReset();
});

function mount(src: string, attrs: Record<string, unknown> = {}): Editor {
  const element = document.createElement("div");
  document.body.appendChild(element);
  editor = new Editor({
    element,
    extensions: withAuthedImages(editorExtensions({ lowlight })),
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Before." }] },
        { type: "image", attrs: { src, alt: "chart", ...attrs } },
        { type: "paragraph", content: [{ type: "text", text: "After." }] },
      ],
    },
  });
  return editor;
}

const frame = (ed: Editor) => ed.view.dom.querySelector(".simpledoc-image") as HTMLElement;
const imagePos = (ed: Editor) => {
  let at = -1;
  ed.state.doc.descendants((n, pos) => {
    if (n.type.name === "image") at = pos;
  });
  return at;
};
const imageAttrs = (ed: Editor) =>
  ed.getJSON().content?.find((n) => n.type === "image")?.attrs as Record<string, unknown>;

/** A pointer event with a position (jsdom has no PointerEvent). */
function pointer(type: string, target: EventTarget, clientX: number) {
  target.dispatchEvent(
    new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 })
  );
}

describe("simple.doc images (TR-6)", () => {
  it("shows a proxy image through the authenticated fetch and keeps the durable URL in the document", async () => {
    const src = `${API_URL}/api/images/img-1`;
    fetchAuthedImageUrl.mockResolvedValue("blob:shown");
    const ed = mount(src);

    await vi.waitFor(() =>
      expect(ed.view.dom.querySelector("img")?.getAttribute("src")).toBe("blob:shown")
    );
    expect(fetchAuthedImageUrl).toHaveBeenCalledWith(src, expect.any(AbortSignal));
    expect(imageAttrs(ed).src).toBe(src);
  });

  it("passes other URLs straight to the image", () => {
    const ed = mount("https://example.com/a.png");
    expect(ed.view.dom.querySelector("img")?.getAttribute("src")).toBe("https://example.com/a.png");
    expect(fetchAuthedImageUrl).not.toHaveBeenCalled();
  });
});

describe("simple.doc images — select, resize, retry (live, 17 Nov)", () => {
  it("a selected image is marked selected, so it shows its outline", () => {
    const ed = mount("https://example.com/a.png");
    ed.commands.setNodeSelection(imagePos(ed));
    expect(frame(ed).classList.contains("ProseMirror-selectednode")).toBe(true);
    ed.commands.setTextSelection(1);
    expect(frame(ed).classList.contains("ProseMirror-selectednode")).toBe(false);
  });

  it("dragging the corner stores the width on the image, as one edit", () => {
    const ed = mount("https://example.com/a.png");
    ed.commands.setNodeSelection(imagePos(ed));
    const handle = frame(ed).querySelector(".simpledoc-image-resize")!;

    pointer("pointerdown", handle, 100);
    pointer("pointermove", window, 420);
    expect(frame(ed).style.width).toBe("320px");
    // Nothing is written while dragging.
    expect(imageAttrs(ed).width ?? null).toBeNull();
    pointer("pointerup", window, 420);

    expect(imageAttrs(ed).width).toBe(320);
    expect(frame(ed).style.width).toBe("320px");
    // Still the selected block, so it can be resized again, deleted or moved.
    expect(ed.state.selection.from).toBe(imagePos(ed));
  });

  it("never goes narrower than the least width", () => {
    const ed = mount("https://example.com/a.png");
    const handle = frame(ed).querySelector(".simpledoc-image-resize")!;
    pointer("pointerdown", handle, 300);
    pointer("pointermove", window, 0);
    pointer("pointerup", window, 0);
    expect(imageAttrs(ed).width).toBe(80);
  });

  it("where the person cannot edit, the corner does nothing", () => {
    const ed = mount("https://example.com/a.png");
    ed.setEditable(false);
    const handle = frame(ed).querySelector(".simpledoc-image-resize")!;
    pointer("pointerdown", handle, 100);
    pointer("pointermove", window, 400);
    pointer("pointerup", window, 400);
    expect(imageAttrs(ed).width ?? null).toBeNull();
  });

  it("the stored width is drawn, and travels with the document (save, reload, a collaborator)", () => {
    const ed = mount("https://example.com/a.png", { width: 240 });
    expect(frame(ed).style.width).toBe("240px");

    // Through Yjs, as the collaboration server stores and sends it.
    const ydoc = new Y.Doc();
    applyDocJSONToDoc(ydoc, ed.getJSON() as never);
    const back = deriveSnapshot(Y.encodeStateAsUpdate(ydoc)).json as {
      content?: { type: string; attrs?: Record<string, unknown> }[];
    };
    expect(back.content?.find((n) => n.type === "image")?.attrs?.width).toBe(240);
  });

  it("an image that did not load says so, and Retry fetches it again", async () => {
    const src = `${API_URL}/api/images/img-2`;
    fetchAuthedImageUrl.mockRejectedValueOnce(new Error("503")).mockResolvedValueOnce("blob:ok");
    const ed = mount(src);

    await vi.waitFor(() => expect(frame(ed).dataset.state).toBe("error"));
    const failed = frame(ed).querySelector(".simpledoc-image-failed") as HTMLElement;
    expect(failed.hidden).toBe(false);
    expect(failed.textContent).toMatch(/didn't load/);

    (failed.querySelector("button") as HTMLButtonElement).click();
    await vi.waitFor(() =>
      expect(ed.view.dom.querySelector("img")?.getAttribute("src")).toBe("blob:ok")
    );
    expect(fetchAuthedImageUrl).toHaveBeenCalledTimes(2);
    expect(failed.hidden).toBe(true);
  });
});

describe("simple.doc images — the upload box (live, 17 Nov)", () => {
  it("shows where the image will go, in this browser only, and goes when taken away", () => {
    const ed = mount("https://example.com/a.png");
    const id = {};
    ed.view.dispatch(addUploadPlaceholder(ed.state.tr, id, "chart.png", 1));
    const box = ed.view.dom.querySelector(".simpledoc-image-uploading");
    expect(box?.textContent).toBe("Uploading chart.png…");
    // A decoration, not a node: nothing reaches the document (or a collaborator).
    expect(JSON.stringify(ed.getJSON())).not.toMatch(/Uploading/);

    // Its place follows edits made before it.
    ed.commands.insertContentAt(0, { type: "paragraph", content: [{ type: "text", text: "New" }] });
    expect(findUploadPlaceholder(ed.state, id)).toBe(1 + 5);

    ed.view.dispatch(removeUploadPlaceholder(ed.state.tr, id));
    expect(ed.view.dom.querySelector(".simpledoc-image-uploading")).toBeNull();
    expect(findUploadPlaceholder(ed.state, id)).toBeNull();
  });
});
