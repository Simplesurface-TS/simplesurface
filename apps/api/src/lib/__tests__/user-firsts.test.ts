// The cohort firsts' pure parts: where a landing path says a sign-up came from, and that a failed write never reaches
// the request it rides on. Set-once against a real Postgres: user-firsts-db.test.ts.
import { describe, expect, it, vi } from "vitest";
import type { FastifyBaseLogger } from "fastify";
import type { Database } from "../../db/index.js";
import { cameFromLandingPath, noteUserFirst } from "../user-firsts.js";

describe("cameFromLandingPath", () => {
  it("reads a share link, the library, else direct", () => {
    expect(cameFromLandingPath("/r/abc123")).toBe("share");
    expect(cameFromLandingPath("/library")).toBe("library");
    expect(cameFromLandingPath("/library/some-report")).toBe("library");
    expect(cameFromLandingPath("/libraryish")).toBe("direct");
    expect(cameFromLandingPath("/pricing")).toBe("direct");
    expect(cameFromLandingPath(null)).toBe("direct");
  });
});

describe("noteUserFirst", () => {
  it("does nothing without a person", () => {
    const update = vi.fn();
    noteUserFirst({ update } as unknown as Database, {} as FastifyBaseLogger, null, "edit");
    expect(update).not.toHaveBeenCalled();
  });

  it("never throws into the request: a failed write is logged", async () => {
    const warn = vi.fn();
    const db = {
      update: () => ({
        set: () => ({ where: () => ({ returning: () => Promise.reject(new Error("db down")) }) }),
      }),
    } as unknown as Database;
    expect(() =>
      noteUserFirst(db, { warn } as unknown as FastifyBaseLogger, "u1", "export")
    ).not.toThrow();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
  });
});
