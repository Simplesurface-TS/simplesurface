/**
 * simple.docs — end-to-end guard.
 *
 * Why this spec exists
 * --------------------
 * Until 2026-09-10, simple.docs had never been exercised end-to-end.
 * The collaborative WebSocket was in fact broken through Cloud Run:
 * `routes/collab/simpledoc.ts` discarded the `ClientConnection` that
 * Hocuspocus v4's `handleConnection()` returns, so no frame was ever
 * processed and every connection died on the 60s unauthenticated
 * timeout with nothing persisted (fixed in #821). This spec is the
 * permanent guard for that path plus the review-batch fixes in #823.
 *
 * It covers, against the DEPLOYED app:
 *   1. create a simple.doc → type → the edit reaches `simple_docs`
 *      (server-side, via the agent read API) → reload → the same doc
 *      reopens with the text;
 *   2. `POST /documents/:id/simpledoc/edit` while the editor is open →
 *      the appended text appears live in the editor (the
 *      `hocuspocus.documents.get(id)` live-doc branch);
 *   3. Ctrl+N creates a simple.doc, not a Word doc (#823 finding 2).
 *
 * #823 finding 1 (the reload / "which doc opens first" selector — the
 * old `format === "docx"` check hunting past a leading simple.doc) is
 * covered deterministically by the unit suite
 * `apps/web/lib/__tests__/document-store-active-doc.test.ts` (3 of its 4
 * cases fail on the old check) and was hand-verified on staging. It is
 * deliberately NOT an e2e assertion here: the fixed code path
 * (`document-store.loadDocuments`' default-active pick) only runs when
 * `loadLastWorkspaceLayout()` finds no layout for the workspace, and a
 * `pagehide` handler re-persists the layout on every reload — so
 * exercising it through the browser needs a bounce through an
 * arbitrary second workspace, which is slow and flaky for no added
 * signal over the unit test.
 *
 * IMPORTANT — what this validates
 * ------------------------------
 * The `e2e (staging)` CI job runs Playwright against the LIVE DEPLOYED
 * app (`STAGING_BASE_URL`); it never builds the PR's code. On a normal
 * PR this spec validates deployed-`main`, NOT the PR's diff. To verify
 * a simple.docs change with this spec:
 *   1. Merge the PR.
 *   2. Wait for `blitz-v3-staging-auto-deploy` (Cloud Build) to land.
 *   3. Re-run the PR's own e2e job so it hits the updated app with the
 *      pull_request context intact:
 *        gh run rerun <pr-run-id> --job <e2e-job-id>
 * A test-file change (adding this file) DOES take effect in a pre-merge
 * run, so this spec's own e2e run is the real first check.
 *
 * Auth: storageState from `global-setup.ts` (Clerk sign-in ticket).
 * Runs via `playwright.staging.config.ts` (`e2e:staging`).
 */

import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { apiHost } from "./lib/hosts";

// Serial: no parallel runs against the shared staging environment. Each
// test cleans the workspace first (beforeEach) so accumulated docs +
// persisted tab layout from an earlier test can't steer which editor is
// active.
test.describe.configure({ mode: "serial" });

const WORKSPACE_ID = process.env.CLERK_TEST_USER_WORKSPACE_ID ?? process.env.E2E_WORKSPACE_ID ?? "";
// Required, no default (lib/hosts.ts): the old default was the LIVE API.
const API_BASE = apiHost();
const INTERNAL_API_TOKEN = process.env.INTERNAL_API_TOKEN ?? "";

/** Human-ish keystroke pacing — matches canvas-editor.spec.ts. */
const KEY = { delay: 40 } as const;

/** Wipes documents (and, via FK cascade, `simple_docs`), moe runs, and
 *  canvas_states.blocks → [] (test-cleanup.ts). */
async function runCleanup(request: APIRequestContext): Promise<void> {
  if (!INTERNAL_API_TOKEN || !WORKSPACE_ID) return;
  await request
    .post(`${API_BASE}/internal/test-cleanup/${WORKSPACE_ID}`, {
      headers: { "x-internal-api-token": INTERNAL_API_TOKEN, "content-type": "application/json" },
      data: { confirmToken: INTERNAL_API_TOKEN, confirmWorkspaceId: WORKSPACE_ID },
    })
    .catch(() => undefined);
}

test.beforeEach(async ({ request }) => {
  if (!WORKSPACE_ID) {
    throw new Error("CLERK_TEST_USER_WORKSPACE_ID required (storage-state doesn't carry it).");
  }
  await runCleanup(request);
});

test.afterAll(async ({ request }) => {
  await runCleanup(request);
});

async function openWorkspace(page: Page): Promise<void> {
  await page.goto(`/workspace/${WORKSPACE_ID}`);
  await expect(page.getByTestId("documents-create-trigger")).toBeVisible({ timeout: 60_000 });
}

/** Create a native simple.doc via the sidebar "New Document" entry;
 *  return its bare id. */
