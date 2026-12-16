// @vitest-environment jsdom

/**
 * Reader-polish brief §1.1/§1.2/§1.5 — the regression that matters:
 * the "Download original" link used to live OUTSIDE this component as
 * a viewport-`fixed` element in the caller. It's a header action now
 * (a slot alongside Share/primaryAction), and no element anywhere in
 * this component may use `position: fixed`.
 */

import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("react-pdf", () => ({
  pdfjs: { GlobalWorkerOptions: {}, version: "test" },
  Document: MockDocument,
  Page: () => <div data-testid="mock-pdf-page" />,
}));

function MockDocument({
  children,
  onLoadSuccess,
}: {
  children?: React.ReactNode;
  onLoadSuccess?: (pdf: { numPages: number }) => void;
}) {
  useEffect(() => {
    onLoadSuccess?.({ numPages: 1 });
  }, [onLoadSuccess]);
  return <div data-testid="mock-pdf-document">{children}</div>;
}

import { DocumentReader } from "../document-reader";

/** No `position: fixed` utility class anywhere in the rendered tree. */
function hasFixedPositioning(container: HTMLElement): boolean {
  return Array.from(container.querySelectorAll("*")).some((el) => {
    const cls = el.getAttribute("class") ?? "";
    return /(^|\s)fixed(\s|$)/.test(cls);
  });
}

beforeEach(() => {
  global.fetch = vi.fn(async () => ({
    ok: true,
    arrayBuffer: async () => new ArrayBuffer(8),
  })) as unknown as typeof fetch;
  // jsdom doesn't implement these — the component calls them on every
  // (re)load. Typed on `URL` already (lib.dom.d.ts), so a plain
  // assignment is enough; jsdom just never provides a real one.
  URL.createObjectURL = vi.fn(() => "blob:mock");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const basePrimaryAction = { label: "Open", onClick: vi.fn() };

describe("DocumentReader — header action group (reader-polish §1.1/§1.2)", () => {
  it("renders the download link inside the reader header when a download prop is given", async () => {
    render(
      <DocumentReader
        title="Q3 Report.pdf"
        pdfUrl="https://example.com/rendition.pdf"
        primaryAction={basePrimaryAction}
        onShare={vi.fn()}
        download={{ href: "https://example.com/original.docx" }}
      />
    );
    await waitFor(() => expect(screen.getByTestId("reader-download-original")).toBeTruthy());
    const download = screen.getByTestId("reader-download-original");
    const header = screen.getByTestId("document-reader").querySelector("header");
    expect(header).toBeTruthy();
    expect(header?.contains(download)).toBe(true);
  });

  it("omits the download link entirely when no download prop is given", async () => {
    render(
      <DocumentReader
        title="Q3 Report.pdf"
        pdfUrl="https://example.com/rendition.pdf"
        primaryAction={basePrimaryAction}
        onShare={vi.fn()}
      />
    );
    await waitFor(() => expect(screen.getByTestId("reader-share-button")).toBeTruthy());
    expect(screen.queryByTestId("reader-download-original")).toBeNull();
  });

  it("no element in the reader uses position: fixed — the regression that matters", async () => {
    const { container } = render(
      <DocumentReader
        title="Q3 Report.pdf"
        pdfUrl="https://example.com/rendition.pdf"
        primaryAction={basePrimaryAction}
        onShare={vi.fn()}
        download={{ href: "https://example.com/original.docx" }}
        subline="You'll get your own copy"
      />
    );
    await waitFor(() => expect(screen.getByTestId("reader-download-original")).toBeTruthy());
    expect(hasFixedPositioning(container)).toBe(false);
  });

  it("renders Download, Share, and the primary CTA in one action group, with the subline on its own line", async () => {
    render(
      <DocumentReader
        title="Q3 Report.pdf"
        pdfUrl="https://example.com/rendition.pdf"
        primaryAction={basePrimaryAction}
        onShare={vi.fn()}
        download={{ href: "https://example.com/original.docx" }}
        subline="You'll get your own copy"
      />
    );
    await waitFor(() => expect(screen.getByTestId("reader-download-original")).toBeTruthy());
    const download = screen.getByTestId("reader-download-original");
    const share = screen.getByTestId("reader-share-button");
    const cta = screen.getByTestId("reader-primary-action");
    // Same immediate parent — one right-aligned action group, not
    // Download floating elsewhere.
    expect(download.parentElement).toBe(share.parentElement);
    expect(share.parentElement).toBe(cta.parentElement);
    const subline = screen.getByText("You'll get your own copy");
    // The subline is NOT inside the action group (it used to be nested
    // in the CTA's own flex-col) — it sits on its own line below.
    expect(cta.parentElement?.contains(subline)).toBe(false);
  });
});
