// @vitest-environment jsdom

/**
 * Pictures placed by hand (23 Nov): Add on a slide with none, Replace and Remove on one that shows a picture; an upload
 * goes through the workspace's image upload, an image already in the workspace's files by its id; a file that is not a
 * PNG, JPG or WebP up to 10 MB is refused before anything is sent. The browser never sends a picture's bytes to the
 * deck route, only which picture goes where.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SLIDES_CHANGE_LINES_DEFAULT, type SimpleSlide } from "@simplesurface/shared";

const api = vi.hoisted(() => ({
  apiSlidePicture: vi.fn(),
  apiUploadImage: vi.fn(),
}));
vi.mock("@/lib/api-simpleslides", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-simpleslides")>()),
  apiSlidePicture: api.apiSlidePicture,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiUploadImage: api.apiUploadImage,
}));
const docs = vi.hoisted(() => ({
  docsById: {
    d1: {
      id: "d1",
      workspaceId: "ws-1",
      title: "Logo.png",
      format: "image",
      mimeType: "image/png",
    },
    d2: {
      id: "d2",
      workspaceId: "ws-2",
      title: "Other.png",
      format: "image",
      mimeType: "image/png",
    },
    d3: { id: "d3", workspaceId: "ws-1", title: "Notes", format: "docx", mimeType: "x" },
  },
}));
vi.mock("@/lib/document-store", () => ({
  useDocumentStore: (pick: (s: typeof docs) => unknown) => pick(docs),
}));

import { PictureBar } from "../picture-bar";

const t = (id: keyof typeof SLIDES_CHANGE_LINES_DEFAULT) => SLIDES_CHANGE_LINES_DEFAULT[id];
const page = (html: string): SimpleSlide => ({ id: "s_1", html, refs: [], charts: [] });

function mount(slide: SimpleSlide) {
  const onSaved = vi.fn();
  const onLine = vi.fn();
  render(
    <PictureBar
      documentId="doc-1"
      workspaceId="ws-1"
      slide={slide}
      version={() => 7}
      t={t as never}
      onSaved={onSaved}
      onLine={onLine}
      refusalText={() => ({ text: "refused" })}
    />
  );
  return { onSaved, onLine };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PictureBar", () => {
  it("Add from the workspace's files: only this workspace's images, placed by id at the version read", async () => {
    api.apiSlidePicture.mockResolvedValue({ version: 8, n: 3, line: "Picture added to slide 2." });
    const { onSaved, onLine } = mount(page("<p>Words</p>"));
    expect(screen.queryByTestId("simpleslides-picture-remove")).toBeNull();
    fireEvent.click(screen.getByTestId("simpleslides-picture-add"));
    const listed = screen.getAllByTestId("simpleslides-picture-doc").map((b) => b.textContent);
    expect(listed).toEqual(["Logo.png"]);
    fireEvent.click(screen.getAllByTestId("simpleslides-picture-doc")[0]!);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.apiSlidePicture).toHaveBeenCalledWith("doc-1", {
      slide: "s_1",
      from: { document: "d1" },
      version: 7,
    });
    expect(onLine).toHaveBeenLastCalledWith("Picture added to slide 2.");
  });

  it("Replace uploads through the image upload and names the slot; Remove sends no picture", async () => {
    api.apiUploadImage.mockResolvedValue({ imageId: "img-9" });
    api.apiSlidePicture.mockResolvedValue({ version: 8, n: 3, line: "ok" });
    mount(
      page('<figure class="ss-picture" data-picture="p_0000abcd" style="height:300px"></figure>')
    );
    fireEvent.click(screen.getByTestId("simpleslides-picture-replace"));
    const input = screen.getByTestId("simpleslides-picture-file") as HTMLInputElement;
    const f = new File([new Uint8Array([1, 2, 3])], "site.jpg", { type: "image/jpeg" });
    fireEvent.change(input, { target: { files: [f] } });
    await waitFor(() => expect(api.apiSlidePicture).toHaveBeenCalled());
    expect(api.apiUploadImage).toHaveBeenCalledWith("ws-1", f);
    expect(api.apiSlidePicture).toHaveBeenLastCalledWith("doc-1", {
      slide: "s_1",
      slot: "p_0000abcd",
      from: { image: "img-9" },
      version: 7,
    });
    fireEvent.click(screen.getByTestId("simpleslides-picture-remove"));
    await waitFor(() => expect(api.apiSlidePicture).toHaveBeenCalledTimes(2));
    expect(api.apiSlidePicture).toHaveBeenLastCalledWith("doc-1", {
      slide: "s_1",
      slot: "p_0000abcd",
      from: null,
      version: 7,
    });
  });

  it("refuses a file that is not a PNG, JPG or WebP before anything is sent", () => {
    const { onLine } = mount(page("<p>Words</p>"));
    const input = screen.getByTestId("simpleslides-picture-file") as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(["<svg/>"], "x.svg", { type: "image/svg+xml" })] },
    });
    expect(onLine).toHaveBeenCalledWith(SLIDES_CHANGE_LINES_DEFAULT.picture_bad);
    expect(api.apiUploadImage).not.toHaveBeenCalled();
    expect(api.apiSlidePicture).not.toHaveBeenCalled();
  });

  it("is not shown on the Sources slide", () => {
    mount({ ...page(""), end: "sources" });
    expect(screen.queryByTestId("simpleslides-picture-bar")).toBeNull();
  });
});
