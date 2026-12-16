/**
 * 2c — derive the registry-tool failure-mode enumeration from the code.
 *
 * The 2026-08-27 stale-state-replay incident happened because `web_search`
 * threw a bare `web_search_budget_exhausted` that was NOT one of the 11
 * hand-listed failure modes in cells.ts. The lesson: **what we enumerate, we
 * build correctly; what we don't, we don't** — and a hand-maintained list
 * always trails the code.
 *
 * This guard removes the "hand-maintained" part. It walks every tool in
 * `src/registry-tools/`, statically enumerates every non-ok exit an `execute`
 * (or a helper it `return`s) can produce, and fails the build when one has no
 * matrix cell. It does NOT decide what the correct behaviour is — a human
 * still writes the cell and 2b still does the per-code design pass. It makes
 * *forgetting* impossible.
 *
 * ── What "an exit" is ────────────────────────────────────────────────
 *
 * Scoped to what the tool can actually reach: the exported-default `execute`
 * function plus the transitive closure of every module-level function it
 * calls. Walking the whole call graph (not just `return helper()`) closes the
 * blind spot where a new helper's result is `await`ed and spread into the
 * return.
 *
 * Inside that set: every `throw new Error(<string-ish>)` and every
 * `{ ok: false, … }` object literal — excluding the `resultForClaude`
 * rendering of an outcome (`output` is the canonical shape). An internal
 * Result-style helper whose `{ ok: false, reason }` sentinels are mapped by
 * `execute` to one of its own codes (spawn_canvas_block's `validateContent`
 * → `invalid_content`) has no static `code`/`error`, so it surfaces as an
 * acknowledged-opaque exit rather than a set of phantom codes.
 *
 * ── The scanner's own failure modes are LOUD ─────────────────────────
 *
 *   1. a `throw` whose argument is not a static string / template / concat
 *      → `unclassifiedThrows` → the completeness test fails, naming it.
 *   2. an `{ ok: false }` literal with no statically-resolvable `code` /
 *      `error` discriminant → `opaqueExits` → must be listed in
 *      ACKNOWLEDGED_OPAQUE_EXITS with a reason, EXACT-ratcheted (a new one
 *      fails; a stale entry fails).
 *
 * Regex-over-source was rejected as too fragile (it can't tell a `throw` in
 * a comment from a real one, can't follow `return helper()`, can't resolve
 * `code` = a `const` two lines up). The TS compiler API is already a devDep
 * (see routes/__tests__/no-reply-inside-with-rls.test.ts for the same
 * pattern) and gives a real AST.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { CELLS } from "./cells.js";

const REGISTRY_TOOLS_DIR = join(__dirname, "..", "..", "registry-tools");

/** A discovered code must look like an identifier (`block_not_found`), not prose. */
const CODE_RE = /^[a-z][a-z0-9_]*$/i;

/**
 * `{ ok: false }` literals we CANNOT resolve to a static code, each with the
 * reason it's acceptable. EXACT ratchet (see the two assertions below): a new
 * opaque exit fails until it's listed here; a listed exit that no longer
 * exists fails until it's pruned. Keyed by `<file> :: <function>`.
 */
