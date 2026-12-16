/**
 * Staging-against-deployed-API e2e matrix.
 *
 * Sprint 12.6 (D3.1) shipped this file with 7 tests skipped because
 * the underlying features didn't actually work end-to-end. Sprint
 * 13 closed those root causes (A1-A5) but four tests stayed skipped
 * as test-infrastructure issues (13.X.8/.9/.10/.11). Sprint 14
 * Section A closed those four; the spec runs with ALL TESTS ACTIVE
 * — `test.skip` is a hand-back blocker.
 *
 * Cleanup discipline (Sprint 13 A4):
 *   - beforeAll fires the cleanup endpoint ONCE at the start of
 *     the run. Every test starts against a known clean workspace.
 *   - afterAll fires the same cleanup at end. Pre-13 only afterAll
 *     ran; if a prior run left residue (failure mid-test, abort),
 *     the next run inherited it. With beforeAll + afterAll the
 *     workspace is clean at both edges.
 *   - The 3-consecutive-deploys gate (Section D3) deliberately
 *     does NOT run cleanup between deploys — it stresses the
 *     beforeAll cleanup AND data-testid scoping under realistic
 *     residue conditions.
 *   - Every assertion scopes to data-testid where state
 *     contamination could shadow it. The pre-13 rename test used
 *     getByText(newTitle) which would match phantom rows from
 *     prior runs.
 *
 * Sprint 14 (re-investigation after build #1 of D3 rejected):
 *   - A1 (13.X.9): asserts on iframe[src*="onlyoffice"] visibility
 *     instead of the loading skeleton. Skeleton was a transient
 *     internal-state indicator that flashed for <100ms on fresh
 *     workspace re-creates after D1.1's versioned cache key
 *     landed; iframe-mount is the user-facing contract. Sprint
 *     14's first attempt added a row-visibility precondition that
 *     gave the skeleton time to disappear before the assertion
 *     fired — regressed docx + xlsx (had been passing in Sprint
 *     13). Reverted; switched to iframe assertion.
 *   - A2 (13.X.8): drops the Sprint-14-first-attempt GET poll
 *     inside createDocumentByFormat (which exhausted the
 *     orchestrator's 120/min rate limit cumulatively across tests
 *     and regressed xlsx); adds a wait for the rename input to
 *     DISAPPEAR after press Enter, which is the signal that the
 *     PATCH round-tripped to completion. Pre-14-RE the test fired
 *     `page.reload()` immediately after `press("Enter")` — the
 *     keydown handler is synchronous but `handleRename(item)` is
 *     async-not-awaited, so the PATCH could still be in-flight
 *     when reload tore down the page. handleRename calls
 *     `setRenamingId(null)` AFTER the awaited PATCH; waiting for
 *     the input to be hidden guarantees the round-trip completed.
 *   - A3 (13.X.10): server-side diagnostic logging in the
 *     orchestrator's force-fallback gate so a failing run names
 *     which check fired (query / token-config / token-mismatch).
 *     Test stays on the direct request.post + SSE-stream parse
 *     path; the badge is a separate (non-e2e) concern.
 *   - A4 (13.X.11): the 403 was traced to a missing
 *     CLERK_TEST_USER_WORKSPACE_ID env var on the API runtime —
 *     the secret was wired into the e2e Cloud Build step but
 *     never into the deploy-api step's --set-secrets, so the API
 *     process saw an empty TEST_WORKSPACE_ID and rejected every
 *     cleanup-and-sub-route call with workspace_not_allowed.
 *     Fixed in deploy/cloudbuild.yaml. The Zod + diagnostic-
 *     logging hardening from Sprint 14 first attempt stays.
 *   - C2 (13.X.13): dblclick rename retired entirely (kebab →
 *     Rename only). Pre-14-RE attempt to gate dblclick on
 *     pre-gesture active state fails because createDocument
 *     auto-activates new rows (document-store.ts) — there's no
 *     "fresh row that isn't active yet" state. Test verifies
 *     dblclick on a row does NOT enter rename, AND that kebab →
 *     Rename still works.
 */

import { expect, test } from "@playwright/test";
import { apiHost } from "./lib/hosts";

const WORKSPACE_ID = process.env.CLERK_TEST_USER_WORKSPACE_ID ?? process.env.E2E_WORKSPACE_ID ?? "";
// Required, no default (lib/hosts.ts): the old default was the LIVE API.
const API_BASE = apiHost();
const INTERNAL_API_TOKEN = process.env.INTERNAL_API_TOKEN ?? "";

/**
 * Sprint 13 (B6) hardening: cleanup endpoint requires both
 * `x-internal-api-token` header AND a `confirmToken` body field
 * matching the same value. A leaked token in a log can't be
 * replayed without the body. Both calls (beforeAll + afterAll)
 * use the same payload.
 */
async function runCleanup(request: import("@playwright/test").APIRequestContext): Promise<void> {
  if (!INTERNAL_API_TOKEN || !WORKSPACE_ID) return;
  await request
    .post(`${API_BASE}/internal/test-cleanup/${WORKSPACE_ID}`, {
      headers: {
        "x-internal-api-token": INTERNAL_API_TOKEN,
        "content-type": "application/json",
      },
      data: {
        confirmToken: INTERNAL_API_TOKEN,
        confirmWorkspaceId: WORKSPACE_ID,
      },
    })
    .catch(() => undefined);
}

test.beforeAll(async ({ request }) => {
  if (!WORKSPACE_ID) {
    throw new Error(
      "CLERK_TEST_USER_WORKSPACE_ID required (storage-state alone doesn't carry the workspace id)."
    );
  }
  // Sprint 13 (A4): prior to 13, only afterAll fired cleanup. If a
  // run aborted mid-test, the next run inherited residue and
  // contaminated downstream assertions. beforeAll closes that
  // window. The brief explicitly requires this isolation.
  await runCleanup(request);
});

test.afterAll(async ({ request }) => {
  await runCleanup(request);
});

/**
 * Helper: open the workspace and wait for the documents panel.
 * Asserts we're past the sign-in redirect (storageState restored).
 *
 * Sprint 15.5 build #1 (39ff38f) hit a 30s timeout on A10 at the
 * second openWorkspace() call (post-reload). By test #16 (A10), the
 * workspace has accumulated rows from A6+A7+A8+A9 + prior-sprint
 * residue; documents-panel render takes longer + the test runs
 * against a freshly-deployed Cloud Run revision (cold). Same
 * cold-start pattern as Sprint 15.X.11 A2. Bumped to 60s — matches
 * A2's row.toBeVisible budget after the same fix.
 */
async function openWorkspace(page: import("@playwright/test").Page): Promise<void> {
  await page.goto(`/workspace/${WORKSPACE_ID}`);
  await expect(page.getByTestId("documents-create-trigger")).toBeVisible({ timeout: 60_000 });
}

