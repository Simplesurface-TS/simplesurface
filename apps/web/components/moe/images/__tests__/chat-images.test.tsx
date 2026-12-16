// @vitest-environment jsdom

/**
 * The pictures under an answer: a thumbnail that opens larger in our own dialog, a download, Put on canvas (H5), and
 * the canvas badge in the turn's receipt's words.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const authed = vi.hoisted(() => ({
  state: { url: "blob:picture-1", loading: false, error: null as Error | null },
  asked: [] as (string | null)[],
}));
vi.mock("@/lib/use-authed-image-url", () => ({
  useAuthedImageUrl: (src: string | null) => {
    authed.asked.push(src);
    return authed.state;
  },
}));

import { RECEIPT_PICTURE } from "@simplesurface/shared";
import { CHAT_IMAGE_COPY, ChatImages, imageFileName } from "../chat-images";
import { API_URL } from "@/lib/api";

const IMAGE = {
  imageId: "00000000-0000-4000-8000-0000000000a1",
  alt: "A lighthouse at dusk",
  widthPx: 1536,
  heightPx: 1024,
};

afterEach(() => {
  cleanup();
  authed.state = { url: "blob:picture-1", loading: false, error: null };
  authed.asked.length = 0;
});

describe("ChatImages", () => {
  it("shows a thumbnail read through the authed image proxy, with a download named after it", () => {
    render(<ChatImages images={[IMAGE]} />);
    expect(authed.asked[0]).toBe(`${API_URL}/api/images/${IMAGE.imageId}`);
    const img = screen.getByRole("img", { name: IMAGE.alt });
    expect(img.getAttribute("src")).toBe("blob:picture-1");
    const download = screen.getByTestId("moe-chat-image-download");
    expect(download.getAttribute("href")).toBe("blob:picture-1");
    expect(download.getAttribute("download")).toBe("a-lighthouse-at-dusk.png");
    expect(screen.queryByText(RECEIPT_PICTURE.on_canvas)).toBeNull();
    // A read-only view (no handler) offers no Put on canvas.
    expect(screen.queryByTestId("moe-chat-image-put-on-canvas")).toBeNull();
  });

  it("opens larger in a dialog on click", () => {
    render(<ChatImages images={[IMAGE]} />);
    fireEvent.click(screen.getByTestId("moe-chat-image-open"));
    const dialog = screen.getByTestId("moe-chat-image-dialog");
    expect(dialog.textContent).toContain(IMAGE.alt);
    expect(dialog.querySelector("img")?.getAttribute("src")).toBe("blob:picture-1");
  });

  it("says when the picture is on the canvas too, in the receipt's words", () => {
    render(<ChatImages images={[{ ...IMAGE, onCanvas: true }]} />);
    expect(screen.getByText(RECEIPT_PICTURE.on_canvas)).toBeTruthy();
    cleanup();
    render(
      <ChatImages
        images={[{ ...IMAGE, onCanvas: true }]}
        words={{ ...RECEIPT_PICTURE, on_canvas: "On your board as well" }}
      />
    );
    expect(screen.getByTestId("moe-chat-image-on-canvas").textContent).toBe(
      "On your board as well"
    );
  });

  it("puts the picture on the canvas from under it", () => {
    const put = vi.fn();
    render(<ChatImages images={[IMAGE]} onPutOnCanvas={put} />);
    const button = screen.getByTestId("moe-chat-image-put-on-canvas");
    expect(button.textContent).toBe(CHAT_IMAGE_COPY.putOnCanvas);
    fireEvent.click(button);
    expect(put).toHaveBeenCalledWith(IMAGE);
  });

  it("does not offer Put on canvas once the picture is on the canvas (flag or canvas blocks), keeping Download and the note", () => {
    const put = vi.fn();
    render(<ChatImages images={[{ ...IMAGE, onCanvas: true }]} onPutOnCanvas={put} />);
    expect(screen.queryByTestId("moe-chat-image-put-on-canvas")).toBeNull();
    expect(screen.getByTestId("moe-chat-image-download")).toBeTruthy();
    expect(screen.getByTestId("moe-chat-image-on-canvas")).toBeTruthy();
    cleanup();
    // After a reload the saved flag may be absent: the canvas's own blocks say it is placed.
    render(
      <ChatImages images={[IMAGE]} onPutOnCanvas={put} placedIds={new Set([IMAGE.imageId])} />
    );
    expect(screen.queryByTestId("moe-chat-image-put-on-canvas")).toBeNull();
    expect(screen.getByTestId("moe-chat-image-on-canvas")).toBeTruthy();
  });

  it("says plainly when the picture can't load, and offers nothing to open or download", () => {
    authed.state = { url: null as unknown as string, loading: false, error: new Error("HTTP 404") };
    render(<ChatImages images={[IMAGE]} />);
    expect(screen.getByText(CHAT_IMAGE_COPY.failed)).toBeTruthy();
    expect((screen.getByTestId("moe-chat-image-open") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId("moe-chat-image-download")).toBeNull();
  });

  it("renders nothing for no pictures", () => {
    const { container } = render(<ChatImages images={[]} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("imageFileName", () => {
  it("makes a short file name from the description", () => {
    expect(imageFileName("A lighthouse at dusk!")).toBe("a-lighthouse-at-dusk.png");
    expect(imageFileName("")).toBe("picture.png");
    expect(imageFileName("x".repeat(200))).toHaveLength(64);
  });
});
