// @vitest-environment jsdom

/**
 * The shared simpledoc page (`/r/<token>` for a simpledoc): read-only, the document's own headings, tables, links and
 * the Sources list, with uploaded pictures read through the share (no sign-in).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/lib/api", () => ({ API_URL: "https://api.test" }));

import { SharedSimpleDoc } from "../shared-simpledoc";
import { publicImageJSON } from "../shared-simpledoc-images";

const IMG = "11111111-2222-4333-8444-555555555555";

const doc = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Market scan" }] },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Demand grew " },
        {
          type: "text",
          text: "[1]",
          marks: [{ type: "link", attrs: { href: "https://example.org/a" } }],
        },
      ],
    },
    { type: "image", attrs: { src: `https://api.elsewhere.test/api/images/${IMG}`, alt: "Plant" } },
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableHeader",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Year" }] }],
            },
          ],
        },
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              content: [{ type: "paragraph", content: [{ type: "text", text: "2026" }] }],
            },
          ],
        },
      ],
    },
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Sources" }] },
    {
      type: "orderedList",
      content: [
        {
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: "Example study",
                  marks: [{ type: "link", attrs: { href: "https://example.org/a" } }],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

afterEach(() => cleanup());

describe("publicImageJSON", () => {
  it("points our uploaded pictures at the share's picture route and leaves other pictures alone", () => {
    const out = publicImageJSON(
      {
        type: "doc",
        content: [
          { type: "image", attrs: { src: `/api/images/${IMG}` } },
          { type: "image", attrs: { src: "https://cdn.other.test/pic.png" } },
        ],
      },
      "tok/1",
      "https://api.test"
    );
    const content = out.content as Array<{ attrs: { src: string } }>;
    expect(content[0]!.attrs.src).toBe(`https://api.test/public/shares/tok%2F1/images/${IMG}`);
    expect(content[1]!.attrs.src).toBe("https://cdn.other.test/pic.png");
  });
});

describe("SharedSimpleDoc", () => {
  it("renders the document read-only, with its table, Sources and share-scoped pictures", async () => {
    render(<SharedSimpleDoc token="tok-1" json={doc} />);
    await waitFor(() => expect(screen.getByText("Market scan")).toBeTruthy());
    expect(screen.getByText("Sources")).toBeTruthy();
    expect(screen.getByText("2026")).toBeTruthy();
    expect(screen.getByText("Example study").closest("a")?.getAttribute("href")).toBe(
      "https://example.org/a"
    );
    const img = document.querySelector("img");
    expect(img?.getAttribute("src")).toBe(`https://api.test/public/shares/tok-1/images/${IMG}`);
    const prose = screen.getByTestId("shared-simpledoc-prose");
    expect(prose.getAttribute("contenteditable")).toBe("false");
  });

  it("draws a chart from its table, with no Edit control", async () => {
    class RO {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= RO;
    const cell = (t: string, head: boolean) => ({
      type: head ? "tableHeader" : "tableCell",
      content: [{ type: "paragraph", content: [{ type: "text", text: t }] }],
    });
    const rows = [
      ["Year", "Revenue"],
      ["2023", "$10M"],
      ["2024", "$20M"],
    ];
    const withChart = {
      type: "doc",
      content: [
        {
          type: "table",
          attrs: { tid: "t1" },
          content: rows.map((r, i) => ({
            type: "tableRow",
            content: r.map((c) => cell(c, i === 0)),
          })),
        },
        {
          type: "chart",
          attrs: {
            cid: "c1",
            tableId: "t1",
            kind: "bar",
            title: "Revenue",
            labelCol: 0,
            valueCols: [1],
          },
        },
      ],
    };
    render(<SharedSimpleDoc token="tok-1" json={withChart} />);
    await waitFor(() => expect(screen.getByTestId("simpledoc-chart")).toBeTruthy());
    expect(screen.queryByTestId("chart-error")).toBeNull();
    expect(screen.queryByTitle("Chart settings")).toBeNull();
  });

  it("a plain click on a source link opens it in a new tab", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    render(<SharedSimpleDoc token="tok-1" json={doc} />);
    await waitFor(() => expect(screen.getByText("Example study")).toBeTruthy());
    screen
      .getByText("Example study")
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(open).toHaveBeenCalledWith("https://example.org/a", "_blank", "noopener,noreferrer");
    open.mockRestore();
  });
});