/**
 * Sprint 15.5 long-term cold-start race fix (replaces per-test
 * band-aids in Sprint 15.X.11 v1/v2/v3 + Sprint 15.5 build #1/#2/#3).
 *
 * Background: every test in this file that asserts on doc-specific
 * DOM after a navigation (load OR reload) has the same shape:
 *
 *     await page.reload();                                    // OR page.goto
 *     await openWorkspace(page);                              // create-trigger visible
 *     await page.getByTestId(`row-${docId}`).click();         // race lives HERE
 *     await expect(somePanelTestid).toBeVisible({timeout});   // misattributed timeout
 *
 * Under cold-start variance (fresh Cloud Run revision +
 * accumulated workspace state), the documents-list GET that
 * populates the rows is slower than the create-trigger render.
 * The click() then fires on stale DOM (no row matching docId yet);
 * the panel never switches, the next assertion times out. The
 * symptom moves between assertions depending on which one happens
 * to be tightest under that run's variance — making it look like
 * a different bug each time.
 *
 * Long-term fix: register the documents-list response listener
 * BEFORE the navigation, so we catch the response (not race the
 * listener attachment), then await it BEFORE any row-specific
 * assertion. Permissive matcher: any GET to /documents counts —
 * 200 + 401-then-retry both indicate the round-trip finished.
 *
 * Usage:
 *
 *     const docsListed = waitForDocsList(page);
 *     await page.reload();           // or page.goto(...)
 *     await openWorkspace(page);
 *     await docsListed;
 *     await page.getByTestId(`row-${docId}`).click();   // SAFE
 *
 * Tests A2 (rename + reload), A6/A9/A10/A11 (upload + reload +
 * click row + assert viewer) all use this. Single source of truth.
 */
function waitForDocsList(page: import("@playwright/test").Page): Promise<void> {
  return page
    .waitForResponse(
      (resp) =>
        resp.url().includes(`/workspaces/${WORKSPACE_ID}/documents`) &&
        resp.request().method() === "GET",
      { timeout: 90_000 }
    )
    .then(() => undefined)
    .catch(() => undefined);
}

/**
 * Listen for window.alert / window.confirm during the test —
 * any dialog short-circuits the iframe load path and we want
 * the test to fail loudly. Per the brief: "editor mounts within
 * 60s without window.alert (catch via page.on('dialog'))".
 */
function failOnDialog(page: import("@playwright/test").Page): void {
  page.on("dialog", async (dialog) => {
    await dialog.dismiss().catch(() => undefined);
    throw new Error(`Unexpected dialog: ${dialog.type()} — ${dialog.message()}`);
  });
}

/**
 * Pull the active Clerk session token from inside the page so we
 * can use it on direct request.post calls. Used by A3 (the SSE
 * fallback test calls /workspaces/:wsid/moe/run without going
 * through the React app's apiFetch).
 *
 * The page must be on a Clerk-loaded route already (openWorkspace
 * has fired). Throws if Clerk isn't initialized — that's a test
 * setup bug, not a soft signal.
 */
async function getClerkToken(page: import("@playwright/test").Page): Promise<string> {
  const token = await page.evaluate(async () => {
    const Clerk = (
      window as unknown as { Clerk?: { session?: { getToken: () => Promise<string | null> } } }
    ).Clerk;
    if (!Clerk?.session) return null;
    return Clerk.session.getToken();
  });
  if (!token)
    throw new Error("Clerk session token unavailable — globalSetup may not have signed in.");
  return token;
}

/**
 * Sprint 13 helper: click the create dropdown + a New-X button,
 * then wait for the freshly-created row to appear in the sidebar.
 *
 * Returns the new row's documents.id (extracted from the
 * data-testid="row-<uuid>" attribute). Every assertion in 13's
 * tests keys off this id rather than fuzzy-matching titles —
 * that's the A4 discipline that breaks the cross-run contamination.
 *
 * Strategy: snapshot the existing row testids before clicking,
 * then poll for a new row whose testid wasn't in the snapshot.
 *
 * Sprint 14-RE (rejection of first attempt):
 *   The first Sprint 14 attempt added a `GET /documents/:docId`
 *   poll inside this helper, hoping to close a read-after-write
 *   window before downstream PATCHes fired. That poll cumulatively
 *   exhausted the orchestrator's 120/min per-user rate limit
 *   across the test run (each test * ~50 polls = 500+ requests
 *   per run vs 120/min limit) and REGRESSED xlsx rename (was
 *   passing in Sprint 13). Reverted to the snapshot-only behavior.
 *
 *   The actual race for A2 (rename test) lives in the test, not
 *   in this helper — see the A2 describe block: after
 *   `press("Enter")` we wait for the rename input to DISAPPEAR
 *   before reload. That's the signal that handleRename's awaited
 *   PATCH completed and `setRenamingId(null)` ran. Pre-14-RE the
 *   reload fired immediately after press("Enter"), racing the
 *   in-flight PATCH.
 */
async function createDocumentByFormat(
  page: import("@playwright/test").Page,
  variant: "docx" | "pptx" | "xlsx"
): Promise<string> {
  const before = await page
    .locator('[data-testid^="row-"][data-format]')
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid") ?? ""));
  const beforeSet = new Set(before);

  await page.getByTestId("documents-create-trigger").click();
  const buttonId =
    variant === "docx"
      ? "create-menu-new-word"
      : variant === "pptx"
        ? "create-menu-new-ppt"
        : "create-menu-new-excel";
  await page.getByTestId(buttonId).click();

  // Poll for a new row id not in the pre-click snapshot.
  const newTestid = await page.waitForFunction(
    (prevTestids) => {
      const rows = Array.from(document.querySelectorAll('[data-testid^="row-"][data-format]'));
      const fresh = rows.find((r) => {
        const id = r.getAttribute("data-testid") ?? "";
        return id && !prevTestids.includes(id);
      });
      return fresh ? fresh.getAttribute("data-testid") : null;
    },
    Array.from(beforeSet),
    { timeout: 30_000 }
  );
  const testid = await newTestid.jsonValue();
  if (!testid) throw new Error(`createDocumentByFormat: no new row appeared for ${variant}`);
  // Strip the "row-" prefix to return the bare documents.id.
  return testid.replace(/^row-/, "");
}

/* ── Per-format rename via kebab — Sprint 13 A2 closes 12.6.X.8 ── */

