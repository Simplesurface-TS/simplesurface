// @ts-check
/**
 * Root ESLint flat config for the Blitz monorepo.
 *
 * One source of truth. Each workspace's `lint` script runs
 * `eslint .` and picks up the rules that apply to its files
 * via the glob-scoped blocks below.
 *
 * Severity philosophy:
 *   - "error"  — real bugs, security issues, contract violations
 *   - "warn"   — style + discipline smells we're tightening over time
 *   - "off"    — rules that don't pay for themselves at this stage
 *
 * Rules are intentionally lenient on existing-code smells
 * (e.g. @typescript-eslint/no-explicit-any as warn) because
 * we want CI to gate on real breakage first, and ratchet rules
 * up separately as the codebase cleans up.
 */

import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import jsxA11y from "eslint-plugin-jsx-a11y";
import nextPlugin from "@next/eslint-plugin-next";
import prettierConfig from "eslint-config-prettier";

export default [
  // Global ignores — apply to every config block below.
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.next/**",
      "**/.turbo/**",
      "**/coverage/**",
      "**/*.tsbuildinfo",
      "**/next-env.d.ts",
      // Vendored pdf.js worker copied into public/ on predev/prebuild
      // (apps/web/scripts/copy-pdf-worker.mjs). Minified third-party
      // bundle — not ours to lint.
      "apps/web/public/pdf.worker.min.mjs",
      "apps/api/drizzle/**",
      "apps/api/src/db/migrations/**",
      "pgdata/**",
      "uploads/**",
      ".scratch/**",
    ],
  },

  // Base JavaScript rules — applies to every file ESLint sees.
  js.configs.recommended,

  // TypeScript rules — applies to .ts and .tsx files.
  ...tseslint.configs.recommended.map((cfg) => ({
    ...cfg,
    files: ["**/*.{ts,tsx,mts,cts}"],
  })),

  // Shared TypeScript rule tuning.
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    rules: {
      // We ship a lot of destructured props that are conditionally used.
      // Ignoring args prefixed with `_` is the standard escape hatch.
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          args: "after-used",
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrors: "none",
        },
      ],
      // Ratcheted to "error" after the hygiene sweep cleared all
      // existing `any` casts. If you need `any`, escape with an
      // explicit `// eslint-disable-next-line` and a comment why.
      "@typescript-eslint/no-explicit-any": "error",
      // Type-only imports reduce the JS output and prevent cycles.
      "@typescript-eslint/consistent-type-imports": [
        "warn",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
      // Empty interfaces get used intentionally for React prop extension.
      "@typescript-eslint/no-empty-object-type": "off",
    },
  },

  // React + Next rules for the web app.
  {
    files: ["apps/web/**/*.{ts,tsx,js,jsx}"],
    plugins: {
      "react-hooks": reactHooks,
      "jsx-a11y": jsxA11y,
      "@next/next": nextPlugin,
    },
    languageOptions: {
      globals: {
        browser: true,
        window: "readonly",
        document: "readonly",
        navigator: "readonly",
        localStorage: "readonly",
        sessionStorage: "readonly",
        fetch: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        requestAnimationFrame: "readonly",
        cancelAnimationFrame: "readonly",
        console: "readonly",
        process: "readonly",
        AbortController: "readonly",
        DOMException: "readonly",
        TextDecoder: "readonly",
        TextEncoder: "readonly",
        URL: "readonly",
        URLSearchParams: "readonly",
      },
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      ...jsxA11y.configs.recommended.rules,
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs["core-web-vitals"].rules,
      // We intentionally use <a> in some places (download links,
      // external links) — Next's warning here is noisy in context.
      "@next/next/no-html-link-for-pages": "off",
      // Ratcheted from "warn" to "error" after the hygiene sweep.
      // New clickable-div sites MUST use `<InteractiveRow>` from
      // @simplesurface/ui (keyboard + role out of the box). Labels MUST
      // have `htmlFor`. autoFocus is banned — use a ref + useEffect
      // so screen readers announce the dialog before the field.
      "jsx-a11y/click-events-have-key-events": "error",
      "jsx-a11y/no-static-element-interactions": "error",
      "jsx-a11y/label-has-associated-control": "error",
      "jsx-a11y/no-noninteractive-element-interactions": "error",
      "jsx-a11y/no-autofocus": "error",
      // Next's <Link> inside <a> trips this rule spuriously.
      "jsx-a11y/anchor-is-valid": "off",
    },
  },

  // React rules for the shared UI library.
  {
    files: ["packages/ui/**/*.{ts,tsx,js,jsx}"],
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
    },
  },

  // API (Node) — no DOM globals, allow console for logging.
  // Sprint 29.A.1 hotfix — `.mjs` added to the glob so the new
  // `apps/api/scripts/copy-skill-assets.mjs` post-build hook (and
  // future Node-side ESM scripts) inherit the Node globals declared
  // here. Without it, flat-config falls through to the bare
  // js.configs.recommended block which has `no-undef` on but no
  // Node globals — causing CI-only failures (turbo cache hides
  // these locally). The `/* eslint-env node */` directive isn't
  // recognized in flat config (deprecated in v9+), so the only
  // path is the file-glob approach.
  {
    files: ["apps/slide-render/**/*.{ts,js,mjs}"],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
        Buffer: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        URL: "readonly",
      },
    },
    rules: { "no-console": "off" },
  },
  {
    files: ["apps/api/**/*.{ts,js,mjs}"],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
        Buffer: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        __dirname: "readonly",
        __filename: "readonly",
        URL: "readonly",
        structuredClone: "readonly",
      },
    },
    rules: {
      "no-console": "off",
      // Sprint 19 (Admin role) PR 1 — BYPASSRLS guardrail.
      //
      // `adminDb` (and the equivalent `fastify.adminDb` decoration)
      // is the elevated DB handle that skips Row-Level Security. It
      // exists so admin reads + service-to-service callbacks can
      // operate across tenants — exactly the cases where leaking it
      // into a regular route handler would silently re-introduce the
      // class of cross-tenant bug RLS exists to prevent.
      //
      // The selector pair below catches both reach paths:
      //   - `Identifier[name='adminDb']` — direct import + bare-name
      //     reference (`import { adminDb }`, `adminDb.insert(...)`).
      //   - `MemberExpression[property.name='adminDb']` — the Fastify
      //     decoration access (`fastify.adminDb`, `request.server.adminDb`).
      //   - `MemberExpression[property.value='adminDb']` — the same
      //     access via bracket notation (`fastify["adminDb"]`), which
      //     the two selectors above don't see (the property is a
      //     Literal node, not an Identifier).
      //
      // All are banned in this base API block; the allowlist block
      // below this one turns the rule off for the narrow set of files
      // that legitimately need elevated access (admin / internal
      // routes, the audit helper, db plumbing, tests). New code that
      // wants `adminDb` must justify its place on the allowlist as
      // part of code review — there is no silent path.
      "no-restricted-syntax": [
        "error",
        {
          selector: "Identifier[name='adminDb']",
          message:
            "adminDb (BYPASSRLS) is not allowed here. Use `fastify.db` inside `withRLS(...)` instead. If this file genuinely needs BYPASSRLS, add it to the eslint.config.mjs allowlist as part of code review.",
        },
        {
          selector: "MemberExpression[property.name='adminDb']",
          message:
            "fastify.adminDb (BYPASSRLS) is not allowed here. Use `fastify.db` inside `withRLS(...)` instead. If this file genuinely needs BYPASSRLS, add it to the eslint.config.mjs allowlist as part of code review.",
        },
        {
          selector: "MemberExpression[property.value='adminDb']",
          message:
            'fastify["adminDb"] (BYPASSRLS) is not allowed here — bracket notation does not exempt it. Use `fastify.db` inside `withRLS(...)` instead. If this file genuinely needs BYPASSRLS, add it to the eslint.config.mjs allowlist as part of code review.',
        },
      ],
    },
  },

  // Sprint 19 (Admin role) PR 1 — BYPASSRLS allowlist.
  //
  // Files in this block are the *only* places `adminDb` /
  // `fastify.adminDb` may be referenced. The set is intentionally
  // small and named individually (no broad `routes/**`) so any
  // expansion gets a focused review.
  //
  //   - apps/api/src/server.ts           boot-time seed + e2e lookup
  //   - apps/api/src/routes/admin/**     admin surface (Sprint 19 +
  //                                       legacy)
  //   - apps/api/src/routes/internal/**  internal-token-gated routes
  //                                       (test-cleanup, registry)
  //   - apps/api/src/routes/user-usage/**
  //                                      Sprint 20A — the user-self
  //                                      usage view filters by
  //                                      user_id = authUser.id and
  //                                      needs BYPASSRLS because
  //                                      skill_runs is RLS-scoped
  //                                      per workspace; the user's
  //                                      runs span every workspace
  //                                      they're a member of
  //   - apps/api/src/routes/documents/   OnlyOffice service callbacks
  //     index.ts                          (HMAC-gated, no user ctx)
  //   - apps/api/src/routes/landing/     public beta-gate lead capture;
  //     request-access.ts                 anonymous write to the
  //                                       deny-by-default access_requests
  //                                       table (no user ctx for withRLS)
  //   - apps/api/src/routes/admin/        beta-access approval surface;
  //     access-requests.ts                admin read + Approve of the same
  //                                       deny-by-default access_requests
  //                                       table (covered by the routes/admin
  //                                       glob below — listed here for the
  //                                       same-table read/write symmetry)
  //   - apps/api/src/lib/admin/**        the audit helper + the
  //                                       preHandler that wraps it
  //   - apps/api/src/lib/authz.ts        `requireAdmin()` reads users
  //                                       (RLS-free table)
  //   - apps/api/src/db/**               schema, migrations, seeders
  //   - apps/api/src/plugins/db.ts       the decoration site itself
  //   - apps/api/src/plugins/clerk-auth.ts
  //                                      Sprint 19 PR 3 — the auth
  //                                      plugin needs BYPASSRLS to
  //                                      resolve the impersonation
  //                                      token before authUser is set
  //   - apps/api/src/test-utils/**       test harness builders
  //   - apps/api/src/**/__tests__/**     route + plugin test files
  //   - apps/api/scripts/**              CLI scripts (admin-grant,
  //                                       backfills)
  //
  // Must come AFTER the base API block above — flat-config later
  // blocks override earlier ones for matching files.
  {
    files: [
      "apps/api/src/server.ts",
      "apps/api/src/routes/admin/**/*.{ts,js}",
      "apps/api/src/routes/internal/**/*.{ts,js}",
      "apps/api/src/routes/user-usage/**/*.{ts,js}",
      "apps/api/src/routes/documents/index.ts",
      "apps/api/src/routes/landing/request-access.ts",
      // Workspace templates are explicitly admin-published catalog
      // entries. The public authenticated route needs BYPASSRLS to
      // list active cross-tenant templates and instantiate the curated
      // source workspace into the caller's org; it returns only
      // template metadata/counts and cloned copies, never raw source
      // workspace membership.
      "apps/api/src/routes/workspace-templates/**/*.{ts,js}",
      // Public/front-door template catalog strips source ids but needs
      // cross-tenant visibility for admin-published source-workspace counts.
      "apps/api/src/lib/public-catalog.ts",
      // Phase 4 — the RazorPay webhook is unauthenticated (signature IS
      // the auth) so it has no user session for withRLS, and granting
      // credits to the buyer is a privileged write. Grants come from our
      // server-set payments row (not the payload). adminDb is required.
      "apps/api/src/routes/webhooks/razorpay.ts",
      // Account erasure — the Clerk `user.deleted` webhook is
      // unauthenticated (the Svix signature IS the auth) so it has no
      // user session for withRLS, and erasing an account must delete
      // across every tenant + the RLS-FORCED knowledge tables. eraseUser
      // therefore runs on adminDb (BYPASSRLS). DPDP-driven; see
      // lib/erase-user.ts.
      "apps/api/src/routes/webhooks/clerk.ts",
      // K3 (collaboration: people). Claiming a held place: the person is not a member of the workspace yet, so no RLS
      // context can see the invite (owner-only, 0131); the claim checks in code that the invite's address is their
      // Clerk verified primary email. The Clerk webhook (leaving the company, user.created) has no user session.
      "apps/api/src/lib/collab/claim.ts",
      "apps/api/src/lib/collab/people.ts",
      // The workspace invite link (0144). Joining: the person is not a member yet, so no RLS context can see the
      // owner-only link row; the join finds it only by the SHA-256 of the token they hold, and counts the limits
      // under the same workspace row lock as an email add.
      "apps/api/src/lib/collab/invite-link.ts",
      // K6 (collaboration: who pays). A member on the pay switch is charged to the workspace's funding, someone
      // else's account that no RLS context of theirs can read or debit (0051). This file is the one privileged path:
      // every use first checks, in the same transaction, that the caller is a Can edit member with the switch on.
      // It also reads "Moe's work here" (usage per person in one workspace) after the route's owner check.
      "apps/api/src/lib/credits/payer.ts",
      // The simpledoc socket server's 60 s membership re-check asks about every (user, document) open on the
      // instance in one query; no single user's RLS context could. It only decides which sockets close (K7: a lapsed
      // check-out it sees is finished through lib/collab/leases.ts).
      "apps/api/src/lib/simpledoc/hocuspocus.ts",
      // K7 (collaboration: check-out). item_leases and file_versions are written only by the server (0134 revokes
      // writes from the runtime roles), after the calling route checked the caller's role under RLS: the one-statement
      // acquire, check-in, release, a lapse's version, and Moe's lease for a turn. Reads here count a workspace's
      // members and name a holder, which the route's caller may already see.
      "apps/api/src/lib/collab/leases.ts",
      // 3.5.11 Name the deck: one rename for the PATCH route and Moe's rename_file. Its only privileged read is the
      // deck-rename hold the PATCH route already made here (a running Moe change to that one deck, file_jobs, which
      // other members may have started), after the caller's role was read under RLS; the rename itself is under RLS.
      "apps/api/src/lib/documents/rename.ts",
      // Decks S4 (a change to slides made in place): the job's K7 check-out and the save over the same file with its
      // file_versions rows, written on the privileged handle like the editor's save, after the caller's access to the
      // file was read under RLS; and the read of a running change to that file (file_jobs) behind the editor's line.
      "apps/api/src/routes/moe/deck-edit-services.ts",
      // simpleslides editing (phase 0): a deck's change saved as a new version, the documents row moved and its
      // file_versions rows written on the privileged handle (0134 revokes writes from the runtime roles), after the
      // calling route read the caller's role and the check-out under RLS (routes/documents/simpleslides.ts).
      "apps/api/src/simpleslides/store.ts",
      // simplesheets (phase 1, migration 0142): the simplesheets mark is written only by the server (0142 revokes writes
      // from the runtime roles), right after the file job inserted the document under the caller's RLS.
      "apps/api/src/sheets/store.ts",
      // The one file lifecycle (K7, 0134/0141): a changed file saved as a new version, the documents row moved and its
      // file_versions rows written on the privileged handle, after the caller's access and check-out were read under
      // RLS (a simplesheet's Moe change and its Undo: routes/moe/sheet-tool.ts, sheets/undo.ts).
      "apps/api/src/lib/collab/file-save.ts",
      // Doc-sharing public reader routes (migration 0105) — anyone
      // with a share link, no auth, no session. Every row is looked
      // up by sha256(token) alone, is cross-tenant by design (any
      // workspace's shared document), and adminDb is the only way to
      // read it without a user session for withRLS to scope against.
      "apps/api/src/routes/public/shares.ts",
      // PR D (doc-reader-share) — GET /shares/:token/viewer-context.
      // Authenticated, but the caller is very often NOT a member of
      // the sharer's workspace (the "stranger" case is the point of
      // the route) — it needs BYPASSRLS to determine that fact at
      // all, the same cross-tenant-by-design justification as the
      // public share routes above.
      "apps/api/src/routes/shares/viewer-context.ts",
      // Library pilot (migration 0150). The share routes' document reads and copy flow, moved out of
      // routes/public/shares.ts unchanged so a published Library item reads and copies the same way: same cross-tenant
      // justification (no session, or a caller who is not a member of the source workspace).
      "apps/api/src/lib/document-shares/shared-doc.ts",
      "apps/api/src/lib/document-shares/copy-document.ts",
      // The public Library: published publications anyone can read with no session; its three tables have RLS on with
      // no policy and nothing granted to the runtime roles (0150), so adminDb is the only handle. Only a published
      // publication's current edition is ever served.
      "apps/api/src/routes/public/library.ts",
      // Publishing (platform-admin only, called from routes/admin/library.ts) and the admin's funnel read.
      "apps/api/src/lib/library/publish.ts",
      "apps/api/src/lib/library/funnel.ts",
      // The Library funnel's export row (0152), written on a reader's own download of their copy: publication_events
      // has RLS on with no policy (0150), so adminDb is the only handle; the row is found from the document's own
      // workspace attribution, never from request input beyond the document the caller already read.
      "apps/api/src/lib/library/export-event.ts",
      // Phase 4 follow-up — the checkout-confirm route (POST
      // /payments/topup/confirm) settles a verified payment via the same
      // privileged, signature-gated grant as the webhook. The 'topup'
      // grant is BYPASSRLS-only (the runtime role can only INSERT
      // debit/refund ledger rows); the credited amount is server-set from
      // our payments row, and an RLS-scoped read enforces buyer ownership.
      "apps/api/src/routes/payments/**/*.{ts,js}",
      // Sprint 4 / item A — Studio lock. /studio-unlock/confirm mirrors
      // /payments/topup/confirm's privileged, signature-gated settlement
      // (fulfillStudioUnlockByOrderId flips the entitlement via adminDb,
      // same BYPASSRLS justification as the topup grant above).
      "apps/api/src/routes/studio-unlock/**/*.{ts,js}",
      // Sprint 4 / item A — the entitlement guard's admin-bypass check
      // reads users.role/is_admin via the IDENTICAL query shape as
      // lib/admin/require-platform-admin.ts's own private isPlatformAdmin
      // helper (same table, same adminDb handle, same justification).
      "apps/api/src/lib/studio-unlock/**/*.{ts,js}",
      "apps/api/src/lib/admin/**/*.{ts,js}",
      "apps/api/src/lib/authz.ts",
      "apps/api/src/db/**/*.{ts,js}",
      "apps/api/src/plugins/db.ts",
      "apps/api/src/plugins/clerk-auth.ts",
      "apps/api/src/test-utils/**/*.{ts,js}",
      "apps/api/src/**/__tests__/**/*.{ts,js}",
      "apps/api/scripts/**/*.{ts,js,mjs}",
      // Org Console (PR2, enterprise-readiness) — every org-summary /
      // member-roster / cap-editing read spans every member of the org,
      // not just the caller, so per-user RLS cannot scope these queries.
      // Authorization is instead enforced in code: every handler scopes
      // by `request.authUser.activeOrgId` (from the verified JWT, never
      // a client-supplied param) and gates admin-only actions on
      // `request.authUser.activeOrgRole`.
      "apps/api/src/routes/org/**/*.{ts,js}",
      // Launch A-N5 — POST /user/personal-org writes the caller's own new workspace org as personal before the
      // browser switches to it. `orgs` is FORCE-RLS'd with no runtime write policy (0084), and the row is keyed by
      // the org id Clerk returned for this caller's own membership, never a client-supplied id.
      "apps/api/src/routes/user-account/personal-org.ts",
      // Staging engine-runs test bench (migration 0112,
      // STAGING-LIVE-RUNS-SCOPE-2026-09-25.md §2.3/§3) — engine_runs/engine_run_events are
      // deny-by-default RLS (no policy at all, no GRANT to blitz_api_app), same posture as
      // admin_cost_inputs above. Only adminDb (the engine-runs job, its sink/reaper/budget
      // helpers, and the forthcoming admin routes) ever touches them; there is no user session
      // to scope withRLS against in a Cloud Run Job process anyway.
      "apps/api/src/engine-runs/**/*.{ts,js}",
      // Moe content store (migration 0123): moe_content_versions / _drafts / _evals are
      // deny-by-default through RLS (forced, no policy; blitz_api_app holds table grants only
      // through 0021's default privileges), same posture as 0119. scope.ts is the one place in
      // moe-content that reaches for fastify.adminDb: a bench draft request's admin check,
      // workspace and drafts reads (after the platform-admin check), a file job's restore and the
      // eval turn gate. The loader and the admin service take a `db` parameter.
      "apps/api/src/moe-content/scope.ts",
    ],
    rules: {
      "no-restricted-syntax": "off",
    },
  },

  // Scripts, tooling, and config files — relaxed rules.
  {
    files: ["**/*.config.{js,mjs,cjs,ts}", "**/scripts/**/*.{js,mjs,ts}", "**/.husky/**"],
    languageOptions: {
      // Config files + build scripts run under Node (e.g.
      // apps/web/scripts/copy-pdf-worker.mjs), so they need Node globals.
      globals: {
        process: "readonly",
        console: "readonly",
        Buffer: "readonly",
        URL: "readonly",
        __dirname: "readonly",
        __filename: "readonly",
        URL: "readonly",
        structuredClone: "readonly",
      },
    },
    rules: {
      "@typescript-eslint/no-require-imports": "off",
      "@typescript-eslint/no-var-requires": "off",
      "no-console": "off",
    },
  },

  // MUST come last — turns off every style rule that Prettier owns.
  prettierConfig,
];
