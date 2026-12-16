/**
 * Sprint 9.2 — staging-parity critical-path smoke.
 *
 * Exercises the real browser → Cloud Run web → Cloud Run API →
 * Cloud SQL → LLM chain against the live staging URL. Designed as
 * the post-deploy gate that Sprint 10 / 10.1 / 10.2 didn't have:
 * every hidden-layer bug that escaped the pre-deploy test suite
 * would have tripped one of the assertions below.
 *
 * ONE happy path. ONE test. No variants, no cleanup, no retries.
 * See docs/SPRINT_9_2.md for the anti-sprawl rules.
 */

import { expect, test } from "@playwright/test";
import { apiHost } from "./lib/hosts";

const TEST_EMAIL = process.env.E2E_USER_EMAIL ?? "";
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD ?? "";
const TEST_WORKSPACE_ID = process.env.E2E_WORKSPACE_ID ?? "";
// Required, no default (lib/hosts.ts): the old default was the LIVE API.
const API_BASE = apiHost();

const MOE_PROMPT =
  "Search the web for the latest annual revenue of Infosys. Reply with just one sentence and one citation.";

test.describe("staging critical path", () => {
  // 2026-05-19 — gate this spec behind RUN_LIVE_LLM_E2E so it only
  // fires on push-to-main + the nightly cron. PR runs short-circuit.
  // The spec fires a real Moe run (Sonnet + web search) and was a
  // major contributor to the smoke bot's per-PR LLM spend. Keeping
  // it on the post-merge cadence preserves "did this deploy work?"
  // verification without re-running on every PR push.
  test.skip(
    !process.env.RUN_LIVE_LLM_E2E,
    "Skipping — RUN_LIVE_LLM_E2E unset. This spec runs a real Moe + web search (~$0.05). Fires on push-to-main + nightly cron; PR runs short-circuit."
  );

  test.beforeAll(() => {
    if (!TEST_EMAIL || !TEST_PASSWORD || !TEST_WORKSPACE_ID) {
      throw new Error(
        "E2E_USER_EMAIL / E2E_USER_PASSWORD / E2E_WORKSPACE_ID env vars are required. " +
          "In CI these come from Secret Manager via the smoke workflow; locally, fetch " +
          "via `gcloud secrets versions access latest --secret=clerk-test-user-{email,password}`."
      );
    }
  });

  test("sign in → dashboard → workspace → Moe run → citation", async ({ page }) => {
    // ── 1. Sign in via Clerk ─────────────────────────────────────
    await page.goto("/sign-in");

    // Clerk renders its own hosted sign-in component. Locators use
    // role-or-name queries so they survive Clerk UI version bumps.
    const emailInput = page.getByRole("textbox", { name: /email/i });
    await emailInput.waitFor({ state: "visible", timeout: 20_000 });
    await emailInput.fill(TEST_EMAIL);
    await page.getByRole("button", { name: "Continue", exact: true }).click();

    const passwordInput = page.getByRole("textbox", { name: /password/i });
    await passwordInput.waitFor({ state: "visible", timeout: 20_000 });
    await passwordInput.fill(TEST_PASSWORD);
    await page.getByRole("button", { name: "Continue", exact: true }).click();

    // ── 1b. Handle Clerk's "new device" email-code challenge ────
    // Clerk dev instances enforce a device-verification second factor
    // on every fresh CI runner. Using a `+clerk_test@` email pattern
    // (see https://clerk.com/docs/testing/overview) means the OTP is
    // deterministic — always `424242`. Production cut-over will
    // either retain the same pattern for smoke creds or Clerk will
    // issue a testing token via `@clerk/testing` (tracked for a
    // later sprint).
    //
    // We *conditionally* handle this step — if Clerk already trusts
    // this browser (shouldn't happen in CI, but may locally), the
    // verification screen is skipped and we fall straight through.
    const otpInput = page.getByRole("textbox", { name: /verification code/i });
    try {
      await otpInput.waitFor({ state: "visible", timeout: 10_000 });
      await otpInput.fill("424242");
      // Clerk auto-submits on 6 digits; no Continue click needed.
    } catch {
      // No OTP challenge — Clerk trusted this device.
    }

    // ── 2. Land on dashboard, sidebar populated ──────────────────
    await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
    const sidebarItem = page.getByTestId("workspace-nav-item").first();
    await expect(sidebarItem).toBeVisible({ timeout: 5_000 });

    // ── 3. Open the seeded test workspace ────────────────────────
    // Navigate directly by id rather than clicking the sidebar — the
    // seed workspace name could collide with others if a future
    // engineer re-uses it, whereas the UUID is unambiguous.
    await page.goto(`/workspace/${TEST_WORKSPACE_ID}`);
    const canvas = page.getByTestId("canvas-container");
    await expect(canvas).toBeVisible({ timeout: 5_000 });

    // ── 4. Open Moe panel via its keyboard shortcut (Ctrl+M) ────
    // The widget is closed by default on fresh visits; the shortcut
    // is the same code path the header icon click uses.
    await page.keyboard.press("Control+m");
    const promptInput = page.getByTestId("moe-prompt-input");
    await expect(promptInput).toBeVisible({ timeout: 5_000 });

    // ── 5. Kick off the Moe run ──────────────────────────────────
    // Register the network listener BEFORE submitting so we don't
    // race the request. waitForResponse resolves on the POST /moe/run
    // when the server closes the SSE stream.
    const runCompleted = page.waitForResponse(
      (resp) =>
        resp.url().includes(`/workspaces/${TEST_WORKSPACE_ID}/moe/run`) &&
        resp.request().method() === "POST",
      { timeout: 90_000 }
    );
    await promptInput.fill(MOE_PROMPT);
    await page.getByTestId("moe-prompt-submit").click();

    const response = await runCompleted;
    expect(response.status(), "POST /moe/run should return 200").toBe(200);

    // ── 6. Assert a block landed on the canvas ──────────────────
    // Moe's orchestrator streams create_block tool calls; the web
    // store merges them into the canvas. The status-bar block count
    // is a stable, cheap proxy for "a block rendered".
    const blockCount = page.getByText(/\d+\s+blocks?/i).first();
    await expect(blockCount, "canvas status bar should show ≥1 block").toHaveText(
      /[1-9]\d*\s+blocks?/i,
      { timeout: 90_000 }
    );

    // ── 7. Assert at least one citation marker [N] rendered ─────
    // Citation markers render as `[N]`-shaped buttons inside the Moe
    // chat transcript. `:has-text` keeps the match loose because the
    // N-value depends on source ordering the test doesn't control.
    const citationMarker = page.getByTestId("citation-marker").first();
    await expect(citationMarker, "at least one citation should render").toBeVisible({
      timeout: 30_000,
    });

    // The API URL assertion double-checks CORS / env wiring survived
    // the deploy — belt-and-braces, basically free to include.
    expect(API_BASE).toMatch(/^https:\/\/blitz-v3-api-staging/);

    // ── 8. Sprint 12 — clipboard paste integration ──────────────
    // Drive the window-level paste handler with a fixture HTML
    // table payload; assert a new canvas block lands. Guards the
    // canvas-area.tsx → parseClipboardToBlocks → addBlock path
    // end-to-end against silent regressions (someone refactors the
    // parser, the paste-event handler stops creating blocks, etc.).
    //
    // ONE assertion, fixture-driven — we don't navigate around or
    // open DS in this smoke. The OOXML round-trip is verified
    // manually per Sprint 12's six-flow checklist; this is just the
    // "wiring is intact" guard.
    //
    // Counts blocks via the same status-bar element step 6 used.
    // No window-global hook needed.
    const beforeText = (await blockCount.textContent()) ?? "";
    const beforeNum = parseInt(beforeText.match(/\d+/)?.[0] ?? "0", 10);
    await page.evaluate(() => {
      const html =
        "<table><tr><th>Co</th><th>Rev</th></tr><tr><td>Acme</td><td>100</td></tr></table>";
      const dt = new DataTransfer();
      dt.setData("text/html", html);
      dt.setData("text/plain", "Co\tRev\nAcme\t100");
      const ev = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      window.dispatchEvent(ev);
    });
    await expect(
      blockCount,
      "synthetic paste of a table HTML should add one canvas block"
    ).toHaveText(new RegExp(`^${beforeNum + 1}\\s+blocks?$`, "i"), { timeout: 10_000 });
  });
});