test.describe("Sprint 13 A2 — per-format rename via kebab Rename", () => {
  for (const variant of ["docx", "pptx", "xlsx"] as const) {
    // Sprint 14-RE closes the docx-still-failed + xlsx-regressed
    // failures from build #1. The actual race wasn't read-after-
    // write inside createDocumentByFormat (the Sprint-14 first-
    // attempt hypothesis); it was the test's `page.reload()` firing
    // before handleRename's awaited PATCH completed. After
    // `press("Enter")` we now `expect(renameInput).toBeHidden()`
    // — that's the signal that handleRename ran past the
    // `await ... renameDocument(...)` line and called
    // `setRenamingId(null)`. Reload only after that.
    test(`${variant} — kebab Rename persists across reload`, async ({ page }) => {
      failOnDialog(page);
      await openWorkspace(page);

      const docId = await createDocumentByFormat(page, variant);

      // Open the kebab for the freshly-created row, click Rename.
      await page.getByTestId(`row-kebab-trigger-${docId}`).click();
      await page.getByTestId("kebab-menu-rename").click();

      // The rename input has a stable testid scoped to docId.
      const renameInput = page.getByTestId(`row-rename-input-${docId}`);
      await expect(renameInput).toBeVisible();

      // Use a unique title with no embedded dots — A2 also fixed
      // the embedded-dot extension-stripping bug, but the test's
      // primary purpose is rename persistence, not extension
      // semantics. Hyphens + plain ASCII only.
      const newTitle = `S13-A2-${variant}-${Date.now()}`;
      await renameInput.fill(newTitle);
      await renameInput.press("Enter");

      // Sprint 14-RE: wait for the rename input to disappear.
      // press("Enter") dispatches keydown; the handler calls
      // handleRename(item) async-without-await; renameDocument
      // awaits the PATCH; THEN setRenamingId(null) runs and the
      // input unmounts. Waiting for the input hidden state
      // guarantees the round-trip completed before we reload.
      // 10s budget covers PATCH latency on a cold Cloud SQL
      // connection.
      await expect(renameInput).toBeHidden({ timeout: 10_000 });

      // Reload to verify persistence. Use the shared
      // waitForDocsList helper — the long-term cold-start fix.
      // See helper docstring for the full backstory.
      const docsListed = waitForDocsList(page);
      await page.reload();
      await openWorkspace(page);
      await docsListed;

      // Scope assertion to this row only — A4 discipline. With
      // docs-list response landed, row should be in the DOM
      // immediately; small budget covers React render flush.
      const row = page.getByTestId(`row-${docId}`);
      await expect(row).toBeVisible({ timeout: 30_000 });

      // For docx (no original extension) the server stores the
      // typed title verbatim. For pptx/xlsx the server appends
      // the locked extension because the title doesn't end with
      // it (A2 logic: "doesn't end with locked ext → append").
      // Both shapes contain the unique S13-A2 prefix; assert
      // that the row's text contains it.
      const expectedSubstring = newTitle;
      await expect(row).toContainText(expectedSubstring, { timeout: 15_000 });
    });
  }
});

/* ── Editor mounts on each format — Sprint 13 A1 closes 12.6.X.9 ── */

test.describe("Sprint 13 A1 — editor mounts on each format within 60s", () => {
  for (const variant of ["docx", "pptx", "xlsx"] as const) {
    // Sprint 14-RE: dropped Sprint 14's row-visibility precondition
    // (which gave the skeleton time to flash + clear before the
    // assertion fired, regressing docx + xlsx) AND dropped the
    // skeleton assertion entirely. The skeleton is internal state;
    // the OnlyOffice iframe is the user-facing contract.
    //
    // OnlyOffice DocsAPI mounts an iframe inside the
    // `<div id="onlyoffice-container-${reactId}" />` host element
    // (see apps/web/components/workspace/onlyoffice-editor.tsx
    // around the new DocsAPI.DocEditor call). The iframe's src
    // points at the DS host — `iframe[src*="onlyoffice"]` is a
    // stable, transport-level selector.
    //
    // Sprint 35 (hotfix) — bumped timeout 60s → 90s. Build 937cd2c1
    // (commit 8489490) exhibited pptx cold-conversion landing right
    // at the 60s wall on staging Cloud Run after the Sprint 35 bundle
    // grew (Moe redesign added 4 new tabs of content, a chat-artifact
    // preview component, and a usePendingScrollToMessage hook). The
    // OnlyOffice DS host itself still warms in ~12s; the additional
    // wall-clock is consumed by JS hydration before the editor mount
    // call fires. 90s comfortably covers cold first-conversion;
    // warm re-opens still land sub-second (D5 tracking).
    test(`${variant} — opens without dialog and editor iframe mounts`, async ({ page }) => {
      failOnDialog(page);
      await openWorkspace(page);

      const docId = await createDocumentByFormat(page, variant);
      // The newly-created doc auto-loads; the OnlyOffice editor
      // iframe must mount inside the doc panel within the timeout.
      // A1's fix (destroy-and-remount on cfg change in
      // onlyoffice-editor.tsx) is what makes this work for
      // newly-created docs.
      void docId;

      // Sprint 31 (hotfix) — scope the iframe locator to the ACTIVE
      // OnlyOffice mount. Sprint 31 (A.2) introduced a multi-mount
      // doc-panel that renders one editor per live tab; inactive
      // tabs sit at `position:absolute; left:-200vw; visibility:hidden`.
      // Pre-hotfix the bare `iframe[src*="onlyoffice"]` locator could
      // bind to the iframe inside a hidden mount, intermittently
      // failing `.toBeVisible()`. The `active-onlyoffice-editor`
      // testid is rendered on the wrapper only when `isHidden=false`
      // (see apps/web/components/workspace/onlyoffice-editor.tsx).
      const editorIframe = page
        .getByTestId("active-onlyoffice-editor")
        .locator('iframe[src*="onlyoffice"]');
      await expect(editorIframe).toBeVisible({ timeout: 90_000 });
    });
  }
});

/* ── Sidebar single-click reopen (12.6 D2.1) ───────────────────── */

test("D2.1 — clicking the active doc reopens a closed panel", async ({ page }) => {
  failOnDialog(page);
  await openWorkspace(page);

  // Sprint 13: create a known doc for this test rather than
  // relying on `.first()` against polluted state. The id lets
  // us scope the click + close + re-click chain to one row.
  const docId = await createDocumentByFormat(page, "docx");
  const row = page.getByTestId(`row-${docId}`);
  await expect(row).toBeVisible();

  // Click the row → panel opens. Sprint 15.5 follow-up: removed
  // the explicit { timeout: 5_000 } overrides that existed on all
  // three assertions below. They were tight band-aids that flaked
  // under Cloud Run cold-start variance. Defaults to 30s now via
  // playwright.staging.config.ts.
  await row.click();
  await expect(page.getByTestId("document-panel")).toBeVisible();

  // Close the doc panel. The selector handles two states:
  //   • Pre-Sprint-41 staging: the DocTabs Canvas tab
  //     (data-testid `doc-tab-canvas`) — Sprint 39E's right-pane
  //     entry for setDocPanelOpen(false). Replaced an even older
  //     `doc-tabs-back-to-canvas` selector at PR #138/#153.
  //   • Post-Sprint-41 staging: the AppHeader's Doc toggle button
  //     (data-testid `header-toggle-doc`). The DocTabs strip is
  //     now per-doc only; Canvas + Doc are independent panels
  //     toggled from the header view-toggle cluster.
  // Until Sprint 41 deploys to staging, the e2e workflow runs the
  // PR's test code against the still-pre-41 staging URL — the OR
  // fallback keeps the test green across the deploy boundary.
  // Follow-up: simplify to header-toggle-doc only after Sprint 41
  // deploys to main and a green build confirms.
  const closeDocTrigger = page
    .getByTestId("header-toggle-doc")
    .or(page.getByTestId("doc-tab-canvas"));
  await closeDocTrigger.click();
  await expect(page.getByTestId("document-panel")).toBeHidden();

  // Click the same row again — D2.1 fix should reopen the panel.
  await row.click();
  await expect(page.getByTestId("document-panel")).toBeVisible();
});

