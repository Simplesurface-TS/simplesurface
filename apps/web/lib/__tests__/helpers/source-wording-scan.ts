/**
 * Source-wording scanner (the engine behind source-wording.test.ts).
 *
 * It reads OUR source text (string literals + JSX text in apps/web, and the
 * skill markdown in packages/shared/skills) and reports banned wording with
 * file:line. It never looks at Moe's output.
 *
 * What it reads in .ts/.tsx (via the TypeScript parser, so comments, imports
 * and identifiers are ignored by construction):
 *   - string literals ("..." and '...'), template literal text, JSX text
 *   - NOT: import/export specifiers, type literals, object keys, case labels,
 *     `=== "word"` style comparisons, and single lowercase tokens / paths
 *     ("word", "xlsx", "/api/docx", "word_done") which are code values.
 *
 * What it reads in .md: every line outside <!-- comments --> and `inline code`.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

export interface Rule {
  /** Stable id, used by the allowlist. */
  id: string;
  /** Which house rule this enforces. */
  why: string;
  pattern: RegExp;
}

/**
 * The patterns are deliberately simple. Spaces are `\s+` so text that wraps
 * across lines in JSX still matches.
 *
 * Not scanned (too ambiguous for a regex): the rule-5 internal words
 * "offer / turn / run / round", raw codes and env names; the rule-1 brand-styled
 * W / X / P marks; rule 4 (INR / rupee), which the money tests cover.
 */
export const RULES: Rule[] = [
  {
    id: "office-brand",
    why: 'Rule 1: say DOCX, PPTX or XLSX, never "Word", "PowerPoint" or "Excel".',
    // Capitalised Word / Excel anywhere; lowercase only when it names a file
    // ("word file", "excel sheet"), so the plain English word "word" is safe.
    pattern:
      /\b(?:Word|Excel)\b|\b[Pp]ower\s?[Pp]oint\b|\b[Ww]ord\s+(?:files?|docs?|documents?|formats?|exports?|versions?|templates?)\b|\b[Ee]xcel\s+(?:files?|sheets?|spreadsheets?|workbooks?|formats?|exports?)\b/g,
  },
  {
    id: "simpledoc-name",
    why: 'Rule 2: "simpledoc" is one word (not "simple doc", "simple.doc", "SimpleDoc").',
    pattern: /\b[Ss]imple[\s.-]+[Dd]ocs?\b|\bSimpleDocs?\b/g,
  },
  {
    id: "simpledoc-is-not-the-report",
    why: 'Rule 2: never call a simpledoc "the report" / "this report". Say "this simpledoc" (or "this document" for any file type).',
    pattern:
      /\b(?:the|this|that|your|my|each|every|new|a|an)\s+reports?\b|\breport\s+(?:writers?|text|figures|sections?)\b/gi,
  },
  {
    id: "team-wording",
    why: 'Rule 3: a solo user can see this; no "your team" / "the team". ("our team" for the company is fine.)',
    pattern:
      /\b(?:your|the|my)\s+team(?:s|mates?)?\b|\bteam\s?mates?\b|\bteam\s+(?:members?|plan|workspace|account|admins?)\b/gi,
  },
  {
    id: "switched-off-feature",
    why: "Rule 5: features we have switched off must not appear (Studio, custom skills, bring/use your own keys, BYOK).",
    pattern:
      /\bStudio\b|\bBYOK\b|\bcustom\s+skills?\b|\b(?:bring|use|add)\s+(?:your|their)\s+own\s+(?:model\s+|API\s+)?keys?\b|\bbring[\s-]your[\s-]own[\s-]keys?\b|\byour\s+own\s+(?:model\s+|API\s+)?keys\b/gi,
  },
];

export interface Hit {
  /** Posix path relative to the repo root. */
  file: string;
  line: number;
  rule: string;
  text: string;
}

/** A single lowercase token or a path/identifier: a code value, not copy. */
function isCodeLike(s: string): boolean {
  if (/\s/.test(s)) return false;
  if (s === s.toLowerCase()) return true; // word, xlsx, word_done, /api/docx
  return /[/._:@#=-]/.test(s) && !/^[A-Z][a-z]+$/.test(s); // a/b, file.docx
}

function matchAll(text: string, file: string, out: Hit[], lineOf: (index: number) => number): void {
  for (const rule of RULES) {
    rule.pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.pattern.exec(text))) {
      out.push({
        file,
        line: lineOf(m.index),
        rule: rule.id,
        text: m[0].replace(/\s+/g, " "),
      });
      if (m[0].length === 0) rule.pattern.lastIndex++;
    }
  }
}

const COMPARE_OPS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

const LOOKUP_METHODS = new Set([
  "includes",
  "startsWith",
  "endsWith",
  "indexOf",
  "has",
  "get",
  "set",
  "test",
]);

