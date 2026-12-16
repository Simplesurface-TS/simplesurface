import { describe, expect, it } from "vitest";
import { docToMarkdown } from "@simplesurface/simpledoc";
import { publicSimpleDocJSON } from "../simpledoc-share.js";

const link = (text: string, href: string) => ({
  type: "text",
  text,
  marks: [{ type: "link", attrs: { href } }],
});

describe("public simpledoc Sources", () => {
  it("prints a web source's URL and an uploaded file's name alone", () => {
    const stored = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Sources" }] },
        {
          type: "orderedList",
          attrs: { start: 1 },
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [
                    link("Web page", "https://one.com/a"),
                    { type: "text", text: " — https://one.com/a" },
                  ],
                },
              ],
            },
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [
                    link("Atlas.pdf", "document://11111111-1111-4111-8111-111111111111"),
                    { type: "text", text: " — document://11111111-1111-4111-8111-111111111111" },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const md = docToMarkdown(publicSimpleDocJSON(stored));
    expect(md).toContain("1. [Web page](https://one.com/a) — https://one.com/a");
    expect(md).toContain("2. Atlas.pdf");
    expect(md).not.toContain("document://");
  });
});