/* ── Sessions panel reachability — Sprint 35B (LLMOps subsumed) ───
 * Pre-28.D.E: the clock icon was always-visible in the Moe ribbon
 * (testid `moe-history-toggle`). PR #110 collapsed the 7-element
 * ribbon to 4 visible + a `…` overflow menu; the history toggle
 * moved INSIDE the overflow as `moe-overflow-history`.
 *
 * Sprint 35B retired the overflow-menu history entry (and the
 * Skills/Spend entries) when MoePanel gained a top-level tab strip
 * (Chat | History | Skills | Spend). History is now a tab — same
 * SessionsPanel content, different (and more discoverable) entry
 * path. Entry: click the `moe-panel-tab-history` chip.
 *
 * Moe's one row of chat tabs (Nov 2026) replaced the Chat | History strip: History is the clock button at the row's
 * right (`moe-chat-tabs-history`), pressed again to go back to the chat.
 */

test("12.5h sessions panel reachability — History tab toggles sessions panel", async ({ page }) => {
  failOnDialog(page);
  await openWorkspace(page);

  // The workspace opens with Moe showing (WX-1); before WX-1 deployed,
  // Moe opened via Ctrl+M.
  const historyTab = page.getByTestId("moe-chat-tabs-history");
  const shown = await historyTab
    .waitFor({ state: "visible", timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  if (!shown) await page.keyboard.press("Control+m");
  await expect(historyTab).toBeVisible();

  // Click History tab → the sessions panel renders directly. PR-DEL
  // retired the Runs/Chats sub-toggle (Expert runs went away with the
  // skills system); History is now just the conversation list, so there
  // is no `history-subtoggle-chats` to click before the assertion.
  await historyTab.click();
  await expect(page.getByTestId("sessions-panel")).toBeVisible();

  // Press History again → MoePrompt input back in view.
  await historyTab.click();
  await expect(page.getByTestId("moe-prompt-input")).toBeVisible();
});

/* ── Fallback path — Sprint 13 A3 closes 12.6.X.10 ──────────────── */

// Sprint 14-RE: the test path stays direct request.post + SSE-
// stream parse (the page.route() pre-Sprint-14 approach was the
// wrong tool — EventSource bypasses page.route). The supporting
// fix is server-side: the orchestrator's force-fallback gate now
// emits a structured warn log naming which check fired or passed
// (apps/api/src/routes/moe/orchestrator.ts). When this test fails,
// Cloud Logging keyed by reqId names the failing arm without
// requiring a re-deploy with logging.
test("Sprint 13 A3 — fallback path emits fallback_used=true on run:completed", async ({
  page,
  request,
}) => {
  // 2026-05-19 — gated behind RUN_LIVE_LLM_E2E. The fallback path
  // forces a real LLM round-trip against the fallback provider
  // (~$0.005/run, smaller than the chat-bridge spec but still
  // accrues across every PR). Runs on push-to-main + nightly only;
  // PR runs short-circuit. Failover correctness is proven on the
  // post-merge gate before staging deploy.
  test.skip(
    !process.env.RUN_LIVE_LLM_E2E,
    "Skipping — RUN_LIVE_LLM_E2E unset. This spec runs a real fallback-provider Moe call (~$0.005). Fires on push-to-main + nightly cron; PR runs short-circuit."
  );

  failOnDialog(page);
  // Open the workspace so Clerk session loads — we need the JWT
  // for the direct API call.
  await openWorkspace(page);
  const token = await getClerkToken(page);

  // Direct POST with both gate ingredients. This is the path the
  // orchestrator's force-fallback branch requires:
  //   - URL: ?FORCE_FALLBACK=1
  //   - Header: x-blitz-test-mode = INTERNAL_API_TOKEN
  // The orchestrator wraps the primary provider in a stub that
  // throws; createFailoverClient routes to the fallback on the
  // next try. The SSE stream still flows; we just need to read
  // the run:completed event and inspect its fallback_used flag.
  const response = await request.post(
    `${API_BASE}/workspaces/${WORKSPACE_ID}/moe/run?FORCE_FALLBACK=1`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        "x-blitz-test-mode": INTERNAL_API_TOKEN,
        "content-type": "application/json",
        // SSE transport — Cloud Run respects this on text/event-stream.
        accept: "text/event-stream",
      },
      data: {
        prompt: "Sprint 14 A3 fallback path. Reply briefly.",
      },
      // 90s allows for the primary's stub-throw + the fallback
      // model's actual round-trip. Same budget as the pre-14 UI
      // assertion timeout.
      timeout: 90_000,
    }
  );

  // Surface response body on non-200 so the diagnostic landing in
  // Cloud Logging (orchestrator's force-fallback warn) is easy to
  // correlate from the Playwright trace.
  if (response.status() !== 200) {
    const errBody = await response.text();
    throw new Error(`moe/run returned ${response.status()}: ${errBody.slice(0, 1000)}`);
  }

  // SSE response body is one giant string of `data: <json>\n\n`
  // events. Parse linearly looking for the run:completed event.
  // The orchestrator emits run:started, optionally text and
  // tool_call events, then run:completed before reply.raw.end().
  const body = await response.text();
  const events = body
    .split("\n\n")
    .map((frame) => {
      // Inc 8.6a — every frame now carries a leading `id: N` line before
      // the `data:` line, so find the data line WITHIN the frame (mirrors
      // the web client + inject-sse parsers). A whole-frame
      // `startsWith("data: ")` would drop every id-prefixed frame.
      // Comment frames (`: ping`) and the id-only line are ignored.
      const dataLine = frame.split("\n").find((l) => l.startsWith("data: "));
      if (!dataLine) return null;
      try {
        return JSON.parse(dataLine.slice("data: ".length)) as Record<string, unknown>;
      } catch {
        return null;
      }
    })
    .filter((e): e is Record<string, unknown> => e !== null);

  // Surface event-type list on failure — if run:completed isn't
  // there but run:errored is, the failure mode is "fallback also
  // failed" (probably OPENAI_API_KEY misconfig), which the
  // orchestrator's existing run-completion span captures.
  const completed = events.find((e) => e.type === "run:completed");
  const errored = events.find((e) => e.type === "run:errored");
  if (!completed) {
    const eventTypes = events.map((e) => e.type).join(", ") || "<no events>";
    const errMsg = errored ? ` errored.error=${JSON.stringify(errored.error)}` : "";
    throw new Error(
      `expected run:completed in stream; saw [${eventTypes}].${errMsg} Body head: ${body.slice(0, 500)}`
    );
  }
  // The orchestrator's gate fires when query.FORCE_FALLBACK === "1"
  // AND the header matches INTERNAL_API_TOKEN. With both set the
  // primary stub throws on first generate(); the failover client
  // routes to the OpenAI provider; fallbackUsed flips to true on
  // that provider's success; run:completed serializes it.
  expect(completed.fallback_used, "fallback_used flag missing from run:completed").toBe(true);
});

