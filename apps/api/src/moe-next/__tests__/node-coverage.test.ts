/**
 * The Moe bench's coverage gate: every label the turn handler's taps write to the turn record is a label `nodeOf`
 * (packages/shared/src/moe/nodes.ts) maps to a registered node, so a label edit or a new tap fails the build instead of
 * silently un-mapping a tile on the system map.
 *
 * How: the tap sites are read out of the source files (comments stripped, strings and templates respected) and every
 * literal found is looked up in an explicit table below. Three things fail loudly:
 *   - a literal in the source that the table does not list (a new tap, or a renamed label);
 *   - a table entry no source line writes any more (a stale entry);
 *   - a tap that passes a variable instead of a literal, unless it is one of the two known funnels listed here.
 * The call-site counts are asserted too, so a tap added in a shape the extractor cannot read still stops here.
 *
 * Activity rows (`traceActivity` in the orchestrator) keep the kinds search, read, calc and check and store every other
 * kind as `note` with the analyst-facing line as the label; those lines are matched by their prefixes (see nodeOf), so
 * each prefix is pinned to its source line here.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ACTIVITY_LINE_NODE,
  FILING_PARTS_LABEL,
  JOB_RECORD_LABELS,
  MOE_NODES,
  RECORD_SCOPE_NODE,
  TRACE_RECORD_HEADER_LABEL,
  TRACE_STEP_KINDS,
  isMoeNodeId,
  nodeOf,
  type StepContext,
  type TraceStepKind,
} from "@simplesurface/shared";

const SRC = fileURLToPath(new URL("../../", import.meta.url));
const read = (rel: string): string => fs.readFileSync(path.join(SRC, rel), "utf8");

/* ── A small reader for TypeScript source: enough to take a call's arguments apart ───────────────────────────────── */

/** The index just past the string, template or comment that starts at `i`; `i` itself when none starts there. */
function skip(src: string, i: number): number {
  const c = src[i];
  if (c === "/" && src[i + 1] === "/") {
    const nl = src.indexOf("\n", i);
    return nl < 0 ? src.length : nl;
  }
  if (c === "/" && src[i + 1] === "*") {
    const end = src.indexOf("*/", i + 2);
    return end < 0 ? src.length : end + 2;
  }
  if (c === "/") {
    // A regex literal (after an operator, an opening bracket or `return`): its quotes are not strings.
    const before = src.slice(Math.max(0, i - 40), i).trimEnd();
    if (before === "" || "(,=:[!&|?{};".includes(before.slice(-1)) || /\breturn$/.test(before)) {
      let inClass = false;
      for (let j = i + 1; j < src.length && src[j] !== "\n"; j++) {
        const d = src[j];
        if (d === "\\") j++;
        else if (d === "[") inClass = true;
        else if (d === "]") inClass = false;
        else if (d === "/" && !inClass) {
          let k = j + 1;
          while (/[a-z]/.test(src[k] ?? "")) k++;
          return k;
        }
      }
    }
    return i;
  }
  if (c === '"' || c === "'") {
    let j = i + 1;
    while (j < src.length && src[j] !== c) j += src[j] === "\\" ? 2 : 1;
    return Math.min(j + 1, src.length);
  }
  if (c === "`") {
    let j = i + 1;
    while (j < src.length && src[j] !== "`") {
      if (src[j] === "\\") j += 2;
      else if (src[j] === "$" && src[j + 1] === "{") j = matchGroup(src, j + 1) + 1;
      else j++;
    }
    return Math.min(j + 1, src.length);
  }
  return i;
}

/** The index of the bracket that closes the one at `open`. */
function matchGroup(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; ) {
    const j = skip(src, i);
    if (j !== i) {
      i = j;
      continue;
    }
    const c = src[i]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  throw new Error("unbalanced source");
}

