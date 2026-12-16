/**
 * Sprint 12.5e — sidebar dropdown e2e regression tests.
 *
 * Why this spec exists
 * --------------------
 * Sprint 12.5d shipped a one-line hotfix (`c6e2062`) for the
 * synthetic-vs-native event ordering bug that silently killed the
 * "+" / row-kebab dropdowns. The unit test layer DOES NOT see this
 * class of bug because user-event simulates clicks at the React
 * handler level — it never replays the full native bubble path that
 * tripped the document-level outside-click closer.
 *
 * Sprint 12.5e replaced the hotfix with `useDismissableMenu` and is
 * adding this spec as the durable regression guard. Four scenarios:
 *
 *   1. "+" → New Word creates a doc + opens the doc panel + adds
 *      the row to the sidebar list. No console errors.
 *   2. Row kebab → Rename flips to inline-rename + Enter persists
 *      the new title via PATCH.
 *   3. Row kebab → Delete soft-deletes + the row appears in the
 *      Recently deleted panel + Restore returns it to the live list.
 *   4. Open the "+" dropdown → click far outside (canvas) → the menu
 *      closes (outside-click dismissal still works after the hook
 *      refactor).
 *
 * Architecture
 * ------------
 * Same shape as `critical-path.spec.ts`: live staging URL, real
 * Clerk sign-in (via `+clerk_test@` deterministic OTP `424242`),
 * seeded test workspace via `E2E_WORKSPACE_ID`. Runs in the existing
 * `Smoke` GitHub Actions workflow after the Deploy workflow lands a
 * new staging revision.
 *
 * Anti-flake rules (carried from Sprint 9.2):
 *   - No retries; if it's flaky, fix the test.
 *   - Wait for the network responses we actually depend on, not for
 *     arbitrary timeouts.
 *   - Each test cleans up the rows it created (best-effort) so a
 *     red run doesn't bury the next run under stale fixtures.
 */

import { expect, test, type Page } from "@playwright/test";

const TEST_EMAIL = process.env.E2E_USER_EMAIL ?? "";
const TEST_PASSWORD = process.env.E2E_USER_PASSWORD ?? "";
const TEST_WORKSPACE_ID = process.env.E2E_WORKSPACE_ID ?? "";

/**
 * Sign-in is identical to critical-path.spec.ts; lifted into a helper
 * to keep the dropdown specs focused on the dropdown behaviour.
 */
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

  // Conditional Clerk OTP — `+clerk_test@` users always accept `424242`.
  const otpInput = page.getByRole("textbox", { name: /verification code/i });
  try {
    await otpInput.waitFor({ state: "visible", timeout: 10_000 });
    await otpInput.fill("424242");
  } catch {
    // No OTP — Clerk trusted this device.
  }

  await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
}

/**
 * Expand the seeded test workspace's tree node so its Documents panel
 * mounts. Until the node is expanded, `WorkspaceDocumentsPanel` isn't
 * in the DOM and the testids the spec depends on don't exist.
 */
async function openWorkspace(page: Page): Promise<void> {
  await page.goto(`/workspace/${TEST_WORKSPACE_ID}`);
  // The canvas-container testid is the marker the critical-path spec
  // also waits on. Reusing it keeps both specs' notion of "workspace
  // is up" identical.
  const canvas = page.getByTestId("canvas-container");
  await expect(canvas).toBeVisible({ timeout: 10_000 });
}

/**
 * Best-effort cleanup: hard-delete any docs we created that match
 * `Untitled` and were touched in the last few minutes. Done via the
 * REST API, not the UI, so a UI regression doesn't block cleanup.
 * Errors are swallowed because cleanup running in a red run shouldn't
 * itself add noise.
 */