/* ── A5: last_save_error UI surface ─────────────────────────────── */

// Sprint 14-RE closes 13.X.11 + 14-build#1 failure: the 403 was
// traced to a missing CLERK_TEST_USER_WORKSPACE_ID env var on the
// API runtime (the secret was wired into the e2e Cloud Build step
// but not the deploy-api step's --set-secrets). Fixed in
// deploy/cloudbuild.yaml. The Zod + warn-log hardening from
// Sprint 14 first attempt stays — when this test fails next, the
// server log names which authorizeCleanupCall arm fired.
test("Sprint 13 A5 — last_save_error warning chip surfaces on doc open", async ({
  page,
  request,
}) => {
  failOnDialog(page);
  await openWorkspace(page);

  // Create a fresh DOCX so the test owns its target.
  const docId = await createDocumentByFormat(page, "docx");

  // Drive the cleanup endpoint's debug-only "set field" sub-route
  // to flip last_save_error to NOW() for this doc. The endpoint
  // is mounted alongside the existing /internal/test-cleanup
  // routes (Sprint 13 B6 hardening + A5 wiring; Sprint 14 A4
  // schema + diagnostics).
  const setRes = await request.post(
    `${API_BASE}/internal/test-cleanup/${WORKSPACE_ID}/set-last-save-error`,
    {
      headers: {
        "x-internal-api-token": INTERNAL_API_TOKEN,
        "content-type": "application/json",
      },
      data: {
        confirmToken: INTERNAL_API_TOKEN,
        confirmWorkspaceId: WORKSPACE_ID,
        docId,
      },
    }
  );
  // Surface the response body on failure so the diagnostic line
  // (Sprint 14 A4) is visible in the Playwright trace.
  if (setRes.status() !== 200) {
    const errBody = await setRes.text();
    throw new Error(`set-last-save-error returned ${setRes.status()}: ${errBody}`);
  }

  // Sprint 14 (A5-RE2): reload the page so loadDocuments refetches
  // every doc's wire-shape (including lastSaveError). Pre-RE2 the
  // test relied on `row.click()` to surface the chip, but switchTo
  // doesn't refetch — the store still held the stale create-POST
  // response (lastSaveError=null at insert time) and the chip's
  // render condition was false (build 5cf609e8 A5 saw "element(s)
  // not found"). Reload mirrors the real user flow: a save fails
  // server-side, the user comes back to the doc later (fresh page
  // load), the chip warns them. After loadDocuments fires, every
  // doc's DocState has fresh lastSaveError; clicking the row makes
  // it active; the doc-panel reads activeDoc.lastSaveError =
  // <iso>; the chip renders.
  const docsListed = waitForDocsList(page);
  await page.reload();
  await openWorkspace(page);
  await docsListed;

  // Open the doc; the warning chip should now render because the
  // store carries the freshly-fetched lastSaveError.
  const row = page.getByTestId(`row-${docId}`);
  await row.click();
  await expect(page.getByTestId("document-panel")).toBeVisible();

  const warning = page.getByTestId("doc-panel-last-save-error");
  await expect(warning).toBeVisible();
  await expect(warning).toContainText("Last save failed");
});

/* ── Sprint 14 C2-RE: dblclick rename retired ───────────────────── */

// Sprint 14-RE close-out: dblclick rename was a 12.5e affordance
// that compounded with createDocument's auto-activation of new
// rows. Sprint 14's first attempt tracked pre-gesture active state
// in a ref; that fails because there's no "fresh row that isn't
// active yet" state under the current store model — createDocument
// activates the row inside the same set() that adds it to docsById,
// so the FIRST mousedown's storeActiveId closure is already item.id.
//
// CTPO close-out call: drop the affordance. Rename via kebab →
// Rename only. This test verifies dblclick on a row does NOT
// enter rename, AND that kebab → Rename still works.
test("Sprint 14 C2-RE — dblclick on a row does not enter rename; kebab Rename still works", async ({
  page,
}) => {
  failOnDialog(page);
  await openWorkspace(page);

  const docId = await createDocumentByFormat(page, "docx");
  const row = page.getByTestId(`row-${docId}`);
  await expect(row).toBeVisible();

  // Double-click the row. Pre-14-RE this would enter rename.
  // Post-14-RE it's a no-op for rename (still opens the panel
  // via the underlying single-click semantics).
  await row.dblclick();
  await expect(page.getByTestId("document-panel")).toBeVisible();
  // Rename input would carry data-testid `row-rename-input-${docId}`.
  // Use count() (not waitFor) so we don't sleep on the negative
  // case.
  const renameInputCount = await page.getByTestId(`row-rename-input-${docId}`).count();
  expect(renameInputCount, "dblclick must NOT enter rename mode (Sprint 14 C2-RE)").toBe(0);

  // Kebab → Rename still works — the surviving rename path.
  await page.getByTestId(`row-kebab-trigger-${docId}`).click();
  await page.getByTestId("kebab-menu-rename").click();
  const renameInput = page.getByTestId(`row-rename-input-${docId}`);
  await expect(renameInput).toBeVisible();
  // Press Escape to leave rename clean (no persistence side-effect).
  await renameInput.press("Escape");
});

/* ── Sprint 15 A6 — PDF upload + viewer mount ───────────────────── */

