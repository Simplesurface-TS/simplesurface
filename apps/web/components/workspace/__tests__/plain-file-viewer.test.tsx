// @vitest-environment jsdom

/**
 * PlainFileViewer — the read-only view for CSV, TSV, JSON, text and markdown files.
 * Covers the right view per format, the 1,000-row cap, the 5 MB limit and the failure state.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

const downloadMock = vi.hoisted(() =>
  vi.fn<(workspaceId: string, docId: string) => Promise<ArrayBuffer>>()
);
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiDownloadDocument: downloadMock };
});

import { PlainFileViewer } from "../plain-file-viewer";
import { useDocumentStore } from "@/lib/document-store";

const MB = 1024 * 1024;

function bytes(text: string): ArrayBuffer {
  const u8 = new TextEncoder().encode(text);
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

function seed(title: string, extra: { sizeBytes?: number; mimeType?: string } = {}) {
  useDocumentStore.setState({
    docsById: {
      d1: {
        id: "d1",
        workspaceId: "ws-1",
        title,
        format: "other",
        mimeType: extra.mimeType ?? "",
        sizeBytes: extra.sizeBytes ?? 100,
        fileId: null,
        storagePath: null,
      } as never,
    },
  });
}

function open(title: string, text: string, extra?: { sizeBytes?: number; mimeType?: string }) {
  seed(title, extra);
  downloadMock.mockResolvedValue(bytes(text));
  return render(<PlainFileViewer fileId="d1" fileName={title} workspaceId="ws-1" />);
}

const bodyRows = (table: HTMLElement) => table.querySelectorAll("tbody tr");

beforeEach(() => {
  downloadMock.mockReset();
  useDocumentStore.setState({ docsById: {} });
});

afterEach(() => {
  cleanup();
});

describe("PlainFileViewer — CSV and TSV", () => {
  it("shows a table with the first row as the header and cells exactly as written", async () => {
    open(
      "Orbit price list.csv",
      'sku,name,price\n007,"Orbit, large","1,250.00"\n008,Orbit small,12.50\n'
    );
    const table = await screen.findByTestId("plain-file-table");

    expect(downloadMock).toHaveBeenCalledWith("ws-1", "d1");
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((h) => h.textContent)).toEqual(["sku", "name", "price"]);
    const rows = bodyRows(table);
    expect(rows).toHaveLength(2);
    expect(Array.from(rows[0]!.querySelectorAll("td")).map((c) => c.textContent)).toEqual([
      "007",
      "Orbit, large",
      "1,250.00",
    ]);
  });

  it("reads a TSV with tabs, not commas", async () => {
    open("rows.tsv", "name\tprice\nOrbit, large\t12.50\n");
    const table = await screen.findByTestId("plain-file-table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent)
    ).toEqual(["name", "price"]);
    expect(bodyRows(table)[0]!.querySelectorAll("td")[0]!.textContent).toBe("Orbit, large");
  });

  it("chooses the view from the MIME type when the name has no extension", async () => {
    open("Orbit prices", "a,b\n1,2\n", { mimeType: "text/csv" });
    expect(await screen.findByTestId("plain-file-table")).toBeTruthy();
  });

  it("scrolls sideways inside its own frame so a wide table never widens the page", async () => {
    const wide = Array.from({ length: 40 }, (_, i) => `col${i}`).join(",");
    open("wide.csv", `${wide}\n${wide}\n`);
    const table = await screen.findByTestId("plain-file-table");
    expect(table.parentElement!.className).toContain("overflow-auto");
  });

  it("pads short rows so every row has the full set of columns", async () => {
    open("ragged.csv", "a,b,c\n1\n1,2,3\n");
    const table = await screen.findByTestId("plain-file-table");
    expect(bodyRows(table)[0]!.querySelectorAll("td")).toHaveLength(3);
  });

  it("says so when the file has no rows", async () => {
    open("empty.csv", "\n\n");
    expect(await screen.findByText("This file is empty.")).toBeTruthy();
  });
});

describe("PlainFileViewer — row cap", () => {
  function rowsCsv(count: number) {
    return ["id,value", ...Array.from({ length: count }, (_, i) => `${i + 1},v${i + 1}`)].join(
      "\n"
    );
  }

  it("draws the first 1,000 rows and says how many there are", async () => {
    open("big.csv", rowsCsv(1200));
    const table = await screen.findByTestId("plain-file-table");
    expect(bodyRows(table)).toHaveLength(1000);
    expect(screen.getByTestId("plain-file-row-note").textContent).toBe(
      "Showing the first 1,000 of 1,200 rows."
    );
  });

  it("shows no note when everything fits", async () => {
    open("exact.csv", rowsCsv(1000));
    const table = await screen.findByTestId("plain-file-table");
    expect(bodyRows(table)).toHaveLength(1000);
    expect(screen.queryByTestId("plain-file-row-note")).toBeNull();
  });
});

describe("PlainFileViewer — JSON, text and markdown", () => {
  it("pretty-prints JSON in monospace", async () => {
    open("export.json", '{"price":1.10,"tags":["a","b"]}');
    const pre = await screen.findByTestId("plain-file-json");
    expect(pre.className).toContain("font-mono");
    expect(pre.textContent).toBe('{\n  "price": 1.10,\n  "tags": [\n    "a",\n    "b"\n  ]\n}');
  });

  it("shows the raw text when the JSON does not parse", async () => {
    open("broken.json", "{ not: json,");
    const pre = await screen.findByTestId("plain-file-json");
    expect(pre.textContent).toBe("{ not: json,");
  });

  it("shows plain text as monospace, wrapped", async () => {
    open("notes.txt", "line one\n  line two");
    const pre = await screen.findByTestId("plain-file-text");
    expect(pre.className).toContain("font-mono");
    expect(pre.className).toContain("whitespace-pre-wrap");
    expect(pre.textContent).toBe("line one\n  line two");
  });

  it("renders markdown with the app's markdown renderer", async () => {
    open("readme.md", "# Price notes\n\n- first\n- second\n\n| a | b |\n| - | - |\n| 1 | 2 |\n");
    const body = await screen.findByTestId("plain-file-markdown");
    expect(within(body).getByRole("heading", { name: "Price notes" })).toBeTruthy();
    expect(within(body).getAllByRole("listitem")).toHaveLength(2);
    expect(within(body).getByRole("table")).toBeTruthy();
  });
});

describe("PlainFileViewer — limits and errors", () => {
  it("does not load a file the workspace says is over 5 MB", async () => {
    seed("huge.csv", { sizeBytes: 6 * MB });
    render(<PlainFileViewer fileId="d1" fileName="huge.csv" workspaceId="ws-1" />);
    expect(await screen.findByText("This file is too big to preview here (6.0 MB).")).toBeTruthy();
    expect(downloadMock).not.toHaveBeenCalled();
  });

  it("checks the bytes it got when the stored size was unknown", async () => {
    seed("huge.txt", { sizeBytes: 0 });
    downloadMock.mockResolvedValue(new ArrayBuffer(5 * MB + 1));
    render(<PlainFileViewer fileId="d1" fileName="huge.txt" workspaceId="ws-1" />);
    expect(await screen.findByText("This file is too big to preview here (5.0 MB).")).toBeTruthy();
    expect(screen.queryByTestId("plain-file-text")).toBeNull();
  });

  it("opens a file of exactly 5 MB", async () => {
    seed("limit.txt", { sizeBytes: 5 * MB });
    downloadMock.mockResolvedValue(bytes("ok"));
    render(<PlainFileViewer fileId="d1" fileName="limit.txt" workspaceId="ws-1" />);
    expect((await screen.findByTestId("plain-file-text")).textContent).toBe("ok");
  });

  it("says it couldn't open the file when the download fails", async () => {
    seed("prices.csv");
    downloadMock.mockRejectedValue(new Error("HTTP 500"));
    render(<PlainFileViewer fileId="d1" fileName="prices.csv" workspaceId="ws-1" />);
    expect(await screen.findByText("Couldn't open this file.")).toBeTruthy();
    expect(screen.queryByTestId("plain-file-table")).toBeNull();
  });

  it("shows a quiet loading state while the file is coming", () => {
    seed("prices.csv");
    downloadMock.mockReturnValue(new Promise(() => {}));
    render(<PlainFileViewer fileId="d1" fileName="prices.csv" workspaceId="ws-1" />);
    expect(screen.getByText("Opening…")).toBeTruthy();
  });
});
