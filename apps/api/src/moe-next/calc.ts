// The calculator Moe must use for every derived figure (growth rates, shares, sums), so no number is done in the
// model's head. A small parser — no eval. Powers are supported, so compounding (CAGR) can be expressed.

import { NUMBER } from "./numbers.js";

type Tok = { t: "num"; v: number; text: string } | { t: "id"; v: string } | { t: "op"; v: string };

const FUNCS: Record<string, (...a: number[]) => number> = {
  sqrt: Math.sqrt,
  ln: Math.log,
  log10: Math.log10,
  exp: Math.exp,
  abs: Math.abs,
  min: Math.min,
  max: Math.max,
  pow: Math.pow,
  log: (x, base = 10) => Math.log(x) / Math.log(base),
  round: (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d,
  sum: (...a) => a.reduce((s, x) => s + x, 0),
  avg: (...a) => a.reduce((s, x) => s + x, 0) / a.length,
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

/**
 * An expression as parsed: what calculate evaluates and what its checks read (calc-check.ts). A number keeps the
 * digits as written, so a check can match it against the passages Moe read.
 */
export type CalcNode =
  | { k: "num"; v: number; text: string }
  | { k: "const"; v: number }
  | { k: "neg"; x: CalcNode }
  | { k: "pct"; x: CalcNode }
  | { k: "op"; op: "+" | "-" | "*" | "/" | "^"; l: CalcNode; r: CalcNode }
  | { k: "call"; f: string; args: CalcNode[] };

/** A number as written with its grouping ("11,49,307", "1,149,307", "64,000.5"), from the start of a text. */
const GROUPED = new RegExp(`^(?:${NUMBER})`);

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  const s = src;
  // Whether each open bracket is a function call's: inside one a comma may be a separator, so "max(3,100)" is two
  // arguments, while "sum(1,149,307)" can only be one number.
  const calls: boolean[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    // A comma groups digits only inside a valid grouped number (Indian or Western), and in a call's arguments only
    // when the grouping is unmistakable (two commas or more, or the Indian 2-digit groups).
    const grouped = /\d/.test(c) ? GROUPED.exec(s.slice(i)) : null;
    const commas = grouped ? (grouped[0].match(/[,\u00a0\u202f\u2009]/g)?.length ?? 0) : 0;
    if (grouped && commas > 0 && !(calls[calls.length - 1] && commas === 1)) {
      const exp = /^(e[+-]?\d+)?/i.exec(s.slice(i + grouped[0].length))![0];
      const plain = grouped[0].replace(/[,\u00a0\u202f\u2009]/g, "") + exp;
      out.push({ t: "num", v: parseFloat(plain), text: plain });
      i += grouped[0].length + exp.length;
      continue;
    }
    const num = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i));
    if (num) {
      out.push({ t: "num", v: parseFloat(num[0]), text: num[0] });
      i += num[0].length;
      continue;
    }
    const id = /^[a-z_][a-z0-9_]*/i.exec(s.slice(i));
    if (id) {
      out.push({ t: "id", v: id[0].toLowerCase() });
      i += id[0].length;
      continue;
    }
    if ("+-*/^(),%".includes(c)) {
      if (c === "(") calls.push(out[out.length - 1]?.t === "id");
      else if (c === ")") calls.pop();
      out.push({ t: "op", v: c });
      i++;
      continue;
    }
    if (c === "×") {
      out.push({ t: "op", v: "*" });
      i++;
      continue;
    }
    throw new Error(`unexpected "${c}"`);
  }
  return out;
}

/** Parses an expression; throws on anything it cannot read (an unknown function, a stray character). */
export function parse(src: string): CalcNode {
  const toks = lex(src);
  let p = 0;
  const peek = () => toks[p];
  const take = (v?: string) => {
    const t = toks[p];
    if (!t || (v && !(t.t === "op" && t.v === v))) throw new Error(`expected ${v || "a value"}`);
    p++;
    return t;
  };
  const isOp = (...vs: string[]) => peek()?.t === "op" && vs.includes(peek()!.v as string);
  // expr := term (('+'|'-') term)*   term := unary (('*'|'/') unary)*   unary := '-' unary | power
  // power := postfix ('^' unary)?    postfix := atom '%'?   atom := num | const | func '(' args ')' | '(' expr ')'
  const expr = (): CalcNode => {
    let n = term();
    while (isOp("+", "-")) n = { k: "op", op: take().v as "+" | "-", l: n, r: term() };
    return n;
  };
  const term = (): CalcNode => {
    let n = unary();
    while (isOp("*", "/")) n = { k: "op", op: take().v as "*" | "/", l: n, r: unary() };
    return n;
  };
  const unary = (): CalcNode => {
    if (isOp("-")) {
      take();
      return { k: "neg", x: unary() };
    }
    if (isOp("+")) {
      take();
      return unary();
    }
    return power();
  };
  const power = (): CalcNode => {
    const base = postfix();
    if (isOp("^")) {
      take();
      return { k: "op", op: "^", l: base, r: unary() };
    }
    return base;
  };
  const postfix = (): CalcNode => {
    const n = atom();
    if (isOp("%")) {
      take();
      return { k: "pct", x: n };
    }
    return n;
  };
  const atom = (): CalcNode => {
    const t = take();
    if (t.t === "num") return { k: "num", v: t.v, text: t.text };
    if (t.t === "op" && t.v === "(") {
      const n = expr();
      take(")");
      return n;
    }
    if (t.t === "id") {
      if (t.v in CONSTS) return { k: "const", v: CONSTS[t.v] };
      if (!FUNCS[t.v]) throw new Error(`unknown function "${t.v}"`);
      take("(");
      const args: CalcNode[] = [];
      if (!isOp(")")) {
        args.push(expr());
        while (isOp(",")) {
          take();
          args.push(expr());
        }
      }
      take(")");
      return { k: "call", f: t.v, args };
    }
    throw new Error(`unexpected "${t.v}"`);
  };
  const n = expr();
  if (p < toks.length) throw new Error(`unexpected "${(toks[p] as Tok).v}"`);
  return n;
}

/** The value of a parsed expression. */
export function valueOf(n: CalcNode): number {
  switch (n.k) {
    case "num":
    case "const":
      return n.v;
    case "neg":
      return -valueOf(n.x);
    case "pct":
      return valueOf(n.x) / 100;
    case "call":
      return FUNCS[n.f]!(...n.args.map(valueOf));
    case "op": {
      const l = valueOf(n.l);
      const r = valueOf(n.r);
      if (n.op === "+") return l + r;
      if (n.op === "-") return l - r;
      if (n.op === "*") return l * r;
      if (n.op === "/") return l / r;
      return l ** r;
    }
  }
}

export function evaluate(src: string): number {
  const v = valueOf(parse(src));
  if (!Number.isFinite(v)) throw new Error("the result is not a finite number");
  return v;
}

/** A readable rendering: up to 4 significant decimals, no float noise. */
export function formatNumber(v: number): string {
  if (Number.isInteger(v)) return v.toLocaleString("en-US");
  const abs = Math.abs(v);
  const digits = abs >= 100 ? 1 : abs >= 1 ? 2 : 4;
  return Number(v.toFixed(digits)).toLocaleString("en-US", { maximumFractionDigits: digits });
}