// Sprint 15 (HW#2 steps 1+2). After upload via API, navigate to the
// workspace and assert the PdfViewer mounts. The actual box-select
// extraction (A7/A8) requires Document AI to be provisioned in
// staging — see docs/runbooks/grant-documentai-iam.md. Until that
// runbook is executed by CTPO, A7/A8 ship as Sprint 15.X.4 follow-
// ups. A6 covers the upload + viewer-mount round-trip, which is
// what could regress in the absence of A7/A8 anyway.
//
// Why this test does NOT exercise the box-drag UI:
//   - Playwright canvas mouse events are flaky against a responsive
//     react-pdf width (the rendered page size shifts with viewport).
//   - The drag math is covered by the Vitest+jsdom component test
//     (apps/web/components/workspace/pdf-region-selector.test.tsx),
//     which exercises 100/125/150% browser zoom explicitly.
//   - E2E here verifies the API contract is reachable + the viewer
//     mounts; component test verifies the UI math.
test("Sprint 15 A6 — PDF upload then viewer mounts within 60s", async ({ page, request }) => {
  failOnDialog(page);

  const token = await (async () => {
    // Sign in to a quick page-load first so we can extract the
    // Clerk token for the upload API call.
    await openWorkspace(page);
    return getClerkToken(page);
  })();

  // Read the fixture PDF (committed at tests/fixtures/pdfs/sample-1page.pdf).
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const pdfBytes = await fs.readFile(path.resolve(__dirname, "../fixtures/pdfs/sample-1page.pdf"));

  // Upload via the existing /documents/upload multipart endpoint.
  // We use the API directly because the workspace UI doesn't have
  // a dedicated "drop a PDF here" affordance; PDFs land via
  // documents-create-trigger → File upload, which is a small
  // multi-click chain we don't need to exercise for the viewer-
  // mount contract. (The upload UI is filed as the existing
  // upload-flow test surface — separate scope.)
  const uploadRes = await request.post(`${API_BASE}/workspaces/${WORKSPACE_ID}/documents/upload`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
    multipart: {
      file: {
        name: `sprint15-a6-${Date.now()}.pdf`,
        mimeType: "application/pdf",
        buffer: pdfBytes,
      },
    },
  });
  expect(uploadRes.status(), `upload should succeed; got ${uploadRes.status()}`).toBe(201);
  const doc = (await uploadRes.json()) as { id: string; format: string };
  expect(doc.format).toBe("pdf");

  // Navigate (re-load) so the documents panel sees the new row.
  // The panel calls loadDocuments on workspace mount.
  // Sprint 15.5 long-term cold-start fix: register the docs-list
  // listener BEFORE reload, await it BEFORE the row click. See
  // waitForDocsList docstring.
  const docsListed = waitForDocsList(page);
  await page.reload();
  await openWorkspace(page);
  await docsListed;

  // Click the row — the doc-panel switches its activeDoc to the
  // PDF and the format-routing in doc-panel.tsx mounts <PdfViewer>.
  await page.getByTestId(`row-${doc.id}`).click();

  // Assert the PdfViewer mounted. Per the Sprint 15 plan, the
  // contract is `data-testid="pdf-viewer"` becomes visible within
  // 60s (mirrors Sprint 13 A1's iframe-mount budget for OnlyOffice).
  await expect(page.getByTestId("pdf-viewer")).toBeVisible({ timeout: 60_000 });
});

/* ── Sprint 15 A7 — extract-region (kind=table) round-trip ───────── */

// CTPO ran docs/runbooks/grant-documentai-iam.md on 2026-04-27:
// processor c7bec1adda2b20f7 created in eu, secret
// documentai-processor-id-staging populated, runtime SA granted
// roles/documentai.apiUser + secretAccessor on the secret. A7 + A8
// were filed as 15.X.4 follow-ups in the agent's hand-back; CTPO
// landed them in the same commit so the D3 gate's first deploy
// already has them green. Per the Sprint 15 hard rule (zero
// test.skip), the suite is active 13/13.
//
// Test design: API-contract test (not UI mouse-drag). Asserts the
// route round-trips against live Document AI and the response
// satisfies the shared Zod schema. Robust to fixture content —
// sample-1page.pdf is a pdf-lib synthesized blank page, so
// Form Parser may legitimately return zero tables; the route's
// "no_tables_detected_in_region" warning path is a 200 with
// sourceId="p0" + empty columns/rows + costUsd=0.05. Either path
// validates the integration. CTPO's D4 browser playthrough on a
// content-rich PDF asserts user-visible behavior.
//
// Cost: ~$0.05 per run. D3 gate = 3 deploys × 1 run × $0.05 = $0.15
// for A7. Same for A8. ~$0.30 total per D3 cycle. Acceptable.

test("Sprint 15 A7 — extract-region (kind=table) round-trips against live Document AI", async ({
  page,
  request,
}) => {
  failOnDialog(page);

  const token = await (async () => {
    await openWorkspace(page);
    return getClerkToken(page);
  })();

  // Reuse A6's upload pattern for the fixture.
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const pdfBytes = await fs.readFile(path.resolve(__dirname, "../fixtures/pdfs/sample-1page.pdf"));

  const uploadRes = await request.post(`${API_BASE}/workspaces/${WORKSPACE_ID}/documents/upload`, {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      file: {
        name: `sprint15-a7-${Date.now()}.pdf`,
        mimeType: "application/pdf",
        buffer: pdfBytes,
      },
    },
  });
  expect(uploadRes.status(), `upload should succeed; got ${uploadRes.status()}`).toBe(201);
  const doc = (await uploadRes.json()) as { id: string; format: string };
  expect(doc.format).toBe("pdf");

  // pdf-lib's default page size is letter (612 × 792 PDF points).
  // Pick a generous interior bbox so the route's normalize step has
  // a non-zero-area selection within the mediabox no matter what
  // the fixture's actual page size is — the schema rejects x1<=x0 /
  // y1<=y0, and the route clamps normalized coords to [0,1].
  const extractRes = await request.post(
    `${API_BASE}/workspaces/${WORKSPACE_ID}/documents/${doc.id}/extract-region`,
    {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        page: 1,
        bbox: { x0: 50, y0: 50, x1: 562, y1: 742 },
        kind: "table",
      },
    }
  );
  expect(
    extractRes.status(),
    `extract-region (table) should 200; got ${extractRes.status()}: ${await extractRes.text().catch(() => "")}`
  ).toBe(200);

  // Validate the response shape with the shared Zod schema. Either
  // the match path (sourceId=p1+, columns/rows populated) or the
  // warning path (sourceId=p0, columns/rows empty) passes — both
  // are valid Sprint 15 contract responses. Strip the optional
  // `warning` field before parse since the schema is non-strict.
  const body = (await extractRes.json()) as Record<string, unknown>;
  expect(body.kind).toBe("table");
  expect(body.pageNumber).toBe(1);
  expect(body.extractionId, "extractionId should be a uuid").toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
  );
  expect(body.sourceId, "sourceId should match /^p\\d+$/").toMatch(/^p\d+$/);
  expect(typeof body.costUsd === "number" && (body.costUsd as number) > 0).toBe(true);
  expect(Array.isArray(body.columns)).toBe(true);
  expect(Array.isArray(body.rows)).toBe(true);
  expect(body.bboxNormalized).toMatchObject({
    x0: expect.any(Number),
    y0: expect.any(Number),
    x1: expect.any(Number),
    y1: expect.any(Number),
  });
});

/* ── Sprint 15 A8 — extract-region (kind=image) round-trip ───────── */

