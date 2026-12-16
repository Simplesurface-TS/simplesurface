/**
 * Sprint 9.1 — auth-shim hardening.
 *
 * The Sprint 7 compat shim returns `token: null` for every caller.
 * A class of bugs looked like:
 *
 *   const token = useAuthStore((s) => s.token);
 *   if (!token) return;                          // silent no-op
 *   apiFetch("/thing", { token });               // dead code
 *
 * The apiFetch helper resolves the Clerk session token internally,
 * so the guard is wrong and the explicit pass-through is redundant.
 * Sprint 9 fixed six callsites; Sprint 9.1 fixed the remaining ones.
 *
 * These tests pin the defensive behaviour so the same pattern can't
 * sneak back in silently:
 *   - Reading `.token` in dev/test throws with a migration message.
 *   - Reading `.token` in production returns `null` (so a stray
 *     deployed consumer degrades gracefully rather than crashing).
 *   - Other shim fields (user, logout) stay readable.
 */

import { afterEach, describe, expect, it } from "vitest";
import { useAuthStore } from "../auth-store";

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

afterEach(() => {
  // Writing to process.env.NODE_ENV triggers a typescript narrowing
  // complaint in some setups; cast once and restore.
  (process.env as Record<string, string | undefined>).NODE_ENV = ORIGINAL_NODE_ENV;
});

describe("auth-shim — token getter hardening (Sprint 9.1)", () => {
  it("reading `.token` in dev/test throws with a migration message", () => {
    // NODE_ENV is "test" under vitest by default.
    const state = useAuthStore.getState();
    expect(() => state.token).toThrow(/Sprint 7 regression/i);
  });

  it("the throw message names the helpers consumers should use instead", () => {
    const state = useAuthStore.getState();
    expect(() => state.token).toThrow(/apiFetch/);
  });

  it("in production the getter returns null instead of throwing", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    const state = useAuthStore.getState();
    expect(state.token).toBeNull();
  });

  it("other shim fields stay readable (user, logout)", () => {
    // No window.Clerk in the test harness -> user is null + logout is a no-op,
    // but neither throws.
    const state = useAuthStore.getState();
    expect(state.user).toBeNull();
    expect(typeof state.logout).toBe("function");
  });

  it("the token field is enumerable + non-configurable (can't be silently reverted)", () => {
    const state = useAuthStore.getState();
    const desc = Object.getOwnPropertyDescriptor(state, "token");
    expect(desc).toBeTruthy();
    expect(desc?.enumerable).toBe(true);
    expect(desc?.configurable).toBe(false);
    expect(typeof desc?.get).toBe("function");
  });
});