const ACKNOWLEDGED_OPAQUE_EXITS: ReadonlyArray<{ site: string; why: string }> = [
  {
    site: "web_search.ts :: searchUnavailableResult",
    why:
      "`code` is the SearchFailureCode union (not_configured | auth | rate_limited | " +
      "unavailable | search_unavailable) classified from provider error text by " +
      "classifySearchError. The whole shape — including the conservative " +
      "`search_unavailable` floor for unrecognised text — is covered by the " +
      "fail/search-unavailable matrix cell (CONTRACT failure-11) and " +
      "search-unavailable.test.ts.",
  },
  {
    site: "compute_metric.ts :: failure",
    why:
      "`error` carries the formula-eval message verbatim (e.g. 'Unexpected token', " +
      "'Division by zero') — deliberately not a stable code. The model-facing guidance " +
      "is the generic 'fix the formula or the inputs and call compute_metric again — " +
      "never do the arithmetic yourself'. Shape covered by compute_metric.test.ts; the " +
      "sibling static `missing_inputs` code is on cell fail/compute-metric-outline, " +
      "whose note tracks giving failure() a real code (2b).",
  },
  {
    site: "spawn_canvas_block.ts :: validateContent",
    why:
      "Internal per-block-type content validator returning { ok: false, reason } — " +
      "NOT a tool exit. `execute` maps every one of its reasons to the single " +
      "`invalid_content` code (cell fail/spawn-canvas-rejected), so the reasons are " +
      "sub-cases of one exit, not exits. Adding a new reason here needs no new cell; " +
      "it still reads `invalid_content` on the wire.",
  },
];

/* ── AST helpers ─────────────────────────────────────────────────────── */

interface ScanResult {
  /** distinct throw / `ok:false` codes discovered across all tools */
  codes: Set<string>;
  /** `<file>:<line>` of every `throw` the scanner could not read as a code */
  unclassifiedThrows: string[];
  /** `<file> :: <function>` of every `{ ok:false }` with no static discriminant */
  opaqueExits: Set<string>;
  toolFileCount: number;
  /** code → sorted list of `<file>` it was seen in (for the failure message) */
  codeOrigins: Map<string, Set<string>>;
}

/** Leading identifier token of a string ("block_not_found: x" → "block_not_found"). */
function leadingCodeToken(raw: string): string | null {
  const token = raw.trim().split(/[\s:]/)[0];
  return token && CODE_RE.test(token) ? token : null;
}

/** Last `const/let <name> = …` for `name` anywhere in `fn`'s body (simple, sufficient here). */
function findLocalInit(fn: ts.FunctionDeclaration, name: string): ts.Expression | undefined {
  let init: ts.Expression | undefined;
  const walk = (n: ts.Node): void => {
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.name.text === name &&
      n.initializer
    ) {
      init = n.initializer;
    }
    ts.forEachChild(n, walk);
  };
  if (fn.body) walk(fn.body);
  return init;
}

/**
 * Static codes an expression can evaluate to. Resolves: string/template
 * literals, the leading string of a `+` concat, both arms of a ternary, and
 * one level of local `const` / identifier indirection. Anything else → opaque.
 */
function resolveCodes(
  expr: ts.Expression | undefined,
  fn: ts.FunctionDeclaration
): { codes: string[]; opaque: boolean } {
  const codes: string[] = [];
  let opaque = false;
  const visit = (e: ts.Expression | undefined): void => {
    if (!e) {
      opaque = true;
      return;
    }
    if (ts.isParenthesizedExpression(e)) return visit(e.expression);
    if (ts.isStringLiteralLike(e)) {
      const t = leadingCodeToken(e.text);
      if (t) codes.push(t);
      else opaque = true;
      return;
    }
    if (ts.isTemplateExpression(e)) {
      const t = leadingCodeToken(e.head.text);
      if (t) codes.push(t);
      else opaque = true;
      return;
    }
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return visit(e.left);
    }
    if (ts.isConditionalExpression(e)) {
      visit(e.whenTrue);
      visit(e.whenFalse);
      return;
    }
    if (ts.isIdentifier(e)) {
      const init = findLocalInit(fn, e.text);
      if (init) return visit(init);
      opaque = true;
      return;
    }
    opaque = true;
  };
  visit(expr);
  return { codes, opaque };
}

/** True when this object literal is the value of a `resultForClaude:` property. */
function isResultForClaudeValue(node: ts.ObjectLiteralExpression): boolean {
  const p = node.parent;
  return (
    !!p &&
    ts.isPropertyAssignment(p) &&
    ts.isIdentifier(p.name) &&
    p.name.text === "resultForClaude"
  );
}