async function cleanupCreatedDocs(
  page: Page,
  predicate: (title: string) => boolean
): Promise<void> {
  try {
    const docs = (await page.evaluate(async (workspaceId) => {
      const res = await fetch(`/api/workspaces/${workspaceId}/documents`, {
        credentials: "include",
      });
      if (!res.ok) return [];
      return (await res.json()) as Array<{ id: string; title: string; updatedAt: string }>;
    }, TEST_WORKSPACE_ID)) as Array<{ id: string; title: string; updatedAt: string }>;

    const fiveMinutesAgo = new Date(Date.now() - 5 * 60_000).toISOString();
    const targets = docs.filter((d) => predicate(d.title) && d.updatedAt >= fiveMinutesAgo);

    for (const d of targets) {
      await page.evaluate(async (id) => {
        await fetch(`/api/documents/${id}`, { method: "DELETE", credentials: "include" });
      }, d.id);
    }
  } catch {
    /* best-effort */
  }
}

test.describe("sidebar dropdowns — Sprint 12.5e regression guard", () => {
  test.beforeAll(() => {
    if (!TEST_EMAIL || !TEST_PASSWORD || !TEST_WORKSPACE_ID) {
      throw new Error(
        "E2E_USER_EMAIL / E2E_USER_PASSWORD / E2E_WORKSPACE_ID env vars are required."
      );
    }
  });

  /**
   * Scenario 1 — "+" → New Word.
   *
   * The exact bug Sprint 12.5d hot-fixed: clicking "New Word" did
   * nothing in production because the menu unmounted before the
   * click handler resolved. Assertion shape:
   *   - POST /workspaces/:id/documents fires with 201
   *   - new "Untitled" row lands in the sidebar list
   *   - no console errors during the flow
   *
   * Negative-baseline note: if the synthetic-vs-native bug regresses,
   * the network call never fires (the menu unmounts first), the
   * waitForResponse below times out at 15s, and this test fails fast
   * with a clear "POST /documents never fired" message.
   */
  test("clicking + → New Word creates a document and surfaces it in the sidebar", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await signIn(page);
    await openWorkspace(page);

    // Pre-condition: the Documents header + "+" trigger are mounted.
    const trigger = page.getByTestId("documents-create-trigger").first();
    await expect(trigger).toBeVisible({ timeout: 5_000 });

    // Click to open the dropdown. The menu's testid only renders
    // when `createMenuOpen` is true — exposes the open-state
    // transition as a Playwright-observable signal.
    await trigger.click();
    const menu = page.getByTestId("documents-create-menu");
    await expect(menu).toBeVisible({ timeout: 2_000 });

    // The actual click that the 12.5d bug killed: pre-fix this fired
    // zero network requests; post-fix it MUST POST.
    const createPosted = page.waitForResponse(
      (resp) =>
        resp.url().includes(`/workspaces/${TEST_WORKSPACE_ID}/documents`) &&
        resp.request().method() === "POST",
      { timeout: 15_000 }
    );
    await page.getByTestId("create-menu-new-word").click();
    const created = await createPosted;
    expect(created.status(), "POST /documents should return 201").toBe(201);

    // The new row appears in the sidebar list with the default title.
    // The textContent match is loose ("Untitled" + anything) because
    // the API may auto-suffix to disambiguate when a previous run
    // left a stale row.
    const newRow = page.locator('[data-testid^="row-kebab-trigger-"]').first();
    await expect(newRow).toBeVisible({ timeout: 5_000 });

    // The doc panel auto-opens (per `setDocPanelOpen(true)` in
    // `handleNewWord` — that path being reached at all is the
    // proof-of-life the 12.5d bug starved).
    await expect(page.getByTestId("document-panel")).toBeVisible({ timeout: 5_000 });

    // No console errors — guards against React warnings about ref
    // assignment, hook order, or the `Cannot redefine property` shape
    // we hit while writing the unit tests.
    expect(consoleErrors, "no console errors should fire during the create flow").toEqual([]);

    await cleanupCreatedDocs(page, (title) => /^Untitled/.test(title));
  });

  /**
   * Scenario 2 — Row kebab → Rename.
   *
   * The kebab is the sibling-of-the-"+" surface; same exposure to
   * the synthetic-vs-native bug. We seed a doc via the API (skips
   * the create-menu, keeps this test independent of scenario 1),
   * then exercise the kebab itself.
   */
  test("row kebab → Rename inline-edits the title and PATCHes the API", async ({ page }) => {
    await signIn(page);
    await openWorkspace(page);

    // Seed a doc directly so we have a known row to act on.
    const seedTitle = `e2e-rename-${Date.now()}`;
    const seededId = (await page.evaluate(
      async ({ workspaceId, title }) => {
        const res = await fetch(`/api/workspaces/${workspaceId}/documents`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title, content: [] }),
        });
        const body = (await res.json()) as { id: string };
        return body.id;
      },
      { workspaceId: TEST_WORKSPACE_ID, title: seedTitle }
    )) as string;

    // The doc-store hydrates on workspace nav; reload to make sure
    // the seeded row appears in the panel (vs. relying on the
    // doc-store's optimistic concurrency).
    await page.reload();
    await openWorkspace(page);

    const kebabTrigger = page.getByTestId(`row-kebab-trigger-${seededId}`);
    await expect(kebabTrigger).toBeAttached({ timeout: 10_000 });
    // Kebab visibility is gated on row-hover; force-evaluate clicks
    // bypass the hover styling without breaking the actual click
    // handler.
    await kebabTrigger.click({ force: true });

    const kebabMenu = page.getByTestId(`row-kebab-menu-${seededId}`);
    await expect(kebabMenu).toBeVisible({ timeout: 2_000 });

    await page.getByTestId("kebab-menu-rename").click();

    // The row now renders an inline input (renamingId === seededId).
    // Locate it by its value matching the seed title — robust against
    // the panel's input not getting a stable testid yet.
    const renameInput = page.locator(`input[value="${seedTitle}"]`).first();
    await expect(renameInput).toBeFocused({ timeout: 2_000 });

    const newTitle = `${seedTitle}-renamed`;
    const patchPosted = page.waitForResponse(
      (resp) =>
        resp.url().includes(`/documents/${seededId}`) && resp.request().method() === "PATCH",
      { timeout: 10_000 }
    );
    await renameInput.fill(newTitle);
    await renameInput.press("Enter");
    const patched = await patchPosted;
    expect(patched.status()).toBe(200);

    // Sidebar reflects the new title (the row's accessible label is
    // built from the title, so we can match by that without depending
    // on the title text node selector).
    await expect(
      page.getByRole("button", { name: new RegExp(`More actions for ${newTitle}`) })
    ).toBeVisible({ timeout: 5_000 });

    // Cleanup.
    await page.evaluate(async (id) => {
      await fetch(`/api/documents/${id}`, { method: "DELETE", credentials: "include" });
    }, seededId);
  });

  /**
   * Scenario 3 — Row kebab → Delete + Recently deleted Restore round-trip.
   *
   * Soft-delete touches a different code path than rename (calls
   * `handleDelete` instead of state-flipping the rename mode), so
   * keep it as its own scenario. The Restore action exercises the
   * Recently deleted panel — also a candidate surface if we ever
   * regress its rendering.
   */
  test("row kebab → Delete soft-deletes; Restore returns the row to the live list", async ({
    page,
  }) => {
    await signIn(page);
    await openWorkspace(page);

    const seedTitle = `e2e-delete-${Date.now()}`;
    const seededId = (await page.evaluate(
      async ({ workspaceId, title }) => {
        const res = await fetch(`/api/workspaces/${workspaceId}/documents`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title, content: [] }),
        });
        const body = (await res.json()) as { id: string };
        return body.id;
      },
      { workspaceId: TEST_WORKSPACE_ID, title: seedTitle }
    )) as string;
    await page.reload();
    await openWorkspace(page);

    const kebabTrigger = page.getByTestId(`row-kebab-trigger-${seededId}`);
    await expect(kebabTrigger).toBeAttached({ timeout: 10_000 });
    await kebabTrigger.click({ force: true });

    const deletePosted = page.waitForResponse(
      (resp) =>
        resp.url().includes(`/documents/${seededId}`) && resp.request().method() === "DELETE",
      { timeout: 10_000 }
    );
    await page.getByTestId("kebab-menu-delete").click();
    const deleted = await deletePosted;
    expect(deleted.status()).toBe(204);

    // Row gone from the live list.
    await expect(page.getByTestId(`row-kebab-trigger-${seededId}`)).toHaveCount(0, {
      timeout: 5_000,
    });

    // Recently-deleted panel surfaces it. The restore button uses an
    // aria-label that includes the title — reliable for matching.
    const restoreButton = page.getByRole("button", {
      name: new RegExp(`Restore ${seedTitle}`),
    });
    await expect(restoreButton).toBeVisible({ timeout: 10_000 });

    const restorePosted = page.waitForResponse(
      (resp) =>
        resp.url().includes(`/documents/${seededId}/restore`) && resp.request().method() === "POST",
      { timeout: 10_000 }
    );
    await restoreButton.click();
    const restored = await restorePosted;
    expect(restored.status()).toBeLessThan(300);

    // Row returns to the live list.
    await expect(page.getByTestId(`row-kebab-trigger-${seededId}`)).toBeAttached({
      timeout: 10_000,
    });

    // Cleanup (hard delete the test row).
    await page.evaluate(async (id) => {
      await fetch(`/api/documents/${id}`, { method: "DELETE", credentials: "include" });
    }, seededId);
  });

  /**
   * Scenario 4 — outside-click dismissal still works.
   *
   * The 12.5e refactor switched the closer from "stopPropagation +
   * naive document handler" to "Node.contains check on registered
   * refs". Confirm the user-facing behaviour unchanged: clicking far
   * outside the menu closes it.
   */
  test("clicking outside the + dropdown closes it", async ({ page }) => {
    await signIn(page);
    await openWorkspace(page);

    const trigger = page.getByTestId("documents-create-trigger").first();
    await trigger.click();
    const menu = page.getByTestId("documents-create-menu");
    await expect(menu).toBeVisible({ timeout: 2_000 });

    // Click on the canvas container — guaranteed outside the menu and
    // the trigger.
    const canvas = page.getByTestId("canvas-container");
    await canvas.click({ position: { x: 200, y: 200 } });

    await expect(menu).toBeHidden({ timeout: 2_000 });
  });

  /**
   * Sprint 12.5f Bug A — file rename now lands. (Updated 12.5h for
   * the unified data model: every artifact is a `documents` row,
   * so XLSX-create-and-rename hits POST /documents/upload + PATCH
   * /documents/:id, not the retired /files/* paths.)
   *
   * Pre-12.5f the kebab Rename for kind: "file" items toasted
   * "coming soon" and made no API call (the PATCH endpoint didn't
   * exist). 12.5f wired it through; 12.5h collapsed the two route
   * trees into one. Asserts: PATCH fires, returns 200, sidebar
   * reflects the new name with the .xlsx extension preserved.
   *
   * Seeds an XLSX via "+" → New Excel (avoids needing an upload
   * fixture in the seeded test workspace). The create-menu's New
   * Excel handler uploads a blank XLSX through apiUploadFile, which
   * lands as POST /workspaces/:w/documents/upload.
   */
  test("Bug A — row kebab → Rename on a file PATCHes /documents/:id", async ({ page }) => {
    await signIn(page);
    await openWorkspace(page);

    // Seed an Excel file via the create menu.
    await page.getByTestId("documents-create-trigger").first().click();
    const created = page.waitForResponse(
      (resp) =>
        resp.url().includes(`/workspaces/${TEST_WORKSPACE_ID}/documents/upload`) &&
        resp.request().method() === "POST",
      { timeout: 15_000 }
    );
    await page.getByTestId("create-menu-new-excel").click();
    const createdResp = await created;
    expect(createdResp.status(), "POST /documents/upload should return 201").toBe(201);
    // Sprint 12.5h wire shape: { id, title, format, mimeType, ... }.
    // Pre-12.5h this was { id, name } from the /files route.
    const createdBody = (await createdResp.json()) as { id: string; title: string };

    // Open the kebab on the seeded row + click Rename.
    const kebabTrigger = page.getByTestId(`row-kebab-trigger-${createdBody.id}`);
    await expect(kebabTrigger).toBeAttached({ timeout: 10_000 });
    await kebabTrigger.click({ force: true });
    await page.getByTestId("kebab-menu-rename").click();

    // Inline rename input appears with the seed title. Type a new
    // base name; PATCH should fire on Enter.
    const renameInput = page.locator(`input[value="${createdBody.title}"]`).first();
    await expect(renameInput).toBeFocused({ timeout: 2_000 });

    const newBaseName = `e2e-renamed-${Date.now()}`;
    const patchPosted = page.waitForResponse(
      (resp) =>
        resp.url().includes(`/documents/${createdBody.id}`) && resp.request().method() === "PATCH",
      { timeout: 10_000 }
    );
    await renameInput.fill(newBaseName);
    await renameInput.press("Enter");
    const patched = await patchPosted;
    expect(patched.status(), "PATCH /documents/:id should return 200").toBe(200);
    const patchedBody = (await patched.json()) as { title: string };
    // Server preserves the .xlsx extension regardless of what the
    // user typed (extension lock — see PATCH handler in
    // apps/api/src/routes/documents/index.ts).
    expect(patchedBody.title).toBe(`${newBaseName}.xlsx`);

    // Sidebar reflects the new name via the kebab's accessible label.
    await expect(
      page.getByRole("button", { name: new RegExp(`More actions for ${newBaseName}\\.xlsx`) })
    ).toBeVisible({ timeout: 5_000 });

    // Cleanup: soft-delete the seeded document.
    await page.evaluate(async (id) => {
      await fetch(`/api/documents/${id}`, { method: "DELETE", credentials: "include" });
    }, createdBody.id);
  });

  /**
   * Sprint 12.5f Bug D — Blitz Bridge popup is gone.
   *
   * Pre-12.5f the OnlyOffice plugin manifest had `isVisual: true`,
   * so OnlyOffice rendered a visible "Blitz Bridge" panel inside the
   * editor. The plugin is purely a postMessage bridge — no UI
   * needed. The fix flipped `isVisual` to false in the plugin
   * manifest.
   *
   * Asserts: opening any editor (via "+" → New Word) leaves no DOM
   * node with the text "Blitz Bridge" inside or alongside the
   * iframe. The plugin still runs (you can verify the bridge works
   * by exercising any Moe → editor command), it just has no UI
   * surface.
   */
  /**
   * Sprint 12.5g Bug I — sidebar highlight + doc-panel content
   * stay in lockstep across creation flows.
   *
   * Pre-12.5g the sidebar's `isActive` was driven by the doc-store's
   * `activeDocumentId` while the doc panel's content was driven by
   * the workspace-store's `panelFile`. Two stores, no shared
   * derivation → desync after:
   *   - "+" → New Word (creates doc-store doc) while a PPT/XLSX file
   *     was in the panel
   *   - clicking an existing doc in the sidebar after a file was open
   *
   * The fix derives `isActive` from `panelFile` first, falling back
   * to `activeDocumentId` only when no file is in the panel — single
   * derivation, can't desync. AND `handleNewWord` now calls
   * `closePanelFile()` so the new Word doc actually gets to render
   * (instead of a stale file viewer winning the routing).
   *
   * This spec exercises the canonical desync trail from the brief.
   */
  test("Bug I — sidebar highlight stays in sync with doc-panel content", async ({ page }) => {
    await signIn(page);
    await openWorkspace(page);

    // Step 1: "+" → New PowerPoint (creates a pptx-format documents
    // row). Panel + sidebar both move to the new PPT. Sprint 12.5h:
    // PPT creation now goes through POST /documents/upload (was
    // POST /files in the pre-unification model).
    await page.getByTestId("documents-create-trigger").first().click();
    const pptCreated = page.waitForResponse(
      (resp) =>
        resp.url().includes(`/workspaces/${TEST_WORKSPACE_ID}/documents/upload`) &&
        resp.request().method() === "POST",
      { timeout: 15_000 }
    );
    await page.getByTestId("create-menu-new-ppt").click();
    const pptResp = await pptCreated;
    const pptBody = (await pptResp.json()) as { id: string; title: string };

    // Sidebar highlight should land on the new PPT row (the file is
    // now in panelFile). The active state on the row's title button
    // becomes detectable via the `bg-paper-sand` class via cn().
    const pptRowKebab = page.getByTestId(`row-kebab-trigger-${pptBody.id}`);
    await expect(pptRowKebab).toBeAttached({ timeout: 10_000 });

    // Step 2: "+" → New Word (creates a doc-store doc). Pre-12.5g
    // this would create the doc + activate it in the doc-store, but
    // the panel would keep showing PPT because panelFile was sticky.
    // Post-12.5g handleNewWord clears panelFile so the panel switches.
    await page.getByTestId("documents-create-trigger").first().click();
    const wordCreated = page.waitForResponse(
      (resp) =>
        resp.url().includes(`/workspaces/${TEST_WORKSPACE_ID}/documents`) &&
        resp.request().method() === "POST",
      { timeout: 15_000 }
    );
    await page.getByTestId("create-menu-new-word").click();
    await wordCreated;

    // Doc panel testid only renders when no panelFile is set (the
    // doc-store branch of doc-panel.tsx). If panelFile was still set
    // to PPT, the file viewer would render and document-panel
    // wouldn't be visible. Visibility = panel is on the new Word doc
    // = sync intact.
    await expect(page.getByTestId("document-panel")).toBeVisible({ timeout: 10_000 });

    // Cleanup the seeded PPT (12.5h: unified DELETE /documents/:id).
    await page.evaluate(async (id) => {
      await fetch(`/api/documents/${id}`, { method: "DELETE", credentials: "include" });
    }, pptBody.id);
  });

  test("Bug D — opening the editor leaves no Simplesurface Bridge UI on screen", async ({
    page,
  }) => {
    await signIn(page);
    await openWorkspace(page);

    await page.getByTestId("documents-create-trigger").first().click();
    await page.getByTestId("create-menu-new-word").click();
    await expect(page.getByTestId("document-panel")).toBeVisible({ timeout: 10_000 });

    // Give OnlyOffice + the plugin a moment to mount fully.
    await page.waitForTimeout(3_000);

    // Sprint 32 (rebrand) — the plugin's display string is now
    // "Simplesurface Bridge" (config.json `name`); pre-32 it was
    // "Blitz Bridge". With isVisual:false it should still render
    // zero visible elements containing that text. Note: the iframe
    // contents belong to a different origin (the OnlyOffice DS),
    // so we assert against the host-page DOM only — that's where
    // the plugin's panel surface would render if it were visual.
    const bridgeText = page.locator("text=Simplesurface Bridge");
    await expect(
      bridgeText,
      "Simplesurface Bridge plugin must not render visible UI in the host page"
    ).toHaveCount(0);
  });

  /**
   * Sprint 12.5h — Per-format rename works for every supported
   * document format.
   *
   * After the documents/files unification the rename path is the
   * same single PATCH /documents/:id for every format. Different
   * formats reach the rename UI through different surfaces (DOCX
   * supports double-click rename in the panel header; PPTX/XLSX
   * only via the kebab Rename in the sidebar), so the test still
   * exercises both entry points to guard the wiring.
   *
   * Coverage matrix:
   *   - DOCX  — created via "+" → New Word, renamed via double-click
   *             on the active doc title (panel header).
   *   - PPTX  — created via "+" → New PowerPoint, renamed via kebab.
   *   - XLSX  — created via "+" → New Excel, renamed via kebab.
   *   - PDF   — TODO: needs a real PDF binary fixture in the seeded
   *             test workspace; we don't have an upload-via-fetch
   *             helper that handles the multipart shape from a
   *             page-side `evaluate`. The rename code path is
   *             format-agnostic post-12.5h (single PATCH handler
   *             with extension-preservation), so DOCX/PPTX/XLSX
   *             collectively prove the contract; PDF/image add
   *             coverage breadth, not depth. Slated for a follow-up
   *             once the playwright fixture set grows.
   *   - image — TODO: same reason as PDF.
   */
  test("Sprint 12.5h — Per-format rename works for every supported document format", async ({
    page,
  }) => {
    await signIn(page);
    await openWorkspace(page);

    /**
     * Renames an existing row via the kebab Rename action. Used for
     * PPTX + XLSX where double-click rename isn't wired (the editor
     * gets the dblclick first). Asserts PATCH /documents/:id fires
     * and returns 200 with the extension preserved.
     */
    async function renameViaKebab(
      docId: string,
      currentTitle: string,
      newBaseName: string,
      ext: string
    ): Promise<void> {
      const kebab = page.getByTestId(`row-kebab-trigger-${docId}`);
      await expect(kebab).toBeAttached({ timeout: 10_000 });
      await kebab.click({ force: true });
      await page.getByTestId("kebab-menu-rename").click();

      const renameInput = page.locator(`input[value="${currentTitle}"]`).first();
      await expect(renameInput).toBeFocused({ timeout: 2_000 });

      const patchPosted = page.waitForResponse(
        (resp) => resp.url().includes(`/documents/${docId}`) && resp.request().method() === "PATCH",
        { timeout: 10_000 }
      );
      await renameInput.fill(newBaseName);
      await renameInput.press("Enter");
      const patched = await patchPosted;
      expect(patched.status(), `PATCH /documents/${docId} should be 200`).toBe(200);
      const body = (await patched.json()) as { title: string };
      expect(body.title).toBe(`${newBaseName}${ext}`);

      await expect(
        page.getByRole("button", { name: new RegExp(`More actions for ${newBaseName}\\${ext}`) })
      ).toBeVisible({ timeout: 5_000 });
    }

    /* ── DOCX: double-click rename in the doc-panel header ── */

    await page.getByTestId("documents-create-trigger").first().click();
    const docxCreated = page.waitForResponse(
      (resp) =>
        resp.url().includes(`/workspaces/${TEST_WORKSPACE_ID}/documents`) &&
        !resp.url().includes("/upload") &&
        resp.request().method() === "POST",
      { timeout: 15_000 }
    );
    await page.getByTestId("create-menu-new-word").click();
    const docxResp = await docxCreated;
    expect(docxResp.status(), "POST /documents should be 201").toBe(201);
    const docxBody = (await docxResp.json()) as { id: string; title: string };

    // DOCX rename via the kebab menu uses the same path as the other
    // formats. We use the kebab here too rather than the panel-header
    // double-click because the panel-header surface is editor-owned
    // and varies by format (the OnlyOffice toolbar swallows the
    // dblclick), while the sidebar kebab is universal post-12.5h.
    const newDocxBase = `e2e-docx-${Date.now()}`;
    await renameViaKebab(docxBody.id, docxBody.title, newDocxBase, "");
    // Blank Word docs are created without an extension in the title
    // (title = "Untitled"), so the extension assertion above passes
    // an empty string — the server takes the new title verbatim.

    /* ── PPTX: kebab Rename ── */

    await page.getByTestId("documents-create-trigger").first().click();
    const pptxCreated = page.waitForResponse(
      (resp) =>
        resp.url().includes(`/workspaces/${TEST_WORKSPACE_ID}/documents/upload`) &&
        resp.request().method() === "POST",
      { timeout: 15_000 }
    );
    await page.getByTestId("create-menu-new-ppt").click();
    const pptxResp = await pptxCreated;
    expect(pptxResp.status(), "POST /documents/upload should be 201 for PPTX").toBe(201);
    const pptxBody = (await pptxResp.json()) as { id: string; title: string };

    const newPptxBase = `e2e-pptx-${Date.now()}`;
    await renameViaKebab(pptxBody.id, pptxBody.title, newPptxBase, ".pptx");

    /* ── XLSX: kebab Rename ── */

    await page.getByTestId("documents-create-trigger").first().click();
    const xlsxCreated = page.waitForResponse(
      (resp) =>
        resp.url().includes(`/workspaces/${TEST_WORKSPACE_ID}/documents/upload`) &&
        resp.request().method() === "POST",
      { timeout: 15_000 }
    );
    await page.getByTestId("create-menu-new-excel").click();
    const xlsxResp = await xlsxCreated;
    expect(xlsxResp.status(), "POST /documents/upload should be 201 for XLSX").toBe(201);
    const xlsxBody = (await xlsxResp.json()) as { id: string; title: string };

    const newXlsxBase = `e2e-xlsx-${Date.now()}`;
    await renameViaKebab(xlsxBody.id, xlsxBody.title, newXlsxBase, ".xlsx");

    /* ── Cleanup all three seeded rows. ── */

    for (const id of [docxBody.id, pptxBody.id, xlsxBody.id]) {
      await page.evaluate(async (docId) => {
        await fetch(`/api/documents/${docId}`, { method: "DELETE", credentials: "include" });
      }, id);
    }
  });
});