/** String literals in these positions are code, not text a person reads. */
function isCodePosition(node: ts.Node): boolean {
  const p = node.parent;
  if (!p) return false;
  if (
    ts.isImportDeclaration(p) ||
    ts.isExportDeclaration(p) ||
    ts.isExternalModuleReference(p) ||
    ts.isLiteralTypeNode(p) ||
    ts.isImportTypeNode(p) ||
    ts.isCaseClause(p) ||
    ts.isModuleDeclaration(p)
  )
    return true;
  if (
    (ts.isPropertyAssignment(p) ||
      ts.isPropertySignature(p) ||
      ts.isMethodDeclaration(p) ||
      ts.isPropertyDeclaration(p)) &&
    p.name === node
  )
    return true;
  if (ts.isElementAccessExpression(p) && p.argumentExpression === node) return true;
  if (ts.isBinaryExpression(p) && COMPARE_OPS.has(p.operatorToken.kind)) return true;
  if (
    ts.isCallExpression(p) &&
    ts.isPropertyAccessExpression(p.expression) &&
    LOOKUP_METHODS.has(p.expression.name.text)
  )
    return true;
  return false;
}

export function scanTsSource(file: string, source: string): Hit[] {
  const kind = file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const out: Hit[] = [];

  const scanText = (node: ts.Node, text: string) => {
    const start = ts.getLineAndCharacterOfPosition(sf, node.getStart(sf)).line + 1;
    // Real newlines in multi-line template / JSX text move the line on.
    const multiline = ts.isTemplateLiteralToken(node) || node.kind === ts.SyntaxKind.JsxText;
    matchAll(text, file, out, (i) =>
      multiline ? start + (text.slice(0, i).match(/\n/g)?.length ?? 0) : start
    );
  };

  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node)) {
      if (!isCodePosition(node) && !isCodeLike(node.text)) scanText(node, node.text);
    } else if (ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!isCodePosition(node)) scanText(node, node.text);
    } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      scanText(node, node.text);
    } else if (node.kind === ts.SyntaxKind.JsxText) {
      const t = (node as ts.JsxText).text;
      if (t.trim()) scanText(node, t);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

export function scanMarkdown(file: string, source: string): Hit[] {
  const out: Hit[] = [];
  let inComment = false;
  source.split(/\r?\n/).forEach((raw, i) => {
    // Drop <!-- ... --> comments (possibly multi-line) and `inline code`.
    let kept = "";
    let rest = raw;
    while (rest.length) {
      if (inComment) {
        const end = rest.indexOf("-->");
        inComment = end === -1;
        rest = end === -1 ? "" : rest.slice(end + 3);
      } else {
        const start = rest.indexOf("<!--");
        kept += start === -1 ? rest : rest.slice(0, start);
        inComment = start !== -1;
        rest = start === -1 ? "" : rest.slice(start + 4);
      }
    }
    matchAll(kept.replace(/`[^`]*`/g, " "), file, out, () => i + 1);
  });
  return out;
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  "dist",
  "coverage",
  "__tests__",
  "__fixtures__",
  "__mocks__",
  "fixtures",
  "e2e",
]);

function isTestOrFixture(name: string): boolean {
  return (
    /\.(test|spec|stories)\.(ts|tsx)$/.test(name) ||
    /\.d\.ts$/.test(name) ||
    /(^|[.-])fixtures?\.(ts|tsx)$/.test(name)
  );
}

export function listFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) walk(path.join(d, ent.name));
      } else if (exts.some((e) => ent.name.endsWith(e)) && !isTestOrFixture(ent.name)) {
        out.push(path.join(d, ent.name));
      }
    }
  };
  walk(dir);
  return out.sort();
}

export interface AllowEntry {
  file: string;
  rule: string;
  /** Matched text, case-insensitive. "*" = any text for that rule in that file. */
  text: string;
  why: string;
}

/** One entry per line: `path :: rule-id :: matched text :: why`. `#` starts a comment line. */
export function parseAllowlist(raw: string): AllowEntry[] {
  return raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      const [file, rule, text, ...why] = l.split("::").map((s) => s.trim());
      if (!file || !rule || !text || !why.join("").trim()) {
        throw new Error(`Bad allowlist line (need "path :: rule :: text :: why"): ${l}`);
      }
      return { file, rule, text, why: why.join("::").trim() };
    });
}

/**
 * A `file` ending in "/" covers everything under that folder; a `rule` of "*" covers every rule;
 * a `text` of "*" covers any matched text.
 */
export function isAllowed(hit: Hit, allow: AllowEntry[]): boolean {
  return allow.some(
    (a) =>
      (a.file.endsWith("/") ? hit.file.startsWith(a.file) : a.file === hit.file) &&
      (a.rule === "*" || a.rule === hit.rule) &&
      (a.text === "*" || a.text.toLowerCase() === hit.text.toLowerCase())
  );
}