function scanRegistryToolExits(): ScanResult {
  const codes = new Set<string>();
  const codeOrigins = new Map<string, Set<string>>();
  const unclassifiedThrows: string[] = [];
  const opaqueExits = new Set<string>();

  const files = readdirSync(REGISTRY_TOOLS_DIR).filter(
    (f) => f.endsWith(".ts") && !f.endsWith(".d.ts") && !f.includes(".test.")
  );

  const addCode = (code: string, file: string): void => {
    codes.add(code);
    if (!codeOrigins.has(code)) codeOrigins.set(code, new Set());
    codeOrigins.get(code)!.add(file);
  };

  for (const file of files) {
    const text = readFileSync(join(REGISTRY_TOOLS_DIR, file), "utf8");
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const line = (n: ts.Node): number => sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;

    const fns = new Map<string, ts.FunctionDeclaration>();
    sf.forEachChild((n) => {
      if (ts.isFunctionDeclaration(n) && n.name) fns.set(n.name.text, n);
    });

    // Walk set: `execute` + the transitive closure of module-level functions
    // it CALLS (not just the ones it returns) — so a helper whose result is
    // awaited and spread into the return can't hide an exit.
    const walkSet = new Set<string>();
    const queue: string[] = [];
    if (fns.has("execute")) {
      walkSet.add("execute");
      queue.push("execute");
    }
    while (queue.length) {
      const fn = fns.get(queue.shift()!);
      if (!fn?.body) continue;
      const findCalledHelpers = (n: ts.Node): void => {
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
          const callee = n.expression.text;
          if (fns.has(callee) && !walkSet.has(callee)) {
            walkSet.add(callee);
            queue.push(callee);
          }
        }
        ts.forEachChild(n, findCalledHelpers);
      };
      findCalledHelpers(fn.body);
    }

    for (const fnName of walkSet) {
      const fn = fns.get(fnName)!;
      if (!fn.body) continue;
      const walk = (n: ts.Node): void => {
        // throw new Error(<string-ish>)
        if (
          ts.isThrowStatement(n) &&
          n.expression &&
          ts.isNewExpression(n.expression) &&
          ts.isIdentifier(n.expression.expression) &&
          n.expression.expression.text === "Error"
        ) {
          const arg = n.expression.arguments?.[0];
          const { codes: found, opaque } = resolveCodes(arg, fn);
          if (opaque || found.length === 0) {
            unclassifiedThrows.push(`${file}:${line(n)}`);
          } else {
            for (const c of found) addCode(c, file);
          }
        }

        // { ok: false, … } object literal (not the resultForClaude rendering)
        if (ts.isObjectLiteralExpression(n) && !isResultForClaudeValue(n)) {
          const okFalse = n.properties.some(
            (p) =>
              ts.isPropertyAssignment(p) &&
              ts.isIdentifier(p.name) &&
              p.name.text === "ok" &&
              p.initializer.kind === ts.SyntaxKind.FalseKeyword
          );
          if (okFalse) {
            const disc = n.properties.find(
              (p) =>
                (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
                ts.isIdentifier(p.name) &&
                (p.name.text === "code" || p.name.text === "error")
            );
            let resolved: { codes: string[]; opaque: boolean } = { codes: [], opaque: true };
            if (disc && ts.isPropertyAssignment(disc)) {
              resolved = resolveCodes(disc.initializer, fn);
            } else if (disc && ts.isShorthandPropertyAssignment(disc)) {
              resolved = resolveCodes(findLocalInit(fn, disc.name.text), fn);
            }
            if (resolved.opaque || resolved.codes.length === 0) {
              opaqueExits.add(`${file} :: ${fnName}`);
            } else {
              for (const c of resolved.codes) addCode(c, file);
            }
          }
        }

        ts.forEachChild(n, walk);
      };
      walk(fn.body);
    }
  }

  return {
    codes,
    unclassifiedThrows,
    opaqueExits,
    toolFileCount: files.length,
    codeOrigins,
  };
}

