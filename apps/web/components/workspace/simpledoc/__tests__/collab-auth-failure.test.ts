/**
 * D24 — an editor mounted for a document the server refuses must stop
 * asking. Production logs, 2026-09-19: 315 refused collaboration
 * connections from one analyst in 28 minutes, six simple.docs, every one
 * of them starting ~25 s after that document was deleted and stopping
 * only when the browser tab closed.
 *
 * `isTerminalAuthFailure` is the line between "asking again cannot
 * change the answer" and "asking again might well succeed".
 */
import { describe, expect, it } from "vitest";
import { isTerminalAuthFailure } from "../collab-auth";

describe("isTerminalAuthFailure", () => {
  it("is terminal only for the refusal the server states outright", () => {
    expect(isTerminalAuthFailure("forbidden")).toBe(true);
  });

  it("keeps retrying when the server gave no reason, or the token was stale", () => {
    // Hocuspocus's own fallback when the server sends no reason. Seen
    // live: a connection-cap refusal from an API that sent no reason
    // told the analyst a brand-new document "is no longer available".
    expect(isTerminalAuthFailure("permission-denied")).toBe(false);
    // An expired token; the next attempt fetches a fresh one.
    expect(isTerminalAuthFailure("unauthorized")).toBe(false);
  });

  it("is not terminal for the per-user connection cap", () => {
    // That clears the moment another editor gives its slot back, so
    // retrying is the right behaviour — killing the socket here would
    // trade one defect for a worse one.
    expect(isTerminalAuthFailure("too_many_connections")).toBe(false);
  });

  it("is not terminal for a local token failure", () => {
    expect(isTerminalAuthFailure("Failed to get token during sendToken(): Error: network")).toBe(
      false
    );
  });

  it("is not terminal for a missing reason", () => {
    expect(isTerminalAuthFailure(undefined)).toBe(false);
    expect(isTerminalAuthFailure(null)).toBe(false);
  });
});
