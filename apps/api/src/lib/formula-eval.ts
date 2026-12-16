/**
 * Formula evaluator (redesign PR-10). A dependency-free, sandboxed arithmetic
 * evaluator — the "derived numbers via CODE, never model arithmetic" guarantee.
 * The model supplies a formula string + named inputs; the SERVER computes the
 * value here. NO `eval`, NO `Function`, NO globals — just a tokenizer + a
 * precedence-climbing parser over a tiny grammar:
 *
 *   expr    := term (('+' | '-') term)*
 *   term    := factor (('*' | '/' | '%') factor)*
 *   factor  := '-' factor | '(' expr ')' | number | identifier
 *
 * Identifiers resolve from the caller-supplied `vars` map (missing → throw).
 * Every failure mode (bad syntax, unknown variable, divide-by-zero, non-finite
 * result, oversized input) throws an Error whose message is a stable code —
 * the compute_metric tool hands it back to the model as a retryable steer.
 */

/** Max formula length + variable count — a runaway formula is a bug, not input. */
const MAX_FORMULA_LEN = 500;
const MAX_TOKENS = 200;

type Token =
  | { t: "num"; v: number }
  | { t: "id"; v: string }
  | { t: "op"; v: "+" | "-" | "*" | "/" | "%" }
  | { t: "lp" }
  | { t: "rp" };

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = input.length;
  while (i < n) {
    const c = input[i]!;
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i += 1;
      continue;
    }
    if (c === "(") {
      tokens.push({ t: "lp" });
      i += 1;
      continue;
    }
    if (c === ")") {
      tokens.push({ t: "rp" });
      i += 1;
      continue;
    }
    if (c === "+" || c === "-" || c === "*" || c === "/" || c === "%") {
      tokens.push({ t: "op", v: c });
      i += 1;
      continue;
    }
    // Number: digits with an optional single decimal point + optional exponent.
    if ((c >= "0" && c <= "9") || c === ".") {
      let j = i + 1;
      while (j < n && ((input[j]! >= "0" && input[j]! <= "9") || input[j] === ".")) j += 1;
      // optional exponent e.g. 1e6
      if (j < n && (input[j] === "e" || input[j] === "E")) {
        j += 1;
        if (j < n && (input[j] === "+" || input[j] === "-")) j += 1;
        while (j < n && input[j]! >= "0" && input[j]! <= "9") j += 1;
      }
      const num = Number(input.slice(i, j));
      if (!Number.isFinite(num)) throw new Error("formula_bad_number");
      tokens.push({ t: "num", v: num });
      i = j;
      continue;
    }
    // Identifier: a letter/underscore start, then letters/digits/underscores.
    if ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_") {
      let j = i + 1;
      while (
        j < n &&
        ((input[j]! >= "a" && input[j]! <= "z") ||
          (input[j]! >= "A" && input[j]! <= "Z") ||
          (input[j]! >= "0" && input[j]! <= "9") ||
          input[j] === "_")
      )
        j += 1;
      tokens.push({ t: "id", v: input.slice(i, j) });
      i = j;
      continue;
    }
    throw new Error(`formula_bad_char:${c}`);
  }
  if (tokens.length > MAX_TOKENS) throw new Error("formula_too_complex");
  return tokens;
}

/**
 * Evaluate `formula` against the named `vars`. Pure + deterministic. Throws a
 * coded Error on any invalid input (never returns NaN/Infinity).
 */
export function evaluateFormula(formula: string, vars: Record<string, number>): number {
  if (typeof formula !== "string" || formula.trim().length === 0) {
    throw new Error("formula_empty");
  }
  if (formula.length > MAX_FORMULA_LEN) throw new Error("formula_too_long");

  const tokens = tokenize(formula);
  if (tokens.length === 0) throw new Error("formula_empty");
  let pos = 0;

  const peek = (): Token | undefined => tokens[pos];
  const next = (): Token | undefined => tokens[pos++];

  function parseExpr(): number {
    let left = parseTerm();
    for (;;) {
      const tk = peek();
      if (tk?.t === "op" && (tk.v === "+" || tk.v === "-")) {
        next();
        const right = parseTerm();
        left = tk.v === "+" ? left + right : left - right;
      } else break;
    }
    return left;
  }

  function parseTerm(): number {
    let left = parseFactor();
    for (;;) {
      const tk = peek();
      if (tk?.t === "op" && (tk.v === "*" || tk.v === "/" || tk.v === "%")) {
        next();
        const right = parseFactor();
        if ((tk.v === "/" || tk.v === "%") && right === 0) throw new Error("formula_div_by_zero");
        left = tk.v === "*" ? left * right : tk.v === "/" ? left / right : left % right;
      } else break;
    }
    return left;
  }

  function parseFactor(): number {
    const tk = next();
    if (!tk) throw new Error("formula_unexpected_end");
    if (tk.t === "op" && tk.v === "-") return -parseFactor();
    if (tk.t === "op" && tk.v === "+") return parseFactor();
    if (tk.t === "num") return tk.v;
    if (tk.t === "id") {
      if (!Object.prototype.hasOwnProperty.call(vars, tk.v)) {
        throw new Error(`formula_unknown_variable:${tk.v}`);
      }
      const val = vars[tk.v];
      if (typeof val !== "number" || !Number.isFinite(val)) {
        throw new Error(`formula_bad_input:${tk.v}`);
      }
      return val;
    }
    if (tk.t === "lp") {
      const inner = parseExpr();
      const close = next();
      if (close?.t !== "rp") throw new Error("formula_unbalanced_parens");
      return inner;
    }
    throw new Error("formula_syntax_error");
  }

  const result = parseExpr();
  if (pos !== tokens.length) throw new Error("formula_trailing_tokens");
  if (!Number.isFinite(result)) throw new Error("formula_non_finite_result");
  return result;
}

/** The set of identifiers referenced by a formula (for validating inputs). */
export function formulaVariables(formula: string): string[] {
  const seen = new Set<string>();
  for (const tk of tokenize(formula)) {
    if (tk.t === "id") seen.add(tk.v);
  }
  return [...seen];
}
