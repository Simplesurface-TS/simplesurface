/**
 * Sprint 12.5f Bug B — doc-panel iframe sizing regression guard.
 *
 * Pre-12.5f the doc-panel slot for the doc-store path was
 * `min-h-0 flex-1` (block layout). The OnlyOffice editor's outer
 * `<div className="flex-1 flex flex-col">` then had no flex parent
 * to anchor against, the inner `.flex-1 relative` container
 * collapsed to its content size, and the absolutely-positioned
 * iframe inside `.absolute inset-0` rendered the toolbar + status
 * bar but NO page body — total iframe height ~150px on a 1280×800
 * viewport.
 *
 * The fix added `flex flex-col` to the slot wrapper so the editor's
 * flex chain participates correctly. This spec asserts the iframe
 * gets ≥ 400px of vertical space when opened from each of the three
 * entry points listed in the bug brief:
 *
 *   - doc-store doc click (sidebar Word row)
 *   - "+" → New Word
 *   - file-mode entry: a PPTX or XLSX from the side panel
 *
 * The 400px floor is intentionally loose. The bug-state was ~150px.
 * Healthy is whatever fills the viewport — typically 600+. 400 is
 * "the editor body got real space" with comfortable headroom.
 */

import { expect, test, type Page } from "@playwright/test";

const TEST_EMAIL = process.env.E2E_USER_EMAIL ?? "";
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD ?? "";
const TEST_WORKSPACE_ID = process.env.E2E_WORKSPACE_ID ?? "";

async function signIn(page: Page): Promise<void> {
  await page.goto("/sign-in");
  const emailInput = page.getByRole("textbox", { name: /email/i });
  await emailInput.waitFor({ state: "visible", timeout: 20_000 });
  await emailInput.fill(TEST_EMAIL);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  const passwordInput = page.getByRole("textbox", { name: /password/i });
  await passwordInput.waitFor({ state: "visible", timeout: 20_000 });
  await passwordInput.fill(TEST_PASSWORD);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  const otpInput = page.getByRole("textbox", { name: /verification code/i });
  try {
    await otpInput.waitFor({ state: "visible", timeout: 10_000 });
    await otpInput.fill("424242");
  } catch {
    // No OTP — Clerk trusted this device.
  }
  await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
}

async function openWorkspace(page: Page): Promise<void> {
  await page.goto(`/workspace/${TEST_WORKSPACE_ID}`);
  await expect(page.getByTestId("canvas-container")).toBeVisible({ timeout: 10_000 });
}

/**
 * The iframe Playwright sees is OnlyOffice's outer iframe, mounted
 * by `DocsAPI.DocEditor` into the absolute-positioned container
 * inside `.flex-1 relative`. Its element id is the container id
 * with an `iframe` descendant. We can't predict the container id
 * (it's `useId`-based) so locate by the dialog-shaped wrapper +
 * the iframe child.
 *
 * `expect(iframe.evaluate(...))` is more reliable than
 * `boundingBox().height` for iframes whose layout is mid-mount.
 */
async function assertEditorIframeIsTall(page: Page, label: string): Promise<void> {
  const iframe = page.locator('[data-doc-panel] iframe, [data-testid="document-panel"] iframe');
  await iframe.first().waitFor({ state: "attached", timeout: 30_000 });
  // OnlyOffice takes a beat to mount + size; poll the height for up
  // to 30s. The bug-state floor was ~150; healthy is ≥ 400.
  await expect
    .poll(
      async () => {
        const h = await iframe.first().evaluate((el) => (el as HTMLIFrameElement).clientHeight);
        return h;
      },
      {
        message: `${label}: editor iframe collapsed (Bug B regression)`,
        timeout: 30_000,
      }
    )
    .toBeGreaterThanOrEqual(400);
}

