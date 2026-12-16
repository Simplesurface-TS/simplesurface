import { describe, expect, it } from "vitest";
import { patchModelSchema, enrichModelRow } from "../moe-control-plane.js";

/** A bare `moe_models` row, the shape both `.select()` and `.returning()` yield. */
function deltaRow(overrides: Partial<Parameters<typeof enrichModelRow>[0]> = {}) {
  return {
    id: "00000000-0000-0000-0000-0000000000aa",
    modelId: "claude-sonnet-4-6",
    enabled: true,
    isDefault: true,
    userVisible: true,
    sortOrder: 0,
    notes: null,
    updatedByUserId: null,
    updatedAt: new Date("2026-09-01T10:15:44Z"),
    ...overrides,
  } as Parameters<typeof enrichModelRow>[0];
}

describe("enrichModelRow — one wire shape for GET list + PATCH result", () => {
  it("joins a known model to its catalog entry (provider / displayName / prices / chatWired)", () => {
    const r = enrichModelRow(deltaRow());
    expect(r).toMatchObject({
      id: "00000000-0000-0000-0000-0000000000aa",
      modelId: "claude-sonnet-4-6",
      enabled: true,
      orphaned: false,
      provider: "anthropic",
      displayName: "Claude Sonnet 4.6",
      chatWired: true,
    });
    // Prices are stringified numbers, never undefined — so the client's
    // `fmtPrice` renders "$3.00", not "—".
    expect(typeof r.pricePer1mInputUsd).toBe("string");
    expect(Number(r.pricePer1mInputUsd)).toBeGreaterThan(0);
    expect(Number(r.pricePer1mOutputUsd)).toBeGreaterThan(0);
  });

  it("every field the admin client's ModelRow needs is present and non-undefined", () => {
    const r = enrichModelRow(deltaRow());
    for (const k of [
      "id",
      "modelId",
      "provider",
      "providerModelId",
      "displayName",
      "kind",
      "contextWindow",
      "pricePer1mInputUsd",
      "pricePer1mOutputUsd",
      "supportsToolCalling",
      "supportsVision",
      "webGrounded",
      "enabled",
      "userVisible",
      "sortOrder",
      "chatWired",
      "keyConfigured",
    ] as const) {
      expect(r[k], `field ${k}`).not.toBeUndefined();
    }
  });

  it("an orphaned delta (model removed from the registry) falls back cleanly", () => {
    const r = enrichModelRow(deltaRow({ modelId: "claude-sonnet-9-was-removed" }));
    expect(r).toMatchObject({
      orphaned: true,
      provider: "unknown",
      displayName: "claude-sonnet-9-was-removed",
      chatWired: false,
      keyConfigured: false,
      pricePer1mInputUsd: "0",
    });
  });
});

describe("patchModelSchema (PATCH /admin/moe/models/:id body)", () => {
  it("accepts toggling enabled", () => {
    expect(patchModelSchema.safeParse({ enabled: false }).success).toBe(true);
  });

  it("no longer sets a default: Moe's models are picked on the Bench (A4)", () => {
    expect(patchModelSchema.safeParse({ isDefault: true }).success).toBe(false);
    expect(patchModelSchema.safeParse({ isDefault: false }).success).toBe(false);
    expect(patchModelSchema.safeParse({ enabled: true, isDefault: true }).success).toBe(false);
  });

  it("never sends a default on the wire", () => {
    expect(enrichModelRow(deltaRow())).not.toHaveProperty("isDefault");
  });

  it("accepts sortOrder + notes", () => {
    expect(patchModelSchema.safeParse({ sortOrder: 3 }).success).toBe(true);
    expect(patchModelSchema.safeParse({ notes: null }).success).toBe(true);
  });

  it("rejects an empty patch (must change at least one field)", () => {
    expect(patchModelSchema.safeParse({}).success).toBe(false);
  });

  it("rejects unknown keys + out-of-range sortOrder", () => {
    expect(patchModelSchema.safeParse({ provider: "anthropic" }).success).toBe(false);
    expect(patchModelSchema.safeParse({ sortOrder: -1 }).success).toBe(false);
  });
});