/** `src` with every comment blanked (same length), so a tap named in a comment is not a tap. */
function withoutComments(src: string): string {
  let out = "";
  for (let i = 0; i < src.length; ) {
    const c = src[i];
    if (c === "/" && (src[i + 1] === "/" || src[i + 1] === "*")) {
      const j = skip(src, i);
      out += src.slice(i, j).replace(/[^\n]/g, " ");
      i = j;
      continue;
    }
    const j = skip(src, i);
    if (j !== i) {
      out += src.slice(i, j);
      i = j;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** The top-level comma-separated parts of `text`, trimmed. */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let from = 0;
  let depth = 0;
  for (let i = 0; i < text.length; ) {
    const j = skip(text, i);
    if (j !== i) {
      i = j;
      continue;
    }
    const c = text[i]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) {
      parts.push(text.slice(from, i).trim());
      from = i + 1;
    }
    i++;
  }
  const last = text.slice(from).trim();
  if (last) parts.push(last);
  return parts;
}

/** Every call of `callee` in `code`: its arguments as written. `callee` is a regex source ending before the paren. */
function callsOf(code: string, callee: string): string[][] {
  const re = new RegExp(`${callee}\\(`, "g");
  const out: string[][] = [];
  for (let m = re.exec(code); m; m = re.exec(code)) {
    const open = m.index + m[0].length - 1;
    out.push(splitTop(code.slice(open + 1, matchGroup(code, open))));
  }
  return out;
}

type Lit = { text: string; dynamic: boolean };
/** A string or template literal as source: its text (a template cut at its first `${`), or null for any other expression. */
function literalOf(expr: string): Lit | null {
  const s = /^"((?:[^"\\]|\\.)*)"$/.exec(expr);
  if (s) return { text: s[1]!, dynamic: false };
  const t = /^`((?:[^`\\$]|\\.|\$(?!\{))*)(\$\{[\s\S]*)?`$/.exec(expr);
  if (t) return { text: t[1]!, dynamic: t[2] !== undefined };
  return null;
}

/** The value of `key:` in an object literal written as `{ ... }`, or undefined. */
function propOf(obj: string, key: string): string | undefined {
  if (!obj.startsWith("{")) return undefined;
  for (const part of splitTop(obj.slice(1, -1))) {
    const m = new RegExp(`^${key}\\s*:\\s*([\\s\\S]*)$`).exec(part);
    if (m) return m[1]!.trim();
  }
  return undefined;
}

const norm = (s: string): string => s.replace(/\s+/g, " ").trim();

const ORCH = read("routes/moe/orchestrator.ts");
const ORCH_CODE = withoutComments(ORCH);
const RUN_CODE = withoutComments(read("moe-next/run.ts"));
const PLAN_CODE = withoutComments(read("moe-next/plan.ts"));
const TOOLS_CODE = withoutComments(read("moe-next/tools.ts"));
// Moe draws pictures (22 Oct): the image tool records its check's model call and its own activity line.
const IMAGE_CODE = withoutComments(read("moe-next/image.ts"));
const TRACE_CODE = withoutComments(read("moe-next/trace.ts"));
const PUT_CODE = withoutComments(read("routes/moe/put-in-report.ts"));

/** What a node id is, for the assertions: registered or not. */
const registered = (id: string | null): boolean => id !== null && isMoeNodeId(id);

/* ── 1. The turn handler's own taps: rec.step / rec.done ─────────────────────────────────────────────────────────── */

/** `rec.step`/`rec.done` taps in the orchestrator, by `kind|label` (a template label is cut at its `${`). Each lists
 *  the row's node. `ctx` is the parent or correction context the node depends on, where it does. */
const ORCHESTRATOR_TAPS: Record<string, { node: string; ctx?: StepContext }> = {
  "gate|gate": { node: "turn.gate" },
  "brief|briefing": { node: "turn.brief" },
  "ack|ack": { node: "turn.ack" },
  "note|so far": { node: "turn.voice.sofar" },
  "plan|plan": { node: "turn.plan" },
  "report|put_in_report": { node: "tool.put_in_report" },
  // The figure check and its doubts are children of the put_in_report row (parentSeq: h.seq).
  "check|figure check": { node: "filing.figure_check" },
  "check|doubt": {
    node: "filing.figure_check",
    ctx: { parent: { kind: "report", label: "put_in_report" } },
  },
  "report|filed this answer": { node: "filing.apply" },
  "file|make_file": { node: "tool.make_file" },
  "note|round ": { node: "turn.research" },
  "write|answer": { node: "turn.answer" },
  "source|sources": { node: "turn.sources" },
  "note|persisted": { node: "turn.persist" },
  // 11 Nov: the check's "Not done" line when the correction still missed, on the record only (never in the answer).
  "error|error": { node: "turn.error" },
};

/** The taps that pass a variable by design: the activity funnel (traceActivity). Anything else passing one fails. */
const KNOWN_VARIABLE_TAPS = ["kind|a.text"];

describe("the turn handler's taps (rec.step / rec.done in orchestrator.ts)", () => {
  const calls = callsOf(ORCH_CODE, String.raw`\brec\.(?:step|done)`);
  const rawCount = (ORCH.match(/\brec\.(?:step|done)\(/g) ?? []).length;
  const found = calls.map((args) => {
    const kind = literalOf(args[0] ?? "");
    const label = literalOf(args[1] ?? "");
    return kind && label
      ? { key: `${kind.text}|${label.text}`, literal: true as const, dynamic: label.dynamic }
      : { key: `${args[0]}|${args[1]}`, literal: false as const, dynamic: false };
  });
  const literals = found.filter((f) => f.literal);
  const variables = found.filter((f) => !f.literal);

  it("finds every call site: the count of rec.step/rec.done calls is the count of literals plus the known funnel", () => {
    expect(rawCount, "rec.step/rec.done mentions in the source").toBe(calls.length);
    expect(calls.length).toBe(literals.length + KNOWN_VARIABLE_TAPS.length);
    expect(
      variables.map((v) => v.key),
      "a tap passes a variable: list it in KNOWN_VARIABLE_TAPS and make sure its labels are covered below"
    ).toEqual(KNOWN_VARIABLE_TAPS);
  });

  it("maps every literal a tap writes to a registered node, and lists no label the source no longer writes", () => {
    for (const f of literals) {
      const want = ORCHESTRATOR_TAPS[f.key];
      expect(want, `a tap writes ${f.key} and ORCHESTRATOR_TAPS does not list it`).toBeDefined();
      const [kind, ...rest] = f.key.split("|");
      const label = f.dynamic ? `${rest.join("|")}1` : rest.join("|");
      const id = nodeOf({ kind: kind as TraceStepKind, label }, want!.ctx);
      expect(registered(id), `${f.key} → ${id}`).toBe(true);
      expect(id, f.key).toBe(want!.node);
    }
    const written = new Set(literals.map((f) => f.key));
    for (const key of Object.keys(ORCHESTRATOR_TAPS))
      expect(written.has(key), `ORCHESTRATOR_TAPS lists ${key}, which no tap writes`).toBe(true);
  });

  it("only writes kinds the contract knows", () => {
    for (const f of literals)
      expect(TRACE_STEP_KINDS as readonly string[], f.key).toContain(f.key.split("|")[0]);
  });

  it("is the only file whose code calls rec.step / rec.done besides the mirror in trace.ts", () => {
    const skipDir = new Set(["__tests__", "node_modules", "test-utils"]);
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) return skipDir.has(e.name) ? [] : walk(p);
        return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
      });
    const tapRe = /\b(?:rec|turnRecord)\.(?:step|done)\(/;
    const users = walk(SRC)
      .filter((f) => {
        const raw = fs.readFileSync(f, "utf8");
        // The cheap test first: only a file that mentions a tap at all is read as code.
        return tapRe.test(raw) && tapRe.test(withoutComments(raw));
      })
      .map((f) => path.relative(SRC, f).split(path.sep).join("/"))
      .sort();
    // Records outside the turn go by other names (jrec, orec, event, frec, prec): section 5 reads their taps.
    expect(users, "a file other than the orchestrator and trace.ts now writes record rows").toEqual(
      ["moe-next/trace.ts", "routes/moe/orchestrator.ts"].sort()
    );
  });

  it("tells the turn's doubts from the filing's by the parent row", () => {
    expect(
      nodeOf({ kind: "check", label: "doubt" }, { parent: { kind: "note", label: "round 2" } })
    ).toBe("turn.check.doubts");
    expect(
      nodeOf(
        { kind: "check", label: "doubt" },
        { parent: { kind: "report", label: "put_in_report" } }
      )
    ).toBe("filing.figure_check");
  });
});

/* ── 2. Paid steps: the cost trace's labels, mirrored as model / spend rows ──────────────────────────────────────── */

/** A model step's label (TurnStep.step) → the node of its `model` row. */
const MODEL_LABELS: Record<string, string> = {
  research: "turn.research",
  write: "turn.answer",
  image: "turn.images",
  check: "turn.check.claims",
  fix: "turn.check.claims",
  plan: "turn.plan",
  "voice.start": "turn.ack",
  "voice.round": "turn.voice.round",
  "voice.sofar": "turn.voice.sofar",
  "voice.answer": "turn.voice.answer",
  // moe-next/image.ts: the picture check before a picture is drawn.
  "image.check": "tool.image",
};

/** A search or read's provider cost (ctx.spend) → the node of its `spend` row, which is the tool's. */
const SPEND_NODES: Record<string, string> = {
  search: "tool.search",
  read: "tool.read",
  // A drawn picture's cost (run.ts, the image tool's drew()): a spend row "draw cost".
  draw: "tool.image",
};

describe("the paid steps (model and spend rows)", () => {
  const strings = (calls: string[][], at: number): string[] =>
    calls.map((a) => literalOf(a[at] ?? "")?.text ?? `<${a[at]}>`);

  it("reads the model labels from run.ts record(), plan.ts and the voice moments, and maps each", () => {
    const fromRun = strings(callsOf(RUN_CODE, String.raw`\brecord`), 0);
    const fromPlan = [...PLAN_CODE.matchAll(/\bstep:\s*"([^"]+)"/g)].map((m) => m[1]!);
    const voiceStepCalls = callsOf(ORCH_CODE, String.raw`\bvoiceStep`);
    const meterLateCalls = callsOf(ORCH_CODE, String.raw`\bmeterLate`);
    const fromVoice = [...strings(voiceStepCalls, 0), ...strings(meterLateCalls, 0)];
    // The image tool records its one model call through the record() run.ts hands it.
    const fromImage = strings(callsOf(IMAGE_CODE, String.raw`\bctx\.record`), 0);
    expect(fromImage).toEqual(["image.check"]);

    // The shapes the extractor reads: run.ts has five record() calls, plan.ts one TurnStep, the orchestrator five
    // voiceStep() moments, all before the answer shows (12 Nov: nothing is metered after it, so no meterLate).
    expect(fromRun.sort()).toEqual(["check", "fix", "image", "research", "write"]);
    expect(fromPlan).toEqual(["plan"]);
    expect(fromVoice.filter((s) => s.startsWith("<"))).toEqual([]);
    expect(
      fromVoice.filter((s) => !s.startsWith("<")).sort(),
      "a voice moment was added, renamed or dropped"
    ).toEqual(["voice.answer", "voice.round", "voice.sofar", "voice.start"].sort());

    const labels = new Set([
      ...fromRun,
      ...fromImage,
      ...fromPlan,
      ...fromVoice.filter((s) => !s.startsWith("<")),
    ]);
    for (const label of labels) {
      expect(
        MODEL_LABELS[label],
        `a paid step is labelled "${label}" and MODEL_LABELS lacks it`
      ).toBeDefined();
      const id = nodeOf({ kind: "model", label });
      expect(registered(id), `model/${label} → ${id}`).toBe(true);
      expect(id, label).toBe(MODEL_LABELS[label]);
    }
    for (const label of Object.keys(MODEL_LABELS))
      expect(labels.has(label), `MODEL_LABELS lists "${label}", which no step writes`).toBe(true);
  });

  it("pins mirrorTurnStep's two row shapes: a model row labelled by the step, a spend row labelled '<step> cost'", () => {
    expect(norm(TRACE_CODE)).toContain(
      'rec.done(isModel ? "model" : "spend", isModel ? s.step : `${s.step} cost`,'
    );
    expect(norm(TRACE_CODE)).toContain("const isModel = !!(s.model || s.host);");
  });

  it("reads the spend labels from ctx.spend() and maps each to its tool", () => {
    const spent = callsOf(TOOLS_CODE, String.raw`\bctx\.spend`).map(
      (a) => literalOf(a[1] ?? "")?.text
    );
    expect(spent.sort(), "a paid tool step was added: its '<what> cost' row needs a node").toEqual([
      "read",
      "search",
    ]);
    for (const what of spent as string[]) {
      const id = nodeOf({ kind: "spend", label: `${what} cost` });
      expect(registered(id), `spend/${what} cost → ${id}`).toBe(true);
      expect(id).toBe(SPEND_NODES[what]);
    }
    // The picture's cost is pushed by run.ts itself (no model, no host: a spend row).
    expect(norm(RUN_CODE)).toContain('step: "draw",');
    expect(nodeOf({ kind: "spend", label: "draw cost" })).toBe(SPEND_NODES.draw);
  });

  it("finds exactly three mirrorTurnStep call sites (run.ts, plan.ts, the orchestrator's voice)", () => {
    const sitesIn = (code: string) => callsOf(code, String.raw`\bmirrorTurnStep`).length;
    expect([sitesIn(RUN_CODE), sitesIn(PLAN_CODE), sitesIn(ORCH_CODE)]).toEqual([1, 1, 1]);
    // run.ts hands both paid-step shapes through pushStep: record(step, call), the tools' spend() and a picture's drew().
    expect(callsOf(RUN_CODE, String.raw`\bpushStep`)).toHaveLength(3);
  });
});

/* ── 3. The record's own rows (trace.ts) ─────────────────────────────────────────────────────────────────────────── */

describe("the record's own rows (trace.ts)", () => {
  it("writes 'trace truncated', 'Done' and 'Stopped', and nothing else by its own hand", () => {
    const labels = [
      ...TRACE_CODE.matchAll(/\blabel:\s*(?:outcome\.ok \? )?"([^"]+)"(?: : "([^"]+)")?/g),
    ].flatMap((m) => [m[1]!, m[2]].filter(Boolean) as string[]);
    expect(labels.sort()).toEqual(["Done", "Stopped", "trace truncated"]);
    expect(norm(TRACE_CODE)).toMatch(/kind: "note", label: "trace truncated"/);
    expect(norm(TRACE_CODE)).toMatch(/kind: "done", label: outcome\.ok \? "Done" : "Stopped"/);
    expect(nodeOf({ kind: "note", label: "trace truncated" })).toBe("turn.done");
    expect(nodeOf({ kind: "done", label: "Done" })).toBe("turn.done");
    expect(nodeOf({ kind: "done", label: "Stopped" })).toBe("turn.done");
  });
});

/* ── 4. Activity rows: what the research loop and its tools show, stored under traceActivity ─────────────────────── */

/**
 * An activity line is stored with its own kind when that is search, read, calc or check, and as a `note` otherwise
 * (orchestrator.ts traceActivity). Each source line is listed by its activity kind and the text its label starts with;
 * `samples` are labels as the line builds them (each must start with that text), `node` what they map to.
 */
const ACTIVITY_LINES: Record<string, { samples: string[]; node: string }> = {
  // run.ts: the check's two lines and the quiet doubt.
  "check|Checking ": {
    samples: ["Checking 4 claims against their sources"],
    node: "turn.check.claims",
  },
  "check|Checked ": {
    samples: ["Checked 1 claim against their sources"],
    node: "turn.check.claims",
  },
  "check|doubt": { samples: ["doubt"], node: "turn.check.doubts" },
};

/**
 * content/quickwins: the lines whose words are content-store keys carry a stable line id (shared nodes.ts
 * ACTIVITY_LINE_NODE) beside their words, and the bench maps them by it. `kind|line id` → the node; `samples` are the
 * words today's defaults write, which rows recorded before the ids still map by.
 */
const ACTIVITY_LINE_IDS: Record<string, { samples: string[]; node: string }> = {
  "file|file.reading": {
    samples: ["Reading the attached file", "Reading 3 attached files"],
    node: "turn.research",
  },
  "image|image.reading": {
    samples: ["Reading the attached image", "Reading 2 attached images"],
    node: "turn.images",
  },
  // A file that could not be read: run.ts (attached) and tools.ts (read by address) write the same wording.
  "note|file.unread": { samples: ["Couldn't read Q3 report.pdf"], node: "tool.read" },
  "note|image.unread": { samples: ["Couldn't read image 2"], node: "turn.images" },
  "note|answer.kept": {
    samples: ["Kept the full answer written with the last step"],
    node: "turn.answer",
  },
  "note|budget.research": {
    samples: ["Research budget reached — writing the answer"],
    node: "turn.budget",
  },
  "note|budget.report": {
    samples: ["This chat is at its budget, so I'm answering from what I have"],
    node: "turn.budget",
  },
  // H3: a call to a tool the turn did not offer, refused (copy:tools.NOT_OFFERED).
  "note|tool.refused": {
    samples: [],
    node: "turn.research",
  },
  // G3: a search Exa refused, or our account with Exa failed (copy:tools.SEARCH_LINES). New with their ids.
  "note|search.refused": { samples: [], node: "tool.search" },
  "note|search.unavailable": { samples: [], node: "tool.search" },
  // R1: a host was slow and the call went to the next one. New with its id, so no row maps by its words.
  "note|host.slow": { samples: [], node: "turn.research" },
  // H4: a block the page did not make (copy:receipt.CANVAS_SKIPPED), and an answer kept when the turn ran out of time
  // (copy:run.OUT_OF_TIME_LINE). New with their ids.
  "note|canvas.skipped": { samples: [], node: "tool.canvas" },
  "note|answer.out_of_time": { samples: [], node: "turn.answer" },
  // H3: the spend boundary line is content (copy:run.BOUNDARY_NOTE), sent with its id.
  "note|budget.boundary": {
    samples: ["Stopping here: this answer reached its spend limit"],
    node: "turn.budget",
  },
  "file|file.read": { samples: ["Read Q3 report.pdf"], node: "tool.read" },
  "file|file.offered": { samples: ["Offered a file"], node: "tool.make_file" },
  // C6: the answer's canvas receipt; rows recorded before it carry the per-block lines.
  "canvas|canvas.placed": {
    samples: [
      "Placed on the canvas: table, chart, image",
      "Placed on the canvas: table. Changed: note",
      "Placed a table on the canvas",
      "Placed a note on the canvas: Revenue by year",
    ],
    node: "tool.canvas",
  },
  // C2: change_on_canvas's line.
  "canvas|canvas.changed": {
    samples: [
      "Changed on the canvas: note",
      "Changed a note on the canvas",
      "Moved a table on the canvas",
      "Removed a text from the canvas",
    ],
    node: "tool.canvas",
  },
  "file|report.step": {
    samples: [
      "This answer goes into the report when it is done",
      "Charted a table in the report",
      "Put it into the report",
      "Put an answer into the report",
    ],
    node: "tool.put_in_report",
  },
  // moe-next/image.ts: a picture drawn, in the chat (and on the canvas).
  "image|image.drawn": {
    samples: ["Drew an image", "Drew an image and placed it on the canvas"],
    node: "tool.image",
  },
};

/** A line id passed as an expression: the ids it can take. */
const LINE_EXPRESSIONS: Record<string, string[]> = {
  "failed.line": [
    "failed.search",
    "failed.read",
    "failed.calculate",
    "failed.place_on_canvas",
    "failed.change_on_canvas",
    "failed.make_file",
    "failed.put_in_report",
    "failed.edit_simpledoc",
    "failed.generate_image",
    "failed.edit_file",
    "failed.edit_simplesheet",
    "failed.rename_file",
    "failed.read_help",
    "failed.step",
  ],
  // G3: a search Exa refused, or one our account can't run.
  searchLine: ["search.unavailable", "search.refused"],
};

/** Activity lines whose text is not a literal and that carry no line id: the expression, and where it comes from. */
const ACTIVITY_EXPRESSIONS = {
  "note|searchDownLine()": "tools.ts searchDownLine() (copy:run.SEARCH_DOWN_LINE)",
} as const;

/** tools.ts FAILED: the tool that threw → the node its "<words> failed" line belongs to. */
const FAILED_NODES: Record<string, string> = {
  search: "tool.search",
  read: "tool.read",
  calculate: "tool.calculate",
  place_on_canvas: "tool.canvas",
  change_on_canvas: "tool.canvas",
  make_file: "tool.make_file",
  put_in_report: "tool.put_in_report",
  edit_simpledoc: "tool.edit_simpledoc",
  generate_image: "tool.image",
  edit_file: "tool.edit_file",
  edit_simplesheet: "tool.edit_simplesheet",
  rename_file: "tool.rename_file",
  read_help: "tool.read_help",
};

/** The kinds stored under their own name, and so mapped by kind alone. */
const OWN_KIND = new Set(["search", "read", "calc"]);

describe("activity rows (tools.ts, run.ts, the quiet doubt)", () => {
  /** [kind, text expression, file] of every activity the research loop and its tools emit. */
  const sites: Array<{ kind: string; text: string; file: string; line?: string }> = [];
  const variableSites: string[] = [];
  const take = (calls: string[][], at: number, file: string, label: string) => {
    for (const args of calls) {
      const obj = args[at] ?? "";
      const kind = literalOf(propOf(obj, "kind") ?? "")?.text;
      const text = propOf(obj, "text");
      const line = propOf(obj, "line");
      if (kind && text !== undefined) sites.push({ kind, text, file, ...(line ? { line } : {}) });
      else variableSites.push(`${label}(${obj})`);
    }
  };
  take(callsOf(TOOLS_CODE, String.raw`\bctx\.activity`), 0, "tools.ts", "ctx.activity");
  take(callsOf(RUN_CODE, String.raw`(?<![.\w])note`), 0, "run.ts", "note");
  take(callsOf(RUN_CODE, String.raw`\binput\.onActivity\?\.`), 0, "run.ts", "onActivity");
  take(callsOf(IMAGE_CODE, String.raw`\bctx\.activity`), 0, "image.ts", "ctx.activity");

  // H1: the canvas receipt is written where the ledger is (run.ts noteAction), not by each canvas tool. H4: noteAction
  // also writes the "not made" line, and the run keeps a draft (out of time, or no answer from the write) with a line.
  it("finds every activity call site: 15 in tools.ts, 16 note() and 1 literal onActivity in run.ts", () => {
    const rawTools = (read("moe-next/tools.ts").match(/\bctx\.activity\(/g) ?? []).length;
    const rawNote = (read("moe-next/run.ts").match(/(?<![.\w])note\(/g) ?? []).length;
    expect(sites.filter((s) => s.file === "tools.ts")).toHaveLength(15);
    expect(sites.filter((s) => s.file === "run.ts")).toHaveLength(17);
    expect(sites.filter((s) => s.file === "image.ts")).toHaveLength(1);
    expect(rawTools).toBe(15);
    // note() is also defined in run.ts (`const note = (...)`, not a call); a call is `note({`.
    expect(rawNote).toBe(16);
    // The one variable: note() hands its entry on (`input.onActivity?.(entry)`).
    expect(variableSites).toEqual(["onActivity(entry)"]);
  });

  it("pins traceActivity's kind rule: search, read, calc and check keep their kind, every other kind is a note", () => {
    expect(norm(ORCH_CODE)).toContain(
      'a.kind === "search" || a.kind === "read" || a.kind === "calc" || a.kind === "check" ? a.kind : "note"'
    );
  });

  it("covers every line: each prefix is listed, maps to a registered node, and is the start of what its source writes", () => {
    const seen = new Set<string>();
    for (const s of sites) {
      const lit = literalOf(s.text);
      if (s.line !== undefined) {
        // content/quickwins: mapped by its line id, whatever its words say.
        const idLit = literalOf(s.line);
        const ids = idLit && !idLit.dynamic ? [idLit.text] : LINE_EXPRESSIONS[s.line];
        expect(ids, `${s.file}: a line id this test cannot read: ${s.line}`).toBeDefined();
        const stored = s.kind === "check" ? "check" : "note";
        for (const id of ids!) {
          const key = `${s.kind}|${id}`;
          const node = ACTIVITY_LINE_NODE[id];
          expect(node, `${s.file}: line id ${id} is not in ACTIVITY_LINE_NODE`).toBeDefined();
          expect(registered(node!), `${id} → ${node}`).toBe(true);
          expect(
            nodeOf({ kind: stored, label: "Words an admin edited", line: id }),
            `${key}: an edited line keeps its node`
          ).toBe(node);
          expect(
            nodeOf({ kind: stored, label: "Words an admin edited", input: { line: id } }),
            `${key}: a recorded row (input.line) keeps its node`
          ).toBe(node);
          const want = ACTIVITY_LINE_IDS[key];
          if (want) {
            expect(node, key).toBe(want.node);
            // Rows recorded before the ids existed still map by today's words.
            for (const label of want.samples)
              expect(nodeOf({ kind: stored, label }), label).toBe(want.node);
          } else {
            expect(id, `${s.file}: list ${key} in ACTIVITY_LINE_IDS`).toMatch(/^failed\./);
          }
          seen.add(key);
        }
        continue;
      }
      if (OWN_KIND.has(s.kind)) {
        // A search, read or calc row maps by its kind alone, whatever its line says.
        const id = nodeOf({ kind: s.kind as TraceStepKind, label: "x" });
        expect(registered(id), `${s.file} ${s.kind} → ${id}`).toBe(true);
        seen.add(`${s.kind}|*`);
        continue;
      }
      if (!lit || (lit.dynamic && lit.text === "")) {
        expect(
          Object.keys(ACTIVITY_EXPRESSIONS),
          `${s.file}: an activity of kind "${s.kind}" has a text this test cannot read: ${s.text}`
        ).toContain(`${s.kind}|${s.text}`);
        seen.add(`${s.kind}|${s.text}`);
        continue;
      }
      const key = `${s.kind}|${lit.text}`;
      const want = ACTIVITY_LINES[key];
      expect(
        want,
        `${s.file}: an activity line starts with "${lit.text}" (kind ${s.kind}); list it in ACTIVITY_LINES`
      ).toBeDefined();
      seen.add(key);
      const stored = s.kind === "check" ? "check" : "note";
      for (const label of want!.samples) {
        expect(
          label.startsWith(lit.text),
          `sample "${label}" must start with the source text "${lit.text}"`
        ).toBe(true);
        const id = nodeOf({ kind: stored, label });
        expect(registered(id), `${stored}/${label} → ${id}`).toBe(true);
        expect(id, `${stored}/${label}`).toBe(want!.node);
      }
    }
    for (const key of Object.keys(ACTIVITY_LINES))
      expect(seen.has(key), `ACTIVITY_LINES lists "${key}", which no source line writes`).toBe(
        true
      );
    for (const key of Object.keys(ACTIVITY_EXPRESSIONS))
      expect(seen.has(key), `ACTIVITY_EXPRESSIONS lists ${key}, which no source line writes`).toBe(
        true
      );
    for (const key of Object.keys(ACTIVITY_LINE_IDS))
      expect(seen.has(key), `ACTIVITY_LINE_IDS lists ${key}, which no source line writes`).toBe(
        true
      );
    // Every id the registry maps is sent by some line.
    // deep-research (L3): gather's line is sent from its own file (a helper-only tool), by its literal id.
    const gatherIds = [...read("deep-research/gather.ts").matchAll(/\bline: "([^"]+)"/g)].map(
      (m) => m[1]!
    );
    // H4: the stopped turn's receipt is sent by the orchestrator's own step (emitStep), by its literal id.
    const orchestratorIds = [
      ...read("routes/moe/orchestrator.ts").matchAll(/\bline: "(receipt\.[^"]+)"/g),
    ].map((m) => m[1]!);
    for (const id of Object.keys(ACTIVITY_LINE_NODE))
      expect(
        [...seen].some((k) => k.endsWith(`|${id}`)) ||
          gatherIds.includes(id) ||
          orchestratorIds.includes(id),
        `ACTIVITY_LINE_NODE lists ${id}, which no line sends`
      ).toBe(true);
  });

  it("maps the two budget notes by the constants run.ts writes", () => {
    // Read from the source (not imported: run.ts pulls in the whole model client).
    const notes = ["BOUNDARY_NOTE", "REPORT_BUDGET_NOTE"].map((name) => {
      const m = new RegExp(`export const ${name} = ("(?:[^"\\\\]|\\\\.)*");`).exec(RUN_CODE);
      expect(m, `run.ts no longer has a literal ${name}`).not.toBeNull();
      return literalOf(m![1]!)!.text;
    });
    for (const note of notes)
      expect(nodeOf({ kind: "note", label: note }), note).toBe("turn.budget");
  });

  it("maps the search-down line by the constant tools.ts writes", () => {
    const m = /export const SEARCH_DOWN_LINE =\s*("(?:[^"\\]|\\.)*");/.exec(
      read("moe-next/search-down.ts")
    );
    expect(m, "search-down.ts no longer has a literal SEARCH_DOWN_LINE").not.toBeNull();
    expect(nodeOf({ kind: "note", label: literalOf(m![1]!)!.text })).toBe("tool.search");
  });

  it("maps every line put_in_report returns (and nothing else is returned)", () => {
    // content/quickwins: the step lines are the content key copy:put-in-report.STEP_LINES; read its defaults here.
    const table =
      /defineTable\("copy:put-in-report\.STEP_LINES",\s*\{([^}]*)\}/.exec(PUT_CODE)?.[1] ?? "";
    const defaults = Object.fromEntries(
      [...table.matchAll(/(\w+):\s*"([^"]+)"/g)].map((m) => [m[1]!, m[2]!])
    );
    expect(Object.keys(defaults).sort()).toEqual(["answer", "chart", "content", "putting", "this"]);
    const lines = [defaults.this!, defaults.chart!, defaults.content!, defaults.answer!].sort();
    expect(lines, "put_in_report returns a step line the map does not know").toEqual(
      [
        "Charted a table in the simpledoc",
        "Put an answer into the simpledoc",
        "Put it into the simpledoc",
        "This answer goes into the simpledoc when it is done",
      ].sort()
    );
    // Nothing else is returned as a step: every step the tool returns is a STEP_LINES entry.
    expect(
      [...PUT_CODE.matchAll(/(?:\bstep:|\bconst step =)[^\n]*/g)].flatMap((m) => [
        ...m[0].matchAll(/"([^"]+)"/g),
      ])
    ).toEqual([]);
    for (const line of lines)
      expect(nodeOf({ kind: "note", label: line }), line).toBe("tool.put_in_report");
    // The strip's own step (orchestrator emitStep) carries the line id too.
    expect(norm(ORCH_CODE)).toContain(
      'step: (text) => emitStep({ kind: "file", label: text, round, line: "report.step" })'
    );
    // "Putting this answer into the simpledoc" goes to the strip only (input.step → emitStep), never to the record.
    expect(
      callsOf(ORCH_CODE, String.raw`\brec\.(?:step|done)`).some((a) =>
        /Putting this answer/.test(a.join(" "))
      )
    ).toBe(false);
    expect(nodeOf({ kind: "note", label: "Putting this answer into the simpledoc" })).toBeNull();
  });

  it("maps every tool that can fail by the words tools.ts FAILED gives it, and the fallback", () => {
    const body = /const FAILED:[^=]*=\s*\{([^}]*)\}/.exec(TOOLS_CODE)?.[1] ?? "";
    const failed = Object.fromEntries(
      [...body.matchAll(/(\w+):\s*"([^"]+)"/g)].map((m) => [m[1]!, m[2]!])
    );
    const nodes = FAILED_NODES;
    expect(Object.keys(failed).sort(), "a tool was added to FAILED").toEqual(
      Object.keys(nodes).sort()
    );
    for (const [tool, words] of Object.entries(failed))
      expect(nodeOf({ kind: "note", label: `${words} failed` }), tool).toBe(nodes[tool]);
    expect(nodeOf({ kind: "note", label: "A step failed" })).toBe("turn.research");
    // content/quickwins: the words are the key copy:tools.FAILED; each line carries failed.<tool>, mapped the same way.
    expect(norm(TOOLS_CODE)).toContain("`${v} failed`");
    for (const [tool, node] of Object.entries(nodes))
      expect(nodeOf({ kind: "note", label: "Edited words", line: `failed.${tool}` }), tool).toBe(
        node
      );
    expect(nodeOf({ kind: "note", label: "Edited words", line: "failed.step" })).toBe(
      "turn.research"
    );
  });
});

