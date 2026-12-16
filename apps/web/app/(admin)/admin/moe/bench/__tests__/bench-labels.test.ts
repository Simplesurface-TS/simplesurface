import { describe, expect, it } from "vitest";
import { SLOT_COPY, slotWhere } from "../node-inspector";

describe("bench labels", () => {
  it("does not show a file path or an admin route", () => {
    const where = slotWhere({
      id: "prompt:x",
      kind: "prompt",
      fence: "content",
      label: "The prompt",
      path: "apps/api/src/moe-next/suggestions.ts",
      lines: [12, 40],
      anchor: "setting:suggestions.timeout_ms",
    });
    expect(where).not.toContain("apps/api");
    expect(where).not.toContain(".ts");
    expect(where).toContain("lines 12");
    expect(SLOT_COPY.handToAgentNeeds).not.toMatch(/POST|\/admin\//);
  });
});
