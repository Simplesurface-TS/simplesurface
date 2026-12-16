// Step 0 test (PROBE-0-BRIEF-2026-09-24.md §12 step 0, §7 "Dry wire").
import { afterEach, describe, expect, it } from "vitest";
import {
  installDryWire,
  isDryWireInstalled,
  registerDryHandler,
  uninstallDryWire,
} from "../dry/wire.js";

describe("probe0 dry wire", () => {
  afterEach(() => {
    uninstallDryWire();
  });

  it("sets the three dummy keys inside the process", () => {
    installDryWire();
    expect(process.env.FIREWORKS_API_KEY).toBe("dry-not-a-key");
    expect(process.env.TOGETHER_API_KEY).toBe("dry-not-a-key");
    expect(process.env.EXA_API_KEY).toBe("dry-not-a-key");
  });

  it("throws for any host other than the three allowed hosts", async () => {
    installDryWire();
    await expect(fetch("https://example.com/anything")).rejects.toThrow(
      /network disabled in dry mode/
    );
    await expect(fetch("https://api.openai.com/v1/chat/completions")).rejects.toThrow(
      /network disabled in dry mode/
    );
  });

  it("routes an allowed host to its registered handler", async () => {
    installDryWire();
    registerDryHandler(
      "api.exa.ai",
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 })
    );
    const res = await fetch("https://api.exa.ai/search");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  // Step 0-4 wrote this against a build in progress: only api.exa.ai had a real handler yet,
  // so a call to api.fireworks.ai/api.together.xyz hit the "no fake handler registered" safety
  // net. Now that step 9 has registered the model handler for both hosts too (dryModelHandler),
  // that scenario cannot occur through the public API any more -- installDryWire() always wires
  // all three at once. The safety-net code itself is untouched (still throws for a genuinely
  // unregistered host); this replaces the now-unreachable-scenario test with the stronger,
  // now-true guarantee that every allowed host answers.
  it("every allowed host has a working handler once installed", async () => {
    installDryWire();
    const search = await fetch("https://api.exa.ai/search", { method: "POST", body: "{}" });
    expect(search.status).toBe(200);
    const fw = await fetch("https://api.fireworks.ai/inference/v1/chat/completions", {
      method: "POST",
      body: "{}",
    });
    expect(fw.status).toBe(200);
    const tg = await fetch("https://api.together.xyz/v1/chat/completions", {
      method: "POST",
      body: "{}",
    });
    expect(tg.status).toBe(200);
  });

  it("is idempotent and reports its own install state", () => {
    expect(isDryWireInstalled()).toBe(false);
    installDryWire();
    expect(isDryWireInstalled()).toBe(true);
    installDryWire(); // second call is a no-op
    expect(isDryWireInstalled()).toBe(true);
  });

  it("restores the real fetch and prior key values on uninstall", () => {
    const realFetch = globalThis.fetch;
    installDryWire();
    expect(globalThis.fetch).not.toBe(realFetch);
    uninstallDryWire();
    expect(globalThis.fetch).toBe(realFetch);
    expect(isDryWireInstalled()).toBe(false);
  });
});
