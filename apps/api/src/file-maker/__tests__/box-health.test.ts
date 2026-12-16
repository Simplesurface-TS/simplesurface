/**
 * Excel is offered (and started) only while the Cloud Run file box answers its health check: with FILE_BOX_URL set
 * and no box behind it, Moe offers nothing and no job starts. Fake fetch (the metadata server's ID token and the box's
 * /health), fake clock: no network.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DOWN_TTL_MS,
  OK_TTL_MS,
  boxAvailable,
  noteBoxHealth,
  probeBox,
  resetBoxHealth,
} from "../box-health.js";
import { makerFormats, needsMissingBox, noBoxText } from "../formats.js";
import { registeredDefaults } from "../../moe-content/store.js";
// Registers prompt:make-file.SPEC so the no-Excel description key is present.
import "../../document-agents/make-file.js";

const URL_ = "https://blitz-v3-file-box-staging-123456789012.asia-south1.run.app";
const ENV = { FILE_BOX_URL: URL_, K_SERVICE: "blitz-v3-api-staging" } as NodeJS.ProcessEnv;

/** The metadata server hands out a token; the box's /health answers `status` (or throws when `status` is null). */
function fakeFetch(status: number | null) {
  const calls: string[] = [];
  const impl = (async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("metadata")) return new Response("id-token", { status: 200 });
    if (status === null) throw new Error("ECONNREFUSED");
    return new Response("{}", { status });
  }) as typeof fetch;
  return { impl, calls, health: () => calls.filter((c) => c.endsWith("/health")).length };
}

afterEach(() => {
  resetBoxHealth();
  vi.unstubAllEnvs();
});

describe("probeBox", () => {
  it("asks the box's /health (never /healthz: Cloud Run reserves it) with an ID token, and says yes on 2xx", async () => {
    const f = fakeFetch(200);
    expect(await probeBox(ENV, f.impl)).toBe(true);
    expect(f.calls.at(-1)).toBe(`${URL_}/health`);
  });

  it("says no on a 404 (no such service), a 403, or no answer", async () => {
    expect(await probeBox(ENV, fakeFetch(404).impl)).toBe(false);
    expect(await probeBox(ENV, fakeFetch(403).impl)).toBe(false);
    expect(await probeBox(ENV, fakeFetch(null).impl)).toBe(false);
  });
});

describe("boxAvailable", () => {
  it("no answer yet: not available, and one check starts in the background", async () => {
    const f = fakeFetch(200);
    expect(boxAvailable(ENV, { fetchImpl: f.impl })).toBe(false);
    expect(boxAvailable(ENV, { fetchImpl: f.impl })).toBe(false);
    await vi.waitFor(() => expect(f.health()).toBe(1));
    await vi.waitFor(() => expect(boxAvailable(ENV, { fetchImpl: f.impl })).toBe(true));
    expect(f.health()).toBe(1);
  });

  it("a box that does not answer stays unavailable, and is asked again only after DOWN_TTL_MS", async () => {
    let t = 1_000_000;
    const now = () => t;
    const f = fakeFetch(404);
    boxAvailable(ENV, { fetchImpl: f.impl, now });
    await vi.waitFor(() => expect(f.health()).toBe(1));
    await new Promise((r) => setTimeout(r, 0));
    t += DOWN_TTL_MS - 1;
    expect(boxAvailable(ENV, { fetchImpl: f.impl, now })).toBe(false);
    expect(f.health()).toBe(1);
    t += 2;
    expect(boxAvailable(ENV, { fetchImpl: f.impl, now })).toBe(false);
    await vi.waitFor(() => expect(f.health()).toBe(2));
  });

  it("a stale yes is still used while a fresh check runs; a box that went down is then refused", async () => {
    let t = 1_000_000;
    const now = () => t;
    noteBoxHealth(URL_, true, t);
    const f = fakeFetch(null);
    t += OK_TTL_MS + 1;
    expect(boxAvailable(ENV, { fetchImpl: f.impl, now })).toBe(true);
    await vi.waitFor(() => expect(boxAvailable(ENV, { fetchImpl: f.impl, now })).toBe(false));
  });

  it("an answer for another URL does not count", () => {
    noteBoxHealth("https://other-box.run.app", true);
    expect(boxAvailable(ENV, { fetchImpl: fakeFetch(null).impl })).toBe(false);
  });

  it("local docker needs no check; Cloud Run without a box is never available", () => {
    const f = fakeFetch(200);
    expect(boxAvailable({} as NodeJS.ProcessEnv, { fetchImpl: f.impl })).toBe(true);
    expect(boxAvailable({ K_SERVICE: "api" } as NodeJS.ProcessEnv, { fetchImpl: f.impl })).toBe(
      false
    );
    expect(f.calls).toHaveLength(0);
  });
});

describe("what Moe offers", () => {
  it("with the Cloud Run box down, Excel is neither listed nor startable; once it answers, it is", () => {
    noteBoxHealth(URL_, false);
    expect(makerFormats(ENV)).not.toContain("xlsx");
    expect(needsMissingBox("xlsx", ENV)).toBe(true);
    noteBoxHealth(URL_, true);
    expect(makerFormats(ENV)).toContain("xlsx");
    expect(needsMissingBox("xlsx", ENV)).toBe(false);
  });
});

describe("unavailable-format wording (content keys)", () => {
  it("noBoxText reads prompt:make-file.NO_BOX; make_file (no Excel) is in prompt:make-file.SPEC", () => {
    expect(noBoxText("xlsx")).toBe("XLSX files can't be made here yet.");
    expect(noBoxText("pptx")).toBe("Those files can't be made here yet.");
    const noBox = registeredDefaults().get("prompt:make-file.NO_BOX") as Record<string, string>;
    expect(noBox).toEqual({
      xlsx: "XLSX files can't be made here yet.",
      other: "Those files can't be made here yet.",
    });
    const spec = registeredDefaults().get("prompt:make-file.SPEC") as Record<string, string>;
    expect(spec["make_file (no Excel)"]).toContain("XLSX files can't be made here yet");
  });

  it("a draft of prompt:make-file.NO_BOX changes the unavailable-format line", async () => {
    const { withContentScope, EMPTY_SNAPSHOT } = await import("../../moe-content/store.js");
    const draft = {
      snap: EMPTY_SNAPSHOT,
      drafts: new Map([
        [
          "prompt:make-file.NO_BOX",
          {
            xlsx: "Draft: Excel is off here.",
            other: "Draft: that format is off here.",
          },
        ],
      ]),
      draftOf: "00000000-0000-4000-8000-000000000001",
    };
    expect(
      withContentScope(draft, () => ({
        xlsx: noBoxText("xlsx"),
        other: noBoxText("pptx"),
      }))
    ).toEqual({
      xlsx: "Draft: Excel is off here.",
      other: "Draft: that format is off here.",
    });
    expect(noBoxText("xlsx")).toBe("XLSX files can't be made here yet.");
  });
});