/* ── 5. Records outside the turn (Move 2a): offers, jobs, job events, filings, post-turn requests ────────────────── */

/** The files that write records outside the turn; each record goes by one of the names in SCOPED_TAP there. */
const SCOPED_FILES = [
  "lib/file-jobs.ts",
  "routes/moe/files.ts",
  "routes/moe/file.ts",
  "document-agents/pptx.ts",
  // feat/workflows: the runner's record (the turn's in a turn, the job's in a job).
  "workflows/runner.ts",
  "workflows/helper.ts",
] as const;
const SCOPED_TAP = String.raw`\b(?:jrec|orec|event|frec|prec|wrec)\.(?:step|done)`;

/** `kind|label` → node of every row those records write by their own hand. */
const SCOPED_TAPS: Record<string, string> = {
  "file|job.start": "job.runner",
  "file|job.material": "job.runner",
  "file|job.heartbeat": "job.runner",
  "file|job.step": "job.runner",
  "file|job.end": "job.runner",
  "file|job.stale": "job.runner",
  "file|job.stop": "job.runner",
  "file|offer.declined": "job.offer",
  "file|offer.start refused": "job.offer",
  "file|offer.made": "job.offer",
  "file|slides.plan": "job.pptx",
  "file|slides.planned": "job.pptx",
  "file|slides.result": "job.pptx",
  "report|filing.start": "filing.planner",
  "report|filing.result": "filing.apply",
  "report|filing.parts": "filing.apply",
  // feat/workflows: one literal per block, the fan-out's items, the definition, the library pick.
  "note|wf.definition": "wf.runner",
  "note|wf.helper": "wf.helper",
  "note|wf.fanout": "wf.fanout",
  "note|wf.item": "wf.fanout",
  "note|wf.check": "wf.check",
  "note|wf.merge": "wf.merge",
  "note|wf.handoff": "wf.handoff",
  "note|wf.gate": "wf.gate",
  "note|wf.skills": "wf.library",
};

