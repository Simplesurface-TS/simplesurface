/**
 * FIXES-AUDIT-2026-07-10 PR 2 — lexical CI guard closing the
 * send-after-commit class (#641 / #655 / #656 / this PR's 11-handler sweep).
 *
 * The bug shape: `return reply.send(...)` (or `.status(x).send(...)`) as the
 * LAST expression inside a `withRLS(...)` callback. `withRLS` wraps the
 * callback in a real transaction and commits AFTER the callback's promise
 * resolves; calling `reply.send()` as part of computing that resolved value
 * flushes the HTTP response to the socket before COMMIT. A client that
 * immediately re-reads (a refetch, or a test's follow-up SELECT on another
 * connection) can legitimately not see its own write. Three consecutive
 * sweeps (#641, #655, #656) each missed same-shaped handlers elsewhere in
 * the route tree — only a mechanical guard ends this class.
 *
 * The established SAFE idiom (used ~30 places already, and by every fix in
 * this PR) is to send an interim reply from inside the callback as its own
 * statement and `return null`/`return false`, THEN send the real success
 * response from a SEPARATE `reply.send(...)` call after `withRLS(...)`
 * resolves:
 *
 *   const saved = await withRLS(db, ctx, async (tx) => {
 *     if (!found) { reply.status(404).send(...); return null; }
 *     const [row] = await tx.update(...).returning();
 *     return row;
 *   });
 *   if (!saved) return;
 *   return reply.send(saved);
 *
 * That pattern does NOT match this guard — `return reply.` never appears
 * inside the callback. What DOES match is exactly the bug: the callback's
 * own return expression IS a `reply.` method chain, so send happens as a
 * side effect of computing the return value, pre-commit.
 *
 * ALLOWLIST is keyed by `file:httpMethod:routePath` (the nearest enclosing
 * `fastify.<method>(<path>, ...)` call) rather than line number — a route's
 * line number shifts on any unrelated edit above it in the file; the route
 * path only changes if the route itself changes. Every entry is every
 * current `return reply.` site inside a `withRLS` callback, audited by
 * hand (see the audit doc, PR 2). All but one are read-only GET handlers
 * with no write to race against; the one exception (folders PATCH /:id)
 * sends 404 after a 0-row UPDATE — nothing was written, so there is
 * nothing to observe pre-commit. New entries must be justified the same
 * way, in the PR that adds them. This is an EXACT ratchet (sorted-array
 * equality): both new violations AND stale allowlist entries (a site that
 * got fixed but wasn't pruned) fail the test, so the list can't silently
 * rot.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";

/** apps/api/src/routes — resolves from this test file's location. */
const ROUTES_ROOT = join(__dirname, "..");

const SKIP_DIRS = new Set(["node_modules", "__tests__"]);
const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete"]);

function collectSources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      out.push(...collectSources(p));
    } else if (/\.ts$/.test(name) && !name.endsWith(".d.ts") && !name.includes(".test.")) {
      out.push(p);
    }
  }
  return out;
}

function isWithRlsCall(node: ts.Node): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "withRLS"
  );
}

/** True for `reply.foo(...)`, `reply.foo(...).bar(...)` — any call chain rooted at `reply`. */
function isReplyChainCall(node: ts.Node): boolean {
  if (!ts.isCallExpression(node)) return false;
  let expr: ts.Expression = node.expression;
  while (ts.isCallExpression(expr) || ts.isPropertyAccessExpression(expr)) {
    expr = expr.expression;
  }
  return ts.isIdentifier(expr) && expr.text === "reply";
}

/**
 * Walk up from `node` to the nearest `fastify.<method>(<pathLiteral>, ...)`
 * call and return `"<method>:<pathLiteral>"`, or null if none is found
 * (shouldn't happen for a route handler, but degrade gracefully).
 */
function enclosingRoute(node: ts.Node): string | null {
  let cur: ts.Node | undefined = node;
  while (cur) {
    if (
      ts.isCallExpression(cur) &&
      ts.isPropertyAccessExpression(cur.expression) &&
      HTTP_METHODS.has(cur.expression.name.text) &&
      cur.arguments.length > 0 &&
      ts.isStringLiteralLike(cur.arguments[0])
    ) {
      return `${cur.expression.name.text}:${(cur.arguments[0] as ts.StringLiteralLike).text}`;
    }
    cur = cur.parent;
  }
  return null;
}

/**
 * True for the established denial idiom's return: bare `return;`, or
 * `return null/false/undefined;` — the ONLY shapes that make a preceding
 * statement-form `reply.send(...)` safe (nothing meaningful flows out of
 * `withRLS` for the caller to accidentally treat as a real result).
 */
function isDenialReturnExpression(expr: ts.Expression | undefined): boolean {
  if (!expr) return true; // bare `return;`
  if (expr.kind === ts.SyntaxKind.NullKeyword) return true;
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return true;
  if (ts.isIdentifier(expr) && expr.text === "undefined") return true;
  return false;
}