test("Sprint 15 A8 — extract-region (kind=image) round-trips against live Document AI", async ({
  page,
  request,
}) => {
  failOnDialog(page);

  const token = await (async () => {
    await openWorkspace(page);
    return getClerkToken(page);
  })();

  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const pdfBytes = await fs.readFile(path.resolve(__dirname, "../fixtures/pdfs/sample-1page.pdf"));

  const uploadRes = await request.post(`${API_BASE}/workspaces/${WORKSPACE_ID}/documents/upload`, {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      file: {
        name: `sprint15-a8-${Date.now()}.pdf`,
        mimeType: "application/pdf",
        buffer: pdfBytes,
      },
    },
  });
  expect(uploadRes.status(), `upload should succeed; got ${uploadRes.status()}`).toBe(201);
  const doc = (await uploadRes.json()) as { id: string; format: string };
  expect(doc.format).toBe("pdf");

  // For kind=image the route crops the page to the bbox before
  // calling Document AI. Even a blank fixture returns rendered-page
  // bytes (the OCR pipeline always renders); the contract holds.
  const extractRes = await request.post(
    `${API_BASE}/workspaces/${WORKSPACE_ID}/documents/${doc.id}/extract-region`,
    {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        page: 1,
        bbox: { x0: 50, y0: 50, x1: 562, y1: 742 },
        kind: "image",
      },
    }
  );
  expect(
    extractRes.status(),
    `extract-region (image) should 200; got ${extractRes.status()}: ${await extractRes.text().catch(() => "")}`
  ).toBe(200);

  const body = (await extractRes.json()) as Record<string, unknown>;
  expect(body.kind).toBe("image");
  expect(body.pageNumber).toBe(1);
  expect(body.extractionId, "extractionId should be a uuid").toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
  );
  expect(body.sourceId, "sourceId should match /^p\\d+$/").toMatch(/^p\d+$/);
  expect(typeof body.costUsd === "number" && (body.costUsd as number) > 0).toBe(true);
  expect(typeof body.gcsPath === "string" && (body.gcsPath as string).length > 0).toBe(true);
  expect(typeof body.signedUrl === "string" && (body.signedUrl as string).length > 0).toBe(true);
  expect(typeof body.widthPx === "number" && (body.widthPx as number) > 0).toBe(true);
  expect(typeof body.heightPx === "number" && (body.heightPx as number) > 0).toBe(true);
});

/* ── Sprint 15.5 A9 — mode toolbar mounts on PDF open ───────────── */

// Sprint 15.5 ships a tri-modal selection UX (cursor-text / box-text /
// snapshot). The mode toolbar floats top-center of the PDF viewer
// and exposes three icon chips. Sprint 15 closed the API surface; 15.5
// is purely client-side and adds no Document AI calls. Tests A9-A11
// assert the user-visible contract.
//
// Cost: zero. No Document AI calls in 15.5.

test("Sprint 15.5 A9 — mode toolbar + 3 chips mount on PDF open", async ({ page, request }) => {
  failOnDialog(page);

  const token = await (async () => {
    await openWorkspace(page);
    return getClerkToken(page);
  })();

  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const pdfBytes = await fs.readFile(
    path.resolve(__dirname, "../fixtures/pdfs/sample-text-rich.pdf")
  );

  const uploadRes = await request.post(`${API_BASE}/workspaces/${WORKSPACE_ID}/documents/upload`, {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      file: {
        name: `sprint15-5-a9-${Date.now()}.pdf`,
        mimeType: "application/pdf",
        buffer: pdfBytes,
      },
    },
  });
  expect(uploadRes.status(), `upload should succeed; got ${uploadRes.status()}`).toBe(201);
  const doc = (await uploadRes.json()) as { id: string; format: string };

  const docsListed = waitForDocsList(page);
  await page.reload();
  await openWorkspace(page);
  await docsListed;
  await page.getByTestId(`row-${doc.id}`).click();
  await expect(page.getByTestId("pdf-viewer")).toBeVisible({ timeout: 60_000 });

  // Mode toolbar pinned top-center of the viewer.
  await expect(page.getByTestId("pdf-mode-toolbar")).toBeVisible();
  // All three mode chips render.
  await expect(page.getByTestId("pdf-mode-chip-cursor-text")).toBeVisible();
  await expect(page.getByTestId("pdf-mode-chip-box-text")).toBeVisible();
  await expect(page.getByTestId("pdf-mode-chip-snapshot")).toBeVisible();

  // Default mode is cursor-text — clicking box-text changes the
  // active state. The selector overlay only mounts in non-cursor
  // modes, so we use its appearance as the "mode switched" signal.
  await page.getByTestId("pdf-mode-chip-box-text").click();
  await expect(page.getByTestId("pdf-region-selector-box-text-page-1")).toBeVisible();

  // Switching back to cursor-text un-mounts the overlay.
  await page.getByTestId("pdf-mode-chip-cursor-text").click();
  await expect(page.getByTestId("pdf-region-selector-box-text-page-1")).toBeHidden();
});

/* ── Sprint 15.5 A10 — box-text drag triggers selection toolbar ─── */

// The box-text "visual trick": drag a rectangle → programmatically
// install a contiguous Range on window.getSelection() → browser
// renders a native blue highlight → existing PdfSelectionToolbar
// fires (the same toolbar Mode 1 cursor-drag uses). Asserts the
// pipeline end-to-end: pointer events flow → selectSpansInRect runs
// → selectionchange fires → toolbar mounts.
//
// The drag uses Playwright's page.mouse, which dispatches both
// pointer + mouse events under CDP. The v3 selector listens on
// pointer events end-to-end (Sprint 15.5 step-0 H5 root cause).

test("Sprint 15.5 A10 — box-text drag installs selection + toolbar appears", async ({
  page,
  request,
}) => {
  failOnDialog(page);

  const token = await (async () => {
    await openWorkspace(page);
    return getClerkToken(page);
  })();

  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const pdfBytes = await fs.readFile(
    path.resolve(__dirname, "../fixtures/pdfs/sample-text-rich.pdf")
  );

  const uploadRes = await request.post(`${API_BASE}/workspaces/${WORKSPACE_ID}/documents/upload`, {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      file: {
        name: `sprint15-5-a10-${Date.now()}.pdf`,
        mimeType: "application/pdf",
        buffer: pdfBytes,
      },
    },
  });
  expect(uploadRes.status()).toBe(201);
  const doc = (await uploadRes.json()) as { id: string };

  const docsListed = waitForDocsList(page);
  await page.reload();
  await openWorkspace(page);
  await docsListed;
  await page.getByTestId(`row-${doc.id}`).click();
  await expect(page.getByTestId("pdf-viewer")).toBeVisible({ timeout: 60_000 });

  // Wait for the page wrapper + the text-layer (box-text needs the
  // text-layer rendered before the drag finalizes — finalizeBoxText
  // queries .react-pdf__Page__textContent under the wrapper).
  const pageWrapper = page.getByTestId("pdf-page-wrapper-1");
  await expect(pageWrapper).toBeVisible({ timeout: 30_000 });
  await page.locator(".react-pdf__Page__textContent").first().waitFor({ timeout: 15_000 });

  await page.getByTestId("pdf-mode-chip-box-text").click();
  const overlay = page.getByTestId("pdf-region-selector-box-text-page-1");
  await expect(overlay).toBeVisible();

  // Drag a rectangle inside the page that covers a chunk of the
  // text body. The fixture has text from ~y=700 down to ~y=350 in
  // PDF points; at the default render width (700px wide ≈ 1.14 scale)
  // the visible text region is large enough to absorb pixel jitter.
  const overlayBox = await overlay.boundingBox();
  if (!overlayBox) throw new Error("overlay bounding box unavailable");
  const startX = overlayBox.x + 80;
  const startY = overlayBox.y + 120;
  const endX = overlayBox.x + 320;
  const endY = overlayBox.y + 200;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  // Move in steps so the v3 selector gets pointermove updates and
  // sets the in-flight visualRect (matches a real drag's cadence).
  await page.mouse.move(startX + 100, startY + 30, { steps: 10 });
  await page.mouse.move(endX, endY, { steps: 10 });
  await page.mouse.up();

  // PdfSelectionToolbar listens to `selectionchange` and shows when
  // a non-empty range is rooted inside the viewer container. Box-
  // text installed a contiguous Range over the dragged region;
  // toolbar appears once the range is non-empty.
  await expect(page.getByTestId("pdf-selection-toolbar")).toBeVisible();
});