/**
 * The label of every model call a record outside the turn writes (call-capture.ts recordCalls / callLabel) → its node.
 * A label ending in a space is a template's prefix: CALL_LABEL_SAMPLES lists labels it makes.
 */
const CALL_LABELS: Record<string, string> = {
  "voice.outcome": "job.runner",
  filing: "filing.planner",
  "filing.plan": "filing.planner",
  "filing.write": "filing.writer",
  "slides review": "job.pptx.checks",
  "slides ": "job.pptx",
  // lib/file-jobs.ts JOB_CALLS, by format, and its fallback.
  slides: "job.pptx",
  maker: "job.xlsx",
  docx: "job.docx",
  job: "job.runner",
};
/** Labels the slide maker's template makes (its tally steps, slide-maker/make.ts): each maps by its step. */
const CALL_LABEL_SAMPLES: Record<string, string> = {
  "slides read facts": "job.pptx",
  "slides plan": "job.pptx",
  "slides fill": "job.pptx",
  "slides edit fill": "job.pptx",
  "slides draw": "job.pptx",
  "slides check": "job.pptx.checks",
  "slides fix round 2": "job.pptx.checks",
  "slides repair": "job.pptx.checks",
  "slides render + review": "job.pptx.checks",
  "slides edit fix round 1": "job.pptx.checks",
};
/** The one call label passed as an expression: the job's format's (lib/file-jobs.ts JOB_CALLS), else "job". */
const KNOWN_CALL_LABEL_EXPRESSIONS = ['JOB_CALLS[job.format] ?? "job"'];

