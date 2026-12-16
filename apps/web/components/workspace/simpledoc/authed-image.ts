import type { Extensions, NodeViewRenderer, NodeViewRendererProps } from "@tiptap/react";
import { fetchAuthedImageUrl, needsAuthedFetch } from "@/lib/use-authed-image-url";

/**
 * TR-6 — images in simple.docs. Uploaded images live behind the authenticated image proxy, which a plain `<img>` can't
 * reach (it can't send the Bearer token). This view fetches the bytes with the token and shows them from a `blob:`
 * URL. The document itself keeps the durable proxy URL, so the image shows after reload and in every tab.
 *
 * Live, 17 Nov — images "got stuck": a clicked image showed no sign of being selected and could not be resized, and an
 * image that failed to load showed nothing at all. Now:
 *  - a selected image has an outline (the editor marks it `ProseMirror-selectednode`; globals.css draws it), and is
 *    deleted with Backspace / Delete and moved by dragging it or by its block handle, like every other block;
 *  - where the person can edit, a selected image has a handle at its lower right corner that sets its width. The
 *    width is the node's `width` attribute (Tiptap Image's own, in CSS pixels; the height follows the picture), so it
 *    is saved, reloads and reaches collaborators like any other edit, and the Word export scales the picture by it;
 *  - an image that cannot be loaded says so, with a Retry button.
 */

/** The narrowest an image can be made. */
export const MIN_IMAGE_WIDTH = 80;

/** The width an image is drawn at: its stored width, a whole number of pixels, else none (its natural size). */
export function imageWidthOf(attrs: Record<string, unknown>): number | null {
  const w = Number(attrs.width);
  return Number.isFinite(w) && w > 0 ? Math.max(MIN_IMAGE_WIDTH, Math.round(w)) : null;
}

const authedImageView: NodeViewRenderer = ({ node, editor, getPos }) => {
  let current = node;
  const dom = document.createElement("div");
  dom.className = "simpledoc-image";
  dom.dataset.state = "loading";

  const img = document.createElement("img");
  img.draggable = false;
  dom.appendChild(img);

  const failed = document.createElement("div");
  failed.className = "simpledoc-image-failed";
  failed.setAttribute("role", "alert");
  failed.hidden = true;
  const failedText = document.createElement("span");
  failedText.textContent = "This image didn't load.";
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "simpledoc-image-retry";
  retry.textContent = "Retry";
  failed.append(failedText, retry);
  dom.appendChild(failed);

  const handle = document.createElement("span");
  handle.className = "simpledoc-image-resize";
  handle.setAttribute("role", "presentation");
  handle.title = "Drag to resize";
  dom.appendChild(handle);

  let shownSrc: string | null = null;
  let blobUrl: string | null = null;
  let controller: AbortController | null = null;

  const setState = (state: "loading" | "ready" | "error") => {
    dom.dataset.state = state;
    failed.hidden = state !== "error";
    img.hidden = state === "error";
  };

  const release = () => {
    controller?.abort();
    controller = null;
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = null;
  };

  img.addEventListener("load", () => setState("ready"));
  // An address the browser could not load (the authed fetch reports its own failures below).
  img.addEventListener("error", () => {
    if (img.getAttribute("src")) setState("error");
  });

  const load = (src: string) => {
    release();
    setState("loading");
    if (!needsAuthedFetch(src)) {
      img.removeAttribute("src");
      img.src = src;
      return;
    }
    img.removeAttribute("src");
    const request = new AbortController();
    controller = request;
    fetchAuthedImageUrl(src, request.signal)
      .then((url) => {
        if (request.signal.aborted) {
          URL.revokeObjectURL(url);
          return;
        }
        blobUrl = url;
        img.src = url;
      })
      .catch(() => {
        if (!request.signal.aborted) setState("error");
      });
  };

  retry.addEventListener("click", (e) => {
    e.preventDefault();
    if (shownSrc) load(shownSrc);
  });

  const applyWidth = (attrs: Record<string, unknown>) => {
    const w = imageWidthOf(attrs);
    dom.style.width = w ? `${w}px` : "";
  };

  const render = (next: NodeViewRendererProps["node"]) => {
    current = next;
    const src = typeof next.attrs.src === "string" ? next.attrs.src : "";
    img.alt = typeof next.attrs.alt === "string" ? next.attrs.alt : "";
    if (typeof next.attrs.title === "string") img.title = next.attrs.title;
    else img.removeAttribute("title");
    applyWidth(next.attrs);
    if (src === shownSrc) return;
    shownSrc = src;
    load(src);
  };

  // Resize: drag the corner handle; the width is written once, when the drag ends (one edit, one undo step).
  let drag: { startX: number; startWidth: number; maxWidth: number; pointerId: number } | null =
    null;
  const onPointerMove = (e: PointerEvent) => {
    if (!drag) return;
    const w = Math.min(
      drag.maxWidth,
      Math.max(MIN_IMAGE_WIDTH, drag.startWidth + (e.clientX - drag.startX))
    );
    dom.style.width = `${Math.round(w)}px`;
  };
  const endDrag = () => {
    if (!drag) return;
    const pointerId = drag.pointerId;
    drag = null;
    dom.classList.remove("is-resizing");
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", endDrag);
    window.removeEventListener("pointercancel", endDrag);
    try {
      handle.releasePointerCapture?.(pointerId);
    } catch {
      // Already released.
    }
    const width = Math.round(dom.getBoundingClientRect().width || parseFloat(dom.style.width));
    const pos = typeof getPos === "function" ? getPos() : undefined;
    // Rights can change mid-drag (a check-out ran out): then nothing is written and the old width comes back.
    if (pos === undefined || !editor.isEditable || !(width > 0)) {
      applyWidth(current.attrs);
      return;
    }
    if (imageWidthOf(current.attrs) === width) return;
    editor.chain().setNodeSelection(pos).updateAttributes("image", { width, height: null }).run();
  };
  handle.addEventListener("pointerdown", (e) => {
    if (!editor.isEditable || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const column = editor.view.dom.clientWidth || Number.POSITIVE_INFINITY;
    drag = {
      startX: e.clientX,
      startWidth: dom.getBoundingClientRect().width,
      maxWidth: column,
      pointerId: e.pointerId,
    };
    dom.classList.add("is-resizing");
    try {
      handle.setPointerCapture?.(e.pointerId);
    } catch {
      // Not every environment supports capture; the window listeners below do the work.
    }
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
  });

  render(node);
  return {
    dom,
    update: (next) => {
      if (next.type !== current.type) return false;
      render(next);
      return true;
    },
    // The Retry button and the resize handle are the view's own; the editor leaves their events alone.
    stopEvent: (event) => {
      const target = event.target;
      return target instanceof Node && (failed.contains(target) || handle.contains(target));
    },
    ignoreMutation: (mutation) => mutation.type !== "selection",
    destroy: () => {
      drag = null;
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
      release();
    },
  };
};

/** The editor's extensions with the image node drawn through the authenticated view. */
export function withAuthedImages(extensions: Extensions): Extensions {
  return extensions.map((extension) =>
    extension.name === "image"
      ? extension.extend({ addNodeView: () => authedImageView })
      : extension
  );
}
