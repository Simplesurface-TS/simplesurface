/**
 * The bench's scaffolding gate: every model call site and every tool the model is offered has a node on the Moe
 * registry (packages/shared/src/moe/nodes.ts), so a new caller or a new tool fails the build instead of running
 * off the map. Same style as node-coverage.test.ts: the sites are read out of the source and matched against an
 * explicit table, and three things fail loudly:
 *   - a file that calls a model (or hands one on) that the table does not list;
 *   - a table entry no source file uses any more (a stale entry), or a node id the registry does not have;
 *   - a tool spec (`function: { name: "…" }`) in the tool files whose name the table does not map to a node.
 *
 * A model call site is a use of `chat`, `chatJSON`, `filesChat`, `filesChatJSON` or the voice's `fastCall`, in a file
 * that imports it from llm.ts or voice.ts (llm.ts itself, where they are defined, is left out): a call, or the function
 * handed on as a value (the file makers, the deck checks and the update engine take it injected). Comments and string
 * literals are taken out first, so a tool description that says "chat (…" is not a call. `probe0/` is the research
 * harness, not the product, and is not read.
 *
 * Callers outside the Moe registry today are listed in NOT_ON_THE_MAP with why; that list is exact too, so a caller
 * that gains a node, or goes, has to leave it.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isMoeNodeId } from "@simplesurface/shared";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "__tests__" || e.name === "node_modules" || e.name === "probe0") continue;
      walk(p, out);
    } else if (p.endsWith(".ts") && !p.endsWith(".test.ts") && !p.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

const MODEL_FNS = ["chat", "chatJSON", "filesChat", "filesChatJSON", "fastCall"];

/** The model functions a file imports as values (not `import type`) from llm.ts or voice.ts. */
function importedModelFns(src: string): string[] {
  const names: string[] = [];
  for (const m of src.matchAll(
    /import\s+(?!type\s)\{([^}]*)\}\s+from\s+"[./]*(?:moe-next\/)?(?:llm|voice)\.js"/g
  )) {
    for (const part of m[1]!.split(",")) {
      const name = part.trim();
      if (!name.startsWith("type ") && MODEL_FNS.includes(name)) names.push(name);
    }
  }
  return names;
}

/** A line with its comment and the insides of its string literals taken out. */
function code(line: string): string {
  if (/^\s*(\/\/|\*|\/\*)/.test(line)) return "";
  return line
    .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""')
    .replace(/\/\/.*$/, "");
}

/**
 * The files that call a model or hand a model call on, by path under apps/api/src, with how many uses: a call
 * (`chat(…`, `chatJSON<…>(…`) or the function passed as a value (`?? chat`, `: filesChat`) of a name the file imports.
 */