function findHits(sourceFile: ts.SourceFile): string[] {
  const hits: string[] = [];

  function visitWithRlsCall(callNode: ts.CallExpression): void {
    const cb = callNode.arguments.find(
      (a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a)
    ) as ts.ArrowFunction | ts.FunctionExpression | undefined;
    if (!cb?.body) return;

    function visitInsideCallback(node: ts.Node): void {
      // Don't descend into a NESTED withRLS call's own callback — that's a
      // separate transaction/commit boundary, reported when the outer walk
      // reaches it directly.
      if (isWithRlsCall(node) && node !== callNode) return;
      if (ts.isReturnStatement(node) && node.expression && isReplyChainCall(node.expression)) {
        const route = enclosingRoute(callNode) ?? "unknown-route";
        hits.push(route);
      }
      // FIXES-AUDIT-2026-07-10 §Round 2 register (PR 7) — the return-
      // expression check above only catches `return reply.send(...)`. A
      // STATEMENT-form `reply.send(data); return data;` sends the SAME
      // pre-commit response but evades it entirely (the audit's finding —
      // reverting the call site to this shape passed every existing test).
      // Flag a statement-form reply-chain call whose immediately-following
      // sibling statement is anything OTHER than the established denial
      // return (bare `return;`/`return null/false/undefined;`) — including
      // no following statement at all being SAFE (an implicit `undefined`
      // return is denial-equivalent).
      if (ts.isBlock(node)) {
        for (let i = 0; i < node.statements.length; i++) {
          const stmt = node.statements[i]!;
          if (!ts.isExpressionStatement(stmt) || !isReplyChainCall(stmt.expression)) continue;
          const next = node.statements[i + 1];
          if (next === undefined) continue; // implicit undefined return — safe
          if (ts.isReturnStatement(next) && isDenialReturnExpression(next.expression)) continue;
          const route = enclosingRoute(callNode) ?? "unknown-route";
          hits.push(route);
        }
      }
      ts.forEachChild(node, visitInsideCallback);
    }
    visitInsideCallback(cb.body);
  }

  function walk(node: ts.Node): void {
    if (isWithRlsCall(node)) visitWithRlsCall(node);
    ts.forEachChild(node, walk);
  }
  walk(sourceFile);
  return hits;
}

// prettier-ignore
const ALLOWLIST = new Set([
  "agents/index.ts get:/api/agents",                                    // read-only list
  "agents/index.ts get:/api/agents/:id",                                // read-only (success + 404 both land here)
  "agents/index.ts get:/api/agents/:id/versions",                       // read-only (success + empty both land here)
  "canvas/index.ts get:/workspaces/:workspaceId/canvas",                // read-only (no-canvas-yet + found both land here)
  "connectors/index.ts get:/api/connectors",                            // read-only list
  "connectors/index.ts get:/api/connectors/:id",                        // read-only (success + 404 both land here)
  "documents/index.ts get:/workspaces/:workspaceId/documents",          // read-only list
  "documents/index.ts get:/documents/:docId",                          // read-only (success + 404 both land here)
  "documents/index.ts get:/workspaces/:workspaceId/recently-deleted",  // read-only list
  "documents/index.ts get:/workspaces/:workspaceId/document",          // read-only legacy compat shim (success + empty both land here)
  "documents/simpledoc.ts get:/documents/:id/simpledoc",               // read-only (success + 404/400 all land here)
  "documents/shares.ts get:/documents/:documentId/shares",             // read-only list (404 + success both land here)
  "folders/index.ts patch:/folders/:id",                                // 404 after a 0-row UPDATE; nothing written to race
  "templates/index.ts get:/templates/:id",                              // read-only
  "workspaces/index.ts get:/workspaces/:id",                            // read-only
  "workspaces/moe-runs.ts get:/workspaces/:workspaceId/moe/runs",       // read-only list
  "workspaces/moe-runs.ts get:/workspaces/:workspaceId/moe/runs/:runId", // read-only (success + 404 both land here)
  "workspaces/moe-runs.ts get:/workspaces/:workspaceId/moe/runs/:runId/canvas-artifacts", // read-only
  "workspaces/persona-forks.ts get:/workspaces/:workspaceId/personas/:personaName", // read-only
  "workspaces/persona-forks.ts get:/workspaces/:workspaceId/persona-forks", // read-only list
  "workspaces/persona-forks.ts get:/workspaces/:workspaceId/persona-forks/:personaName", // read-only (success + 404 both land here)
]);

describe("send-after-commit guard — no reply.send() inside a withRLS callback outside the denial idiom", () => {
  const sources = collectSources(ROUTES_ROOT);

  it("finds a non-trivial number of route source files (sanity)", () => {
    // If the walk is broken we'd get zero, which would let the assertion
    // below vacuously pass.
    expect(sources.length).toBeGreaterThan(30);
  });

  it("every reply-send site inside a withRLS callback (return-expression OR statement form) is an audited, allowlisted route", () => {
    const hits = new Set<string>();
    for (const file of sources) {
      const text = readFileSync(file, "utf8");
      const sourceFile = ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS
      );
      const relFile = relative(ROUTES_ROOT, file).split(sep).join("/");
      for (const route of findHits(sourceFile)) {
        hits.add(`${relFile} ${route}`);
      }
    }

    const unexpected = [...hits].filter((h) => !ALLOWLIST.has(h)).sort();
    const stale = [...ALLOWLIST].filter((h) => !hits.has(h)).sort();

    expect(
      unexpected,
      `NEW send-after-commit-shaped route(s) found (reply sent from inside a withRLS ` +
        `callback's return expression). Either this is a genuine bug — use the sentinel ` +
        `pattern (return data/null, send after withRLS resolves) — or it's a read-only ` +
        `route with nothing to race; if so, add it to ALLOWLIST in this test with a reason.\n` +
        unexpected.join("\n")
    ).toEqual([]);
    expect(
      stale,
      `Allowlist entries no longer found — prune them from ALLOWLIST in this test:\n` +
        stale.join("\n")
    ).toEqual([]);
  });
});