test.describe("doc-panel iframe sizing — Sprint 12.5f Bug B regression guard", () => {
  test.beforeAll(() => {
    if (!TEST_EMAIL || !TEST_PASSWORD || !TEST_WORKSPACE_ID) {
      throw new Error(
        "E2E_USER_EMAIL / E2E_USER_PASSWORD / E2E_WORKSPACE_ID env vars are required."
      );
    }
  });

  test('"+" → New Word opens the editor with a full-height iframe', async ({ page }) => {
    await signIn(page);
    await openWorkspace(page);

    await page.getByTestId("documents-create-trigger").first().click();
    await expect(page.getByTestId("documents-create-menu")).toBeVisible();
    await page.getByTestId("create-menu-new-word").click();

    // The doc panel takes a moment to render after createDocument
    // resolves; wait on its testid before measuring the iframe.
    await expect(page.getByTestId("document-panel")).toBeVisible({ timeout: 10_000 });
    await assertEditorIframeIsTall(page, "+ → New Word");
  });

  test("clicking an existing Word doc-store row opens with a full-height iframe", async ({
    page,
  }) => {
    await signIn(page);
    await openWorkspace(page);

    // Seed a doc-store Word doc via the API so the test is
    // independent of whatever lives in the seeded test workspace.
    const seededId = (await page.evaluate(
      async ({ workspaceId }) => {
        const res = await fetch(`/api/workspaces/${workspaceId}/documents`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "iframe-sizing-test", content: [] }),
        });
        return ((await res.json()) as { id: string }).id;
      },
      { workspaceId: TEST_WORKSPACE_ID }
    )) as string;

    // Reload so the doc-store picks up the new row in the panel.
    await page.reload();
    await openWorkspace(page);

    // Find the row by its kebab testid (contains the doc id) and
    // click the row's title button next to it.
    const kebabTrigger = page.getByTestId(`row-kebab-trigger-${seededId}`);
    await expect(kebabTrigger).toBeAttached({ timeout: 10_000 });
    // Click the row's title (sibling button) — we can locate it by
    // the accessible name pattern the sidebar uses.
    await page
      .getByRole("button", { name: /iframe-sizing-test/i })
      .first()
      .click();

    await expect(page.getByTestId("document-panel")).toBeVisible({ timeout: 10_000 });
    await assertEditorIframeIsTall(page, "existing Word doc click");

    // Cleanup.
    await page.evaluate(async (id) => {
      await fetch(`/api/documents/${id}`, { method: "DELETE", credentials: "include" });
    }, seededId);
  });

  /**
   * File-mode short-circuit (PPTX). This path was already healthy
   * pre-12.5f — the editor renders straight into the workspace flex
   * row without the broken `min-h-0 flex-1` wrapper. Including the
   * test guards against future regressions of THIS path during
   * unrelated doc-panel refactors.
   */
  test('"+" → New PowerPoint opens the editor with a full-height iframe', async ({ page }) => {
    await signIn(page);
    await openWorkspace(page);

    await page.getByTestId("documents-create-trigger").first().click();
    await page.getByTestId("create-menu-new-ppt").click();

    // PPTX/XLSX paths render OnlyOfficeEditor directly into the
    // workspace row (no document-panel wrapper). Locate by the
    // OnlyOffice-mounted iframe.
    const iframe = page.locator(".flex-1 iframe, iframe[id^=onlyoffice-container-]");
    await iframe.first().waitFor({ state: "attached", timeout: 30_000 });
    await expect
      .poll(async () => iframe.first().evaluate((el) => (el as HTMLIFrameElement).clientHeight), {
        message: "+ → New PowerPoint: iframe collapsed",
        timeout: 30_000,
      })
      .toBeGreaterThanOrEqual(400);
  });

  test('"+" → New Excel opens the editor with a full-height iframe', async ({ page }) => {
    await signIn(page);
    await openWorkspace(page);

    await page.getByTestId("documents-create-trigger").first().click();
    await page.getByTestId("create-menu-new-excel").click();

    const iframe = page.locator(".flex-1 iframe, iframe[id^=onlyoffice-container-]");
    await iframe.first().waitFor({ state: "attached", timeout: 30_000 });
    await expect
      .poll(async () => iframe.first().evaluate((el) => (el as HTMLIFrameElement).clientHeight), {
        message: "+ → New Excel: iframe collapsed",
        timeout: 30_000,
      })
      .toBeGreaterThanOrEqual(400);
  });
});