/* ── Tests ───────────────────────────────────────────────────────────── */

describe("registry-tool exit-code completeness (2c)", () => {
  const scan = scanRegistryToolExits();

  it("scans a plausible number of tool files and codes (sanity — a broken walk finds nothing)", () => {
    expect(scan.toolFileCount).toBeGreaterThanOrEqual(9);
    expect(scan.codes.size).toBeGreaterThanOrEqual(20);
  });

  it("every throw resolves to a static code (a non-literal throw is a scanner blind spot)", () => {
    expect(
      scan.unclassifiedThrows.sort(),
      `throw new Error(<non-static>) in a registry tool — the scanner can't enumerate ` +
        `it, so it can't be matrix-covered. Make the argument a string/template literal, ` +
        `or hand this back per the brief:\n${scan.unclassifiedThrows.join("\n")}`
    ).toEqual([]);
  });

  it("every statically-unresolvable { ok: false } exit is acknowledged (exact ratchet)", () => {
    const acknowledged = new Set(ACKNOWLEDGED_OPAQUE_EXITS.map((e) => e.site));
    const found = [...scan.opaqueExits].sort();

    const unacknowledged = found.filter((s) => !acknowledged.has(s));
    expect(
      unacknowledged,
      `New { ok: false } exit the scanner can't resolve to a code. Either give it a ` +
        `string-literal \`code\`, or add it to ACKNOWLEDGED_OPAQUE_EXITS in this file ` +
        `with the reason it's acceptable (and, ideally, the cell that covers it):\n` +
        unacknowledged.join("\n")
    ).toEqual([]);

    const stale = [...acknowledged].filter((s) => !scan.opaqueExits.has(s)).sort();
    expect(
      stale,
      `ACKNOWLEDGED_OPAQUE_EXITS entry no longer matches any exit — prune it:\n` + stale.join("\n")
    ).toEqual([]);
  });

  it("every discovered exit code is referenced by exactly-matching matrix cell(s)", () => {
    const referenced = new Map<string, string[]>(); // code → cell ids
    for (const cell of CELLS) {
      for (const code of cell.toolExitCodes ?? []) {
        if (!referenced.has(code)) referenced.set(code, []);
        referenced.get(code)!.push(cell.id);
      }
    }

    const missing = [...scan.codes]
      .filter((code) => !referenced.has(code))
      .sort()
      .map((code) => `  ${code}  (in ${[...(scan.codeOrigins.get(code) ?? [])].join(", ")})`);
    expect(
      missing,
      `Registry-tool exit code(s) with no matrix cell. Add a cell to CELLS in ` +
        `cells.ts with \`toolExitCodes: ["<code>"]\` (status "todo" is correct — the ` +
        `per-code fix is 2b) and a one-line triage in its note:\n${missing.join("\n")}`
    ).toEqual([]);

    const stale = [...referenced.keys()]
      .filter((code) => !scan.codes.has(code))
      .sort()
      .map((code) => `  ${code}  (on cell ${referenced.get(code)!.join(", ")})`);
    expect(
      stale,
      `Matrix cell references a tool exit code the scanner no longer finds — the code ` +
        `was renamed or removed. Update or drop the cell:\n${stale.join("\n")}`
    ).toEqual([]);
  });

  it("no exit code is claimed by more than one cell (keep the mapping 1:1 legible)", () => {
    const seen = new Map<string, string>();
    const dupes: string[] = [];
    for (const cell of CELLS) {
      for (const code of cell.toolExitCodes ?? []) {
        if (seen.has(code)) dupes.push(`${code} — on ${seen.get(code)} and ${cell.id}`);
        else seen.set(code, cell.id);
      }
    }
    expect(dupes.sort()).toEqual([]);
  });
});