/* ── Sprint 15.5 A11 — snapshot drag → preview → image block ─────── */

// Snapshot mode is purely client-side: drag → canvas.getImageData
// → PNG Blob → preview panel → "Send to canvas" → ImageBlockNode
// on the canvas with gcsPath sentinel "snapshot:transient". 15.5.X.N
// will replace the sentinel with a real /upload-snapshot route;
// for V3 the transient blob URL satisfies the user-visible contract.

test("Sprint 15.5 A11 — snapshot drag confirms an image block onto canvas", async ({
  page,
  request,
}) => {
  failOnDialog(page);

  const token = await (async () => {
    await openWorkspace(page);
    return getClerkToken(page);
  })();

  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const pdfBytes = await fs.readFile(
    path.resolve(__dirname, "../fixtures/pdfs/sample-text-rich.pdf")
  );

  const uploadRes = await request.post(`${API_BASE}/workspaces/${WORKSPACE_ID}/documents/upload`, {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      file: {
        name: `sprint15-5-a11-${Date.now()}.pdf`,
        mimeType: "application/pdf",
        buffer: pdfBytes,
      },
    },
  });
  expect(uploadRes.status()).toBe(201);
  const doc = (await uploadRes.json()) as { id: string };

  const docsListed = waitForDocsList(page);
  await page.reload();
  await openWorkspace(page);
  await docsListed;
  await page.getByTestId(`row-${doc.id}`).click();
  await expect(page.getByTestId("pdf-viewer")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("pdf-page-wrapper-1")).toBeVisible({ timeout: 30_000 });

  // Sprint 39J — A11 was flaking with the snapshot preview never
  // appearing on ~one in ten runs. Two distinct races contributed:
  //
  //   (a) The pdf-page-wrapper testid becomes visible the moment
  //       react-pdf mounts the page container, but the underlying
  //       <canvas> that pdfjs paints into is populated ASYNCHRONOUSLY
  //       via a separate render task. If the drag fires before the
  //       canvas has actual pixels, finalizeSnapshot's
  //       rasterizeCanvasRegion still succeeds but produces a
  //       transparent PNG — the preview MOUNTS but the <img> inside
  //       has zero painted area, and intermittent CSS sizing on a
  //       0×0-rendered image fails .toBeVisible() (Playwright treats
  //       elements with no rendered box as not-visible).
  //       A10 already waits for `.react-pdf__Page__textContent`,
  //       which is the correct deterministic signal: react-pdf only
  //       mounts the text-layer AFTER pdfjs's render-loop completes
  //       and the canvas is fully painted (see react-pdf's Page.tsx
  //       — text-layer mount is gated on the renderTask resolution).
  //       Mirror A10's pattern here.
  //
  //   (b) The drag started immediately after the mode-chip click
  //       (which transitions the overlay from unmounted → mounted).
  //       `expect(overlay).toBeVisible()` covers presence in the DOM
  //       but NOT that it's the topmost hit-testable element at the
  //       drag start coordinate. On rare occasions a still-resolving
  //       layout pass leaves the canvas above the overlay for a
  //       frame, and Playwright's first `page.mouse.move(start)` +
  //       `page.mouse.down()` chain dispatches the pointerdown to
  //       the canvas (which has no listener), missing
  //       handlePointerDown entirely. An explicit `hover()` on the
  //       overlay before the drag forces Playwright to actionability-
  //       wait until the overlay is the receiver at that point —
  //       this is the documented Playwright pattern for "make sure
  //       I'm dragging on this exact element, not what's underneath."
  await page.locator(".react-pdf__Page__textContent").first().waitFor({ timeout: 15_000 });

  await page.getByTestId("pdf-mode-chip-snapshot").click();
  const overlay = page.getByTestId("pdf-region-selector-snapshot-page-1");
  await expect(overlay).toBeVisible();

  const overlayBox = await overlay.boundingBox();
  if (!overlayBox) throw new Error("overlay bounding box unavailable");
  const startX = overlayBox.x + 60;
  const startY = overlayBox.y + 80;
  const endX = overlayBox.x + 280;
  const endY = overlayBox.y + 220;
  // Sprint 39J — anchor the gesture to the overlay (race fix (b)).
  // hover() actionability-waits for the overlay to be hit-testable
  // at the target coords; our subsequent page.mouse calls fire on
  // that same element.
  await overlay.hover({ position: { x: 60, y: 80 } });
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 100, startY + 60, { steps: 10 });
  await page.mouse.move(endX, endY, { steps: 10 });
  await page.mouse.up();

  // Snapshot rasterizes async (toBlob is a microtask). Preview
  // panel mounts once the blob resolves.
  await expect(page.getByTestId("pdf-snapshot-preview")).toBeVisible();
  await expect(page.getByTestId("pdf-snapshot-preview-image")).toBeVisible();

  // Confirm — drops an ImageBlockNode on the canvas with the
  // "snapshot:transient" gcsPath sentinel + a transient blob URL
  // in the canvas-sync signed-url cache.
  await page.getByTestId("pdf-snapshot-preview-confirm").click();

  // Preview panel dismisses; image block lands on the canvas.
  await expect(page.getByTestId("pdf-snapshot-preview")).toBeHidden();

  // Pre-Sprint-41 staging: canvas is hidden via display:none while
  // the doc panel is open, so we MUST close the panel before
  // asserting the image block is visible.
  // Post-Sprint-41 staging: canvas + doc render side-by-side by
  // default; the image block is visible the moment it lands. We
  // still close the doc to keep the test exercise of the close
  // path; the OR fallback selector handles the deploy boundary.
  // Follow-up: simplify to header-toggle-doc only after Sprint 41
  // deploys.
  const closeDocTrigger = page
    .getByTestId("header-toggle-doc")
    .or(page.getByTestId("doc-tab-canvas"));
  await closeDocTrigger.click();
  await expect(page.getByTestId("document-panel")).toBeHidden();
  await expect(page.getByTestId("image-block-node").first()).toBeVisible();
});
