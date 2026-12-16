import { describe, expect, it } from "vitest";
import { distinctWorkspaceLabels } from "./workspace-labels";

describe("distinctWorkspaceLabels (walk P9)", () => {
  it("leaves unique names alone and tells repeated ones apart by time, then by id", () => {
    const labels = distinctWorkspaceLabels([
      { id: "aaaa1", name: "Coffee", updatedAt: "2026-10-01T00:00:00Z" },
      {
        id: "bbbb1",
        name: "bench core 1",
        updatedAt: "2026-10-01T00:00:00Z",
        lastActivityAt: "2026-10-21T09:05:00Z",
      },
      {
        id: "cccc1",
        name: "bench core 1",
        updatedAt: "2026-10-01T00:00:00Z",
        lastActivityAt: "2026-10-20T09:05:00Z",
      },
      { id: "dddd1", name: "", updatedAt: "2026-10-02T00:00:00Z" },
      { id: "eeee1", name: "", updatedAt: "2026-10-02T00:00:00Z" },
    ]);
    expect(labels.get("aaaa1")).toBe("Coffee");
    expect(labels.get("bbbb1")).not.toBe(labels.get("cccc1"));
    expect(labels.get("bbbb1")).toMatch(/^bench core 1 · /);
    expect(labels.get("dddd1")).toMatch(/^Untitled · .* · dddd$/);
    expect(labels.get("eeee1")).toMatch(/· eeee$/);
    expect(new Set(labels.values()).size).toBe(5);
  });
});