/** A job record's label named by the shared constant (JOB_RECORD_LABELS.start), read as the literal it stands for. */
function sharedLabelOf(expr: string): Lit | null {
  if (expr.trim() === "FILING_PARTS_LABEL") return { text: FILING_PARTS_LABEL, dynamic: false };
  const m = /^JOB_RECORD_LABELS\.(\w+)$/.exec(expr.trim());
  const text = m ? (JOB_RECORD_LABELS as Record<string, string>)[m[1]!] : undefined;
  return text ? { text, dynamic: false } : null;
}

describe("records outside the turn (offers, jobs, job events, filings, post-turn requests)", () => {
  it("finds every tap and maps each literal to a registered node, listing no label the source no longer writes", () => {
    const written = new Set<string>();
    for (const file of SCOPED_FILES) {
      const raw = (read(file).match(new RegExp(`${SCOPED_TAP}\\(`, "g")) ?? []).length;
      const calls = callsOf(withoutComments(read(file)), SCOPED_TAP);
      expect(calls.length, `${file}: a tap the extractor cannot read`).toBe(raw);
      for (const args of calls) {
        const kind = literalOf(args[0] ?? "");
        const label = literalOf(args[1] ?? "") ?? sharedLabelOf(args[1] ?? "");
        expect(
          !!kind && !!label && !label.dynamic,
          `${file}: a tap passes a variable: ${args.join(", ")}`
        ).toBe(true);
        const key = `${kind!.text}|${label!.text}`;
        const want = SCOPED_TAPS[key];
        expect(want, `${file} writes ${key} and SCOPED_TAPS does not list it`).toBeDefined();
        expect(TRACE_STEP_KINDS as readonly string[], key).toContain(kind!.text);
        const id = nodeOf({ kind: kind!.text as TraceStepKind, label: label!.text });
        expect(registered(id), `${key} → ${id}`).toBe(true);
        expect(id, key).toBe(want);
        written.add(key);
      }
    }
    for (const key of Object.keys(SCOPED_TAPS))
      expect(written.has(key), `SCOPED_TAPS lists ${key}, which no tap writes`).toBe(true);
  });

  it("maps every model call label a record outside the turn writes", () => {
    const skipDir = new Set(["__tests__", "node_modules", "test-utils"]);
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) return skipDir.has(e.name) ? [] : walk(p);
        return /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [p] : [];
      });
    const labels: string[] = [];
    const expressions: string[] = [];
    for (const f of walk(SRC)) {
      if (f.endsWith(path.join("moe-next", "call-capture.ts"))) continue;
      const raw = fs.readFileSync(f, "utf8");
      if (!/\b(?:recordCalls|callLabel)\(/.test(raw)) continue;
      const code = withoutComments(raw);
      const found = [
        ...callsOf(code, String.raw`\brecordCalls`).map((a) => a[1] ?? ""),
        ...callsOf(code, String.raw`\bcallLabel`).map((a) => a[0] ?? ""),
      ];
      for (const expr of found) {
        const lit = literalOf(expr);
        if (lit) labels.push(lit.text);
        else expressions.push(norm(expr));
      }
    }
    expect(expressions, "a call label passed as an expression").toEqual(
      KNOWN_CALL_LABEL_EXPRESSIONS
    );
    const jobCalls = /const JOB_CALLS[^=]*=\s*\{([^}]*)\}/.exec(
      withoutComments(read("lib/file-jobs.ts"))
    )?.[1];
    const formatLabels = [...(jobCalls ?? "").matchAll(/:\s*"([^"]+)"/g)].map((m) => m[1]!);
    expect(formatLabels.sort()).toEqual(["docx", "maker", "slides"]);
    const all = new Set([...labels, ...formatLabels, "job"]);
    for (const label of all) {
      expect(CALL_LABELS[label], `a call label "${label}" is not in CALL_LABELS`).toBeDefined();
      if (label.endsWith(" ")) continue;
      const id = nodeOf({ kind: "model", label });
      expect(registered(id), `model/${label} → ${id}`).toBe(true);
      expect(id, label).toBe(CALL_LABELS[label]);
    }
    for (const label of Object.keys(CALL_LABELS))
      expect(all.has(label), `CALL_LABELS lists "${label}", which no call writes`).toBe(true);
    for (const [label, node] of Object.entries(CALL_LABEL_SAMPLES))
      expect(nodeOf({ kind: "model", label }), label).toBe(node);
    // Every step the slide maker's tally names (its `slides <step>` call label) maps to a slide node; a template
    // step ("fix round ${n}") is read up to its `${`.
    const steps = callsOf(withoutComments(read("slide-maker/make.ts")), String.raw`\btally\.start`)
      .map((a) => literalOf(a[0] ?? ""))
      .map((l) => (l ? `slides ${l.dynamic ? `${l.text}1` : l.text}` : null));
    expect(steps.length).toBeGreaterThan(5);
    expect(steps.includes(null), "a tally step the test cannot read").toBe(false);
    for (const label of steps as string[])
      expect(["job.pptx", "job.pptx.checks"], label).toContain(nodeOf({ kind: "model", label }));
  });

  it("maps trace.ts's own rows for them: the header (by its record's node), a written call, one row per tool call", () => {
    expect(norm(TRACE_CODE)).toContain('rec.done("note", TRACE_RECORD_HEADER_LABEL, {');
    expect(norm(TRACE_CODE)).toContain('rec.done("note", `tool ${name}`, {');
    expect(norm(TRACE_CODE)).toContain('rec.done("model", label, {');
    expect(nodeOf({ kind: "note", label: TRACE_RECORD_HEADER_LABEL })).toBeNull();
    for (const [scope, node] of Object.entries(RECORD_SCOPE_NODE)) {
      if (node === null) continue;
      expect(isMoeNodeId(node), scope).toBe(true);
      expect(nodeOf({ kind: "note", label: TRACE_RECORD_HEADER_LABEL }, { recordNode: node })).toBe(
        node
      );
      expect(nodeOf({ kind: "done", label: "Done" }, { recordNode: node })).toBe(node);
    }
    for (const [tool, node] of Object.entries(FAILED_NODES))
      expect(nodeOf({ kind: "note", label: `tool ${tool}` }), tool).toBe(node);
  });
});

