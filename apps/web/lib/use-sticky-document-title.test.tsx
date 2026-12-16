// @vitest-environment jsdom

/** Walk bug 1 — the workspace name stays in the tab when the route's metadata title lands after the page. */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { useStickyDocumentTitle } from "./use-sticky-document-title";

function Page({ title, path }: { title: string | null; path: string }) {
  useStickyDocumentTitle(title, path);
  return null;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function streamMetadataTitle(text: string) {
  // What Next does on a hard load: the metadata <title> arrives in the head after the page has mounted.
  document.head.querySelectorAll("title").forEach((t) => t.remove());
  const el = document.createElement("title");
  el.textContent = text;
  document.head.appendChild(el);
}

beforeEach(() => {
  window.history.replaceState(null, "", "/workspace/w1");
  document.title = "Workspace · Simplesurface";
});
afterEach(() => {
  cleanup();
});

describe("useStickyDocumentTitle", () => {
  it("sets the name, and puts it back when the streamed metadata title replaces it", async () => {
    render(<Page title="Kerala capital · Simplesurface" path="/workspace/w1" />);
    expect(document.title).toBe("Kerala capital · Simplesurface");
    streamMetadataTitle("Workspace · Simplesurface");
    await flush();
    expect(document.title).toBe("Kerala capital · Simplesurface");
    // The title text itself being rewritten counts too.
    document.querySelector("title")!.textContent = "Workspace · Simplesurface";
    await flush();
    expect(document.title).toBe("Kerala capital · Simplesurface");
  });

  it("follows a rename", () => {
    const { rerender } = render(<Page title="Old · Simplesurface" path="/workspace/w1" />);
    rerender(<Page title="New · Simplesurface" path="/workspace/w1" />);
    expect(document.title).toBe("New · Simplesurface");
  });

  it("lets go once the page is gone or the URL has moved on", async () => {
    const { unmount } = render(<Page title="Coffee · Simplesurface" path="/workspace/w1" />);
    window.history.replaceState(null, "", "/dashboard");
    streamMetadataTitle("Home · Simplesurface");
    await flush();
    expect(document.title).toBe("Home · Simplesurface");
    unmount();
    window.history.replaceState(null, "", "/workspace/w1");
    streamMetadataTitle("Workspace · Simplesurface");
    await flush();
    expect(document.title).toBe("Workspace · Simplesurface");
  });

  it("does nothing until the name is known", () => {
    render(<Page title={null} path="/workspace/w1" />);
    expect(document.title).toBe("Workspace · Simplesurface");
  });
});
