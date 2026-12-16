// @vitest-environment jsdom

/**
 * f-bn6: the Bench's model box offers the models the server's contract passes for that key (ContentKeyRow.models,
 * from GET /keys): Claude Sonnet 5.5 included when it is in the list, though no key uses it yet, and never a value
 * some key happens to hold that the list does not have.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ContentKeyRow } from "@simplesurface/shared";

vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(),
  apiDownloadDocument: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
}));

import { modelOptions } from "@/lib/moe-bench/value-field";
import { ContentEditor } from "../content-editor";

afterEach(cleanup);

const OFFERED = ["claude-sonnet-5.5", "deepseek-v4-pro", "gpt-6.1-sol", "kimi-k3"];

function modelRow(extra: Partial<ContentKeyRow> = {}): ContentKeyRow {
  return {
    key: "model:research.casual",
    kind: "model",
    label: "Model for the research role, casual",
    value: "model",
    slots: [{ nodeId: "model.research", slotId: "model:research" }],
    default: "deepseek-v4-pro",
    live: null,
    liveHash: "h",
    liveVersion: 3,
    defaultDrift: false,
    models: OFFERED,
    ...extra,
  } as ContentKeyRow;
}

describe("modelOptions", () => {
  it("is the row's list from the server, models no key uses yet included", () => {
    expect(modelOptions(modelRow())).toEqual(OFFERED);
  });

  it("does not add the key's own default, live or draft value when the server did not offer it", () => {
    const row = modelRow({
      default: "old-model",
      live: "gpt-image-1-mini",
      models: ["claude-sonnet-5.5"],
    });
    expect(modelOptions(row)).toEqual(["claude-sonnet-5.5"]);
  });

  it("is empty for a row with no list (not a model key)", () => {
    expect(modelOptions(modelRow({ models: undefined }))).toEqual([]);
  });
});

describe("a caller: the content editor's model box", () => {
  it("suggests exactly the row's models", () => {
    const { container } = render(
      <ContentEditor row={modelRow()} store={{ save: vi.fn(), discard: vi.fn() }} />
    );
    const input = screen.getByTestId("content-model") as HTMLInputElement;
    expect(input.value).toBe("deepseek-v4-pro");
    const list = container.querySelector(`datalist#${input.getAttribute("list")}`)!;
    expect([...list.querySelectorAll("option")].map((o) => o.value)).toEqual(OFFERED);
  });
});