/* ── 6. The registry and the taps agree ─────────────────────────────────────────────────────────────────────────── */

describe("the registry's records flags match what the taps reach", () => {
  it("marks a node records:true exactly when a tap writes a row that maps to it", () => {
    // Every table above is asserted equal to what nodeOf returns, so their nodes are the nodes the taps reach.
    const reached = new Set<string>([
      ...Object.values(ORCHESTRATOR_TAPS).map((t) => t.node),
      ...Object.values(MODEL_LABELS),
      ...Object.values(SPEND_NODES),
      ...Object.values(ACTIVITY_LINES).map((l) => l.node),
      ...Object.values(FAILED_NODES),
      "turn.research", // "A step failed" and the attached-file line
      "turn.done", // the record's own rows
      "turn.budget", // the two budget notes
      "tool.put_in_report", // the filing step lines
      "tool.edit_file", // its `tool edit_file` row (tools.ts runTool → recordToolCall)
      "tool.search", // search, read and calc rows map by kind
      "tool.read",
      "tool.calculate",
      // Records outside the turn (section 5).
      ...Object.values(SCOPED_TAPS),
      ...Object.values(CALL_LABELS),
      ...Object.values(CALL_LABEL_SAMPLES),
      ...(Object.values(RECORD_SCOPE_NODE).filter(Boolean) as string[]),
    ]);
    const marked = new Set(MOE_NODES.filter((n) => n.records).map((n) => n.id));
    for (const id of reached)
      expect(marked.has(id), `${id} is written by a tap but the registry says records:false`).toBe(
        true
      );
    for (const id of marked)
      expect(reached.has(id), `${id} says records:true but no tap reaches it`).toBe(true);
  });
});
