/**
 * D24 — the collab auth gate's refusal log used to be one line,
 * "connection refused (no membership)", for three different situations.
 * A deleted document therefore read as a permissions fault: 315 of those
 * lines in 28 minutes (2026-09-19) said nothing about the six documents
 * that had just been trashed.
 *
 * `classifyCollabRefusal` is the pure half of that gate — the part that
 * names the case — so it is tested without a database.
 */
import { describe, expect, it } from "vitest";
import { classifyCollabRefusal } from "../hocuspocus.js";

describe("classifyCollabRefusal", () => {
  it("names a soft-deleted document", () => {
    expect(classifyCollabRefusal({ role: "owner", deletedAt: new Date() })).toBe("deleted");
  });

  it("names a deleted document even when the user has no role on it", () => {
    expect(classifyCollabRefusal({ role: null, deletedAt: new Date() })).toBe("deleted");
  });

  it("names a visible document the user holds no membership row for", () => {
    expect(classifyCollabRefusal({ role: null, deletedAt: null })).toBe("not_a_member");
  });

  it("names an id that resolves to nothing under this user's RLS scope", () => {
    expect(classifyCollabRefusal(undefined)).toBe("not_visible");
  });

  it("returns null — no refusal — for a live document with a role", () => {
    expect(classifyCollabRefusal({ role: "editor", deletedAt: null })).toBeNull();
  });
});