function modelCallFiles(): Map<string, number> {
  const found = new Map<string, number>();
  for (const file of walk(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join("/");
    if (rel === "moe-next/llm.ts") continue;
    const text = fs.readFileSync(file, "utf8");
    const names = importedModelFns(text);
    if (names.length === 0) continue;
    const use = new RegExp(
      `(?<![\\w.$])(${names.join("|")})\\s*(<|\\()|(\\?\\?|:|=)\\s*(${names.join("|")})\\b(?!\\s*[.(<:])`,
      "g"
    );
    let n = 0;
    for (const line of text.split("\n")) {
      if (/^\s*import\s/.test(line)) continue;
      n += [...code(line).matchAll(use)].length;
    }
    if (n > 0) found.set(rel, n);
  }
  return found;
}

/** Each model caller → the registry nodes its calls are drawn as. */
const CALL_SITE_NODES: Record<string, readonly string[]> = {
  "moe-next/run.ts": ["turn.research", "turn.answer"],
  "moe-next/plan.ts": ["turn.plan"],
  "moe-next/check.ts": ["turn.check.claims"],
  "moe-next/vision.ts": ["turn.images"],
  // The picture check before a picture is drawn.
  "moe-next/image.ts": ["tool.image"],
  "moe-next/voice.ts": [
    "turn.ack",
    "turn.voice.round",
    "turn.voice.sofar",
    "turn.voice.answer",
    "chat.next_questions",
    "chat.replies",
  ],
  "moe-next/update/engine.ts": ["filing.planner", "filing.writer"],
  // The visual review of rendered slides (the slide maker's fix rounds).
  "slide-maker/visual-review.ts": ["job.pptx.checks"],
  "routes/moe/files.ts": ["job.runner", "job.pptx", "job.pptx.checks", "job.xlsx", "job.docx"],
  // deep-research (L3): gather's search writer.
  "deep-research/queries.ts": ["tool.gather"],
  // feat/workflows: a helper's shape re-ask, and the library's skill picker.
  "workflows/helper.ts": ["wf.helper"],
  "workflows/library.ts": ["wf.library"],
};

/** Model callers with no node yet, and why (each one is a gap the map does not show). */
const NOT_ON_THE_MAP: Record<string, string> = {
  "lib/report-review.ts":
    "the document review route (routes/documents/review.ts): not a Moe chat path",
  "moe-next/review.ts": "the reviewer model behind lib/report-review.ts: not a Moe chat path",
  "evals/bench/judge.ts":
    "the bench's eval grader (golden conversations' judge rows): grades Moe, is not part of Moe",
  "evals/bench/look-judge.ts":
    "the bench's deck look judge (rubric rows 4 to 7): grades a deck, is not part of Moe",
};

/** The files whose tool specs the model is offered in a chat turn. */
const TOOL_FILES = [
  "moe-next/tools.ts",
  "moe-next/canvas.ts",
  "moe-next/put-in-report.ts",
  "moe-next/edit-simpledoc.ts",
  "document-agents/make-file.ts",
  "moe-next/image.ts",
  "moe-next/edit-file.ts",
];

const TOOL_NODES: Record<string, string> = {
  search: "tool.search",
  read: "tool.read",
  calculate: "tool.calculate",
  read_help: "tool.read_help",
  place_on_canvas: "tool.canvas",
  change_on_canvas: "tool.canvas",
  put_in_report: "tool.put_in_report",
  edit_simpledoc: "tool.edit_simpledoc",
  make_file: "tool.make_file",
  generate_image: "tool.image",
  edit_file: "tool.edit_file",
};

function toolNames(): string[] {
  const names: string[] = [];
  for (const rel of TOOL_FILES) {
    const src = fs.readFileSync(path.join(SRC, rel), "utf8");
    for (const m of src.matchAll(/function:\s*\{\s*name:\s*"([^"]+)"/g)) names.push(m[1]!);
  }
  return names;
}

describe("every model call site has a node on the map", () => {
  const found = modelCallFiles();

  it("finds the model callers it knows (the reader still reads the source)", () => {
    expect(found.has("moe-next/run.ts")).toBe(true);
    expect(found.has("moe-next/voice.ts")).toBe(true);
    expect(found.has("routes/moe/files.ts")).toBe(true);
  });

  it("lists every file that calls a model, and no file that does not", () => {
    const listed = new Set([...Object.keys(CALL_SITE_NODES), ...Object.keys(NOT_ON_THE_MAP)]);
    const unlisted = [...found.keys()].filter((f) => !listed.has(f)).sort();
    const stale = [...listed].filter((f) => !found.has(f)).sort();
    expect({ unlisted, stale }).toEqual({ unlisted: [], stale: [] });
  });

  it("maps each caller only to nodes the registry has", () => {
    const unknown = Object.entries(CALL_SITE_NODES).flatMap(([f, ids]) =>
      ids.filter((id) => !isMoeNodeId(id)).map((id) => `${f} → ${id}`)
    );
    expect(unknown).toEqual([]);
    for (const ids of Object.values(CALL_SITE_NODES)) expect(ids.length).toBeGreaterThan(0);
  });
});

describe("every tool the model is offered has a node on the map", () => {
  it("reads a tool spec out of each tool file", () => {
    const names = toolNames();
    expect(names.length).toBeGreaterThanOrEqual(TOOL_FILES.length);
  });

  it("maps every tool name to a registry node, and keeps no stale name", () => {
    const names = toolNames();
    const unmapped = names.filter((n) => !TOOL_NODES[n]);
    const stale = Object.keys(TOOL_NODES).filter((n) => !names.includes(n));
    const unknown = Object.values(TOOL_NODES).filter((id) => !isMoeNodeId(id));
    expect({ unmapped, stale, unknown }).toEqual({ unmapped: [], stale: [], unknown: [] });
  });
});