async function createSimpledoc(page: Page): Promise<string> {
  const before = new Set(
    await page
      .locator('[data-testid^="row-"][data-format]')
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid") ?? ""))
  );
  await page.getByTestId("documents-create-trigger").first().click();
  await page.getByTestId("create-menu-new-document").click();
  const handle = await page.waitForFunction(
    (prev) => {
      const rows = Array.from(document.querySelectorAll('[data-testid^="row-"][data-format]'));
      const fresh = rows.find((r) => {
        const id = r.getAttribute("data-testid") ?? "";
        return id && !prev.includes(id);
      });
      return fresh ? fresh.getAttribute("data-testid") : null;
    },
    Array.from(before),
    { timeout: 30_000 }
  );
  const testid = await handle.jsonValue();
  if (!testid) throw new Error("createSimpledoc: no new row appeared");
  return testid.replace(/^row-/, "");
}

const simpledocEditor = (page: Page, id: string): Locator =>
  page.locator(`[data-testid="simpledoc-editor"][data-document-id="${id}"]`);

/** The contenteditable ProseMirror surface inside a simple.doc editor. */
const prose = (editor: Locator): Locator => editor.locator(".simpledoc-prose");

/** Wait for the simple.doc editor for `id` to be the *foreground* tab
 *  (not just mounted-but-hidden). */
async function expectActiveEditor(page: Page, id: string): Promise<Locator> {
  const editor = simpledocEditor(page, id);
  await expect(page.getByTestId("document-panel")).toBeVisible({ timeout: 30_000 });
  await expect(editor).toBeVisible({ timeout: 30_000 });
  await expect(editor).toHaveAttribute("aria-hidden", "false", { timeout: 30_000 });
  return editor;
}

/** Open a doc row and wait for its simple.doc editor to be foreground. */
async function openSimpledoc(page: Page, id: string): Promise<Locator> {
  await page.getByTestId(`row-${id}`).click();
  return expectActiveEditor(page, id);
}

/** Type into the editor body (places the caret first). */
async function typeInBody(page: Page, editor: Locator, text: string): Promise<void> {
  await prose(editor).click();
  await page.keyboard.type(text, KEY);
}

/** Mint a Clerk session token from the signed-in page for API calls. */
async function clerkToken(page: Page): Promise<string> {
  const t = await page.evaluate(async () => {
    const w = window as unknown as { Clerk?: { session?: { getToken(): Promise<string | null> } } };
    return (await w.Clerk?.session?.getToken()) ?? "";
  });
  expect(t, "expected a Clerk session token from the signed-in page").not.toBe("");
  return t;
}

test.describe("simple.docs", () => {
  test("create → type → persists to simple_docs → reopens on reload", async ({ page }) => {
    await openWorkspace(page);
    const id = await createSimpledoc(page);
    const editor = await openSimpledoc(page, id);

    const body = "The collab socket persists this to simple_docs.yjs_state.";
    await typeInBody(page, editor, body);

    // Server-side proof: the agent read API reads `content_json` /
    // `version` straight from the row the `store` hook writes. It only
    // moves off version 1 if a frame actually reached Hocuspocus.
    const token = await clerkToken(page);
    await expect
      .poll(
        async () => {
          const res = await page.request.get(`${API_BASE}/documents/${id}/simpledoc`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (!res.ok()) return { version: 0, markdown: "" };
          return (await res.json()) as { version: number; markdown: string };
        },
        { timeout: 30_000, message: "edit never reached simple_docs" }
      )
      .toMatchObject({ version: expect.any(Number), markdown: expect.stringContaining(body) });

    // Browser reload path: the same doc reopens, with the text.
    await page.reload();
    await openWorkspace(page);
    const reopened = simpledocEditor(page, id);
    await expect(reopened).toBeVisible({ timeout: 30_000 });
    await expect(prose(reopened)).toContainText(body, { timeout: 30_000 });
  });

  test("agent edit via POST /simpledoc/edit appears live in the open editor", async ({ page }) => {
    await openWorkspace(page);
    const id = await createSimpledoc(page);
    const editor = await openSimpledoc(page, id);
    await typeInBody(page, editor, "Base line. ");

    const token = await clerkToken(page);
    const marker = "AGENT-EDIT appended by POST while the editor is open";
    const res = await page.request.post(`${API_BASE}/documents/${id}/simpledoc/edit`, {
      headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
      data: { mode: "append", markdown: `\n\n${marker}` },
    });
    expect(res.status(), "edit route should accept the append").toBe(200);

    // The live-doc branch broadcasts the change to the connected editor.
    await expect(prose(editor)).toContainText(marker, { timeout: 20_000 });
  });

  test("Ctrl+N creates a simple.doc", async ({ page }) => {
    await openWorkspace(page);
    const posted = page.waitForResponse(
      (r) =>
        r.url().includes(`/workspaces/${WORKSPACE_ID}/documents`) &&
        r.request().method() === "POST",
      { timeout: 20_000 }
    );
    await page.locator("body").click();
    await page.keyboard.press("ControlOrMeta+n");
    const created = await posted;
    expect(created.status()).toBe(201);
    const doc = (await created.json()) as { id: string; format: string };
    expect(doc.format, "Ctrl+N should create a native simple.doc, not a Word doc").toBe(
      "simpledoc"
    );

    await expectActiveEditor(page, doc.id);
  });
});
