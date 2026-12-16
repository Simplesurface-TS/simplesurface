import { describe, expect, it } from "vitest";

import { remapTemplateJson } from "./workspace-template-clone.js";

describe("remapTemplateJson", () => {
  it("recursively remaps exact string references while preserving unrelated values", () => {
    const remapped = remapTemplateJson(
      {
        workspaceId: "source-ws",
        blocks: [
          {
            id: "block-1",
            documentId: "source-doc",
            sourceIds: ["source-source", "external-source"],
            nested: { imageId: "source-image" },
          },
        ],
        count: 3,
        enabled: true,
      },
      new Map([
        ["source-ws", "new-ws"],
        ["source-doc", "new-doc"],
        ["source-source", "new-source"],
        ["source-image", "new-image"],
      ])
    );

    expect(remapped).toEqual({
      workspaceId: "new-ws",
      blocks: [
        {
          id: "block-1",
          documentId: "new-doc",
          sourceIds: ["new-source", "external-source"],
          nested: { imageId: "new-image" },
        },
      ],
      count: 3,
      enabled: true,
    });
  });

  it("does not rewrite strings that merely contain an old id as a substring", () => {
    const remapped = remapTemplateJson(
      { url: "https://example.com/source-doc/details", exact: "source-doc" },
      new Map([["source-doc", "new-doc"]])
    );

    expect(remapped).toEqual({
      url: "https://example.com/source-doc/details",
      exact: "new-doc",
    });
  });
});
