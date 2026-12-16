import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  MOE_EDGES,
  MOE_LANES,
  MOE_NODE_TYPES,
  MOE_NODES,
  MOE_SLOT_FENCES,
  MOE_SLOT_KINDS,
  MOE_STAGES,
  DEFERRED_SLOTS,
  SCAFFOLD_SLOTS,
  isMoeNodeId,
  nodeOf,
  nodeOfFrame,
} from "./nodes.js";
import { MOE_CONTENT_KEYS } from "./content.js";

describe("the node registry", () => {
  it("has unique ids, each in a known stage and lane", () => {
    const ids = MOE_NODES.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    const stages = new Set<number>(MOE_STAGES.map((s) => s.id));
    const lanes = new Set<string>(MOE_LANES.map((l) => l.id));
    for (const n of MOE_NODES) {
      expect(stages.has(n.stage), n.id).toBe(true);
      expect(lanes.has(n.lane), n.id).toBe(true);
      expect(n.label.length, n.id).toBeGreaterThan(0);
      expect(n.path.length, n.id).toBeGreaterThan(0);
    }
  });

  it("names ids by what they are: turn, tool, skill, filing, job, screen, render, chat or wf (workflows)", () => {
    for (const n of MOE_NODES)
      expect(n.id, n.id).toMatch(/^(turn|tool|skill|filing|job|screen|render|chat|wf)\.[a-z_.]+$/);
    for (const n of MOE_NODES.filter((n) => n.lane === "tool"))
      expect(n.id, n.id).toMatch(/^tool\./);
    for (const n of MOE_NODES.filter((n) => n.lane === "skill"))
      expect(n.id, n.id).toMatch(/^skill\./);
    for (const n of MOE_NODES.filter((n) => n.lane === "render"))
      expect(n.id, n.id).toMatch(/^(render|chat|screen)\./);
    for (const n of MOE_NODES.filter((n) => /^(render|chat|screen)\./.test(n.id)))
      expect(n.lane, n.id).toBe("render");
  });

  it("gives every node a known type, and every node with a model role the model type", () => {
    const types = new Set<string>(MOE_NODE_TYPES.map((t) => t.id));
    for (const n of MOE_NODES) {
      expect(types.has(n.type), `${n.id}: ${n.type}`).toBe(true);
      if (n.role) expect(n.type, `${n.id} has role ${n.role}`).toBe("model");
    }
    for (const n of MOE_NODES.filter((n) => n.lane === "tool")) expect(n.type, n.id).toBe("tool");
    for (const n of MOE_NODES.filter((n) => n.lane === "skill")) expect(n.type, n.id).toBe("skill");
  });

  it("puts the chat's screen parts in the render lane; none writes rows of its own", () => {
    for (const id of [
      "render.working",
      "render.offer",
      "render.notice",
      "render.filing",
      "render.citations",
      "chat.next_questions",
      "chat.replies",
      "screen.chat",
      "screen.cards",
    ]) {
      const n = MOE_NODES.find((m) => m.id === id);
      expect(n?.lane, id).toBe("render");
      // The chips are written by Moe with its answer (22 Oct): they ride on the turn's answer row, no request of their own.
      expect(n?.records, id).toBe(false);
    }
  });

  it("draws edges only between registered nodes, and every tool a node offers is a tool node", () => {
    for (const e of MOE_EDGES) {
      expect(isMoeNodeId(e.from), e.from).toBe(true);
      expect(isMoeNodeId(e.to), e.to).toBe(true);
    }
    for (const n of MOE_NODES)
      for (const t of n.tools ?? []) expect(t, `${n.id} offers ${t}`).toMatch(/^tool\./);
  });

  it("survives JSON whole, as the registry route serves it", () => {
    expect(JSON.parse(JSON.stringify(MOE_NODES))).toEqual(MOE_NODES);
  });

  it("marks the filing engine, the file jobs and the post-turn requests as recorded (Move 2a), the box as not", () => {
    for (const id of [
      "filing.planner",
      "filing.writer",
      "job.offer",
      "job.runner",
      "job.xlsx",
      "job.pptx",
      "job.pptx.checks",
      "job.docx",
    ])
      expect(MOE_NODES.find((n) => n.id === id)?.records, id).toBe(true);
    expect(MOE_NODES.find((n) => n.id === "job.xlsx.box")?.records).toBe(false);
  });
});

describe("the slot table", () => {
  const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
  const files = new Map<string, string[] | null>();
  const linesOf = (rel: string): string[] | null => {
    if (!files.has(rel)) {
      const abs = path.join(ROOT, rel);
      files.set(rel, fs.existsSync(abs) ? fs.readFileSync(abs, "utf8").split(/\r?\n/) : null);
    }
    return files.get(rel)!;
  };

  it("gives every node at least one slot, with ids unique in the node and named by their kind", () => {
    const kinds = new Set<string>(MOE_SLOT_KINDS);
    for (const n of MOE_NODES) {
      expect(n.slots.length, n.id).toBeGreaterThan(0);
      const ids = n.slots.map((s) => s.id);
      expect(new Set(ids).size, n.id).toBe(ids.length);
      for (const s of n.slots) {
        expect(kinds.has(s.kind), `${n.id} ${s.id}`).toBe(true);
        expect(s.id.startsWith(`${s.kind}:`), `${n.id} ${s.id}`).toBe(true);
        expect(s.label.length, `${n.id} ${s.id}`).toBeGreaterThan(0);
      }
    }
  });

  it("fences every code slot and the listed scaffold slots as scaffolding, the rest as live content; none sandboxed", () => {
    const fences = new Set<string>(MOE_SLOT_FENCES);
    for (const n of MOE_NODES)
      for (const s of n.slots) {
        expect(fences.has(s.fence), `${n.id} ${s.id}`).toBe(true);
        const scaffold = s.kind === "code" || s.id in SCAFFOLD_SLOTS;
        expect(s.fence, `${n.id} ${s.id}`).toBe(scaffold ? "scaffold" : "content");
      }
  });

  it("gives every content slot a store key, or lists it as deferred", () => {
    const known = new Set(MOE_CONTENT_KEYS.map((m) => m.key));
    for (const n of MOE_NODES)
      for (const s of n.slots.filter((x) => x.fence === "content")) {
        const where = `${n.id} ${s.id}`;
        if (s.id in DEFERRED_SLOTS) {
          expect(s.content, where).toBeUndefined();
          continue;
        }
        expect(s.content, where).toBeDefined();
        for (const k of [s.content!.key, ...(s.content!.keys ?? [])])
          expect(known.has(k), `${where} ${k}`).toBe(true);
        if (s.content!.keys) expect(s.content!.keys, where).toContain(s.content!.key);
      }
  });

  it("puts every store key in a slot, or marks it unslotted", () => {
    const used = new Set<string>();
    for (const n of MOE_NODES)
      for (const s of n.slots)
        if (s.content) for (const k of [s.content.key, ...(s.content.keys ?? [])]) used.add(k);
    for (const m of MOE_CONTENT_KEYS)
      expect(used.has(m.key) || m.unslotted === true, m.key).toBe(true);
  });

  it("a skill slot's section is a heading or moment its file still holds", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../skills");
    for (const n of MOE_NODES)
      for (const s of n.slots)
        if (s.content?.section && s.content.key.startsWith("skill:"))
          expect(
            fs
              .readFileSync(path.join(root, s.content.key.slice(6)), "utf8")
              .includes(s.content.section),
            `${n.id} ${s.id}`
          ).toBe(true);
  });

  it("gives every model node its model pick as a config slot", () => {
    for (const n of MOE_NODES.filter((n) => n.type === "model"))
      expect(
        n.slots.some((s) => s.kind === "config" && s.id.startsWith("config:model.")),
        n.id
      ).toBe(true);
  });

  // A file that is gone, or an anchor no longer in its file, fails. A line range that drifted (someone added lines
  // above it) only warns, with where the anchor sits now: other builders edit these components, and a shift of a few
  // lines must not fail this package's tests.
  it("resolves every slot: the file exists and its anchor is still in it (a drifted line range only warns)", () => {
    const problems: string[] = [];
    const drift: string[] = [];
    for (const n of MOE_NODES)
      for (const s of n.slots) {
        const where = `${n.id} ${s.id} → ${s.path}`;
        const lines = linesOf(s.path);
        if (!lines) {
          problems.push(`${where}: no such file`);
          continue;
        }
        const whole = lines.join("\n");
        if (s.anchor && !whole.includes(s.anchor)) {
          problems.push(`${where}: "${s.anchor}" not found`);
          continue;
        }
        if (s.lines) {
          const [from, to] = s.lines;
          if (!(from >= 1 && from <= to && to <= lines.length)) {
            drift.push(`${where}: lines ${from}-${to} outside 1-${lines.length}`);
          } else if (
            s.anchor &&
            !lines
              .slice(from - 1, to)
              .join("\n")
              .includes(s.anchor)
          ) {
            const now = lines.findIndex((l) => l.includes(s.anchor!)) + 1;
            drift.push(
              `${where}: "${s.anchor}" is no longer in lines ${from}-${to}${now > 0 ? ` (now at line ${now})` : ""}`
            );
          }
        }
      }
    if (drift.length > 0)
      console.warn(`Slot line ranges to update in nodes.ts:\n  ${drift.join("\n  ")}`);
    expect(problems).toEqual([]);
  });
});

describe("nodeOf: a recorded step to its node", () => {
  it("maps the taps' literals", () => {
    expect(nodeOf({ kind: "gate", label: "gate" })).toBe("turn.gate");
    expect(nodeOf({ kind: "brief", label: "briefing" })).toBe("turn.brief");
    expect(nodeOf({ kind: "model", label: "voice.start" })).toBe("turn.ack");
    expect(nodeOf({ kind: "plan", label: "plan" })).toBe("turn.plan");
    expect(nodeOf({ kind: "note", label: "round 2" })).toBe("turn.research");
    expect(nodeOf({ kind: "spend", label: "search cost" })).toBe("tool.search");
    expect(nodeOf({ kind: "model", label: "write" })).toBe("turn.answer");
    expect(nodeOf({ kind: "write", label: "answer" })).toBe("turn.answer");
    expect(nodeOf({ kind: "check", label: "Checked 3 claims against their sources" })).toBe(
      "turn.check.claims"
    );
    // 12 Nov: the answer check and its correction round went; their rows on old records are unmapped.
    expect(nodeOf({ kind: "check", label: "answer check" })).toBeNull();
    expect(nodeOf({ kind: "correction", label: "correction round" })).toBeNull();
    expect(nodeOf({ kind: "report", label: "filed this answer" })).toBe("filing.apply");
    expect(nodeOf({ kind: "done", label: "Done" })).toBe("turn.done");
  });

  it("tells the filing's doubts from the turn's by the parent row", () => {
    expect(nodeOf({ kind: "check", label: "doubt" })).toBe("turn.check.doubts");
    expect(
      nodeOf(
        { kind: "check", label: "doubt" },
        { parent: { kind: "report", label: "put_in_report" } }
      )
    ).toBe("filing.figure_check");
  });

  it("returns null for a label no node claims", () => {
    expect(nodeOf({ kind: "note", label: "something new" })).toBeNull();
    expect(nodeOf({ kind: "model", label: "voice.unknown" })).toBeNull();
    expect(nodeOf({ kind: "note", label: "tool nonsense" })).toBeNull();
    expect(nodeOf({ kind: "note", label: "record" })).toBeNull();
  });

  it("maps the rows of records outside the turn (Move 2a)", () => {
    expect(nodeOf({ kind: "model", label: "voice.suggest" })).toBe("chat.next_questions");
    expect(nodeOf({ kind: "model", label: "voice.replies" })).toBe("chat.replies");
    expect(nodeOf({ kind: "model", label: "voice.outcome" })).toBe("job.runner");
    expect(nodeOf({ kind: "model", label: "filing.plan" })).toBe("filing.planner");
    expect(nodeOf({ kind: "model", label: "filing.write" })).toBe("filing.writer");
    expect(nodeOf({ kind: "model", label: "slides plan" })).toBe("job.pptx");
    expect(nodeOf({ kind: "model", label: "slides fix round 2" })).toBe("job.pptx.checks");
    expect(nodeOf({ kind: "model", label: "slides review" })).toBe("job.pptx.checks");
    expect(nodeOf({ kind: "model", label: "maker" })).toBe("job.xlsx");
    expect(nodeOf({ kind: "model", label: "docx" })).toBe("job.docx");
    expect(nodeOf({ kind: "file", label: "offer.declined" })).toBe("job.offer");
    expect(nodeOf({ kind: "file", label: "job.stale" })).toBe("job.runner");
    expect(nodeOf({ kind: "report", label: "filing.start" })).toBe("filing.planner");
    expect(nodeOf({ kind: "report", label: "filing.result" })).toBe("filing.apply");
    expect(nodeOf({ kind: "report", label: "filing.parts" })).toBe("filing.apply");
    expect(nodeOf({ kind: "note", label: "tool search" })).toBe("tool.search");
    expect(nodeOf({ kind: "note", label: "tool place_on_canvas" })).toBe("tool.canvas");
    expect(nodeOf({ kind: "note", label: "next questions" })).toBe("chat.next_questions");
    expect(nodeOf({ kind: "note", label: "record" }, { recordNode: "job.runner" })).toBe(
      "job.runner"
    );
    expect(nodeOf({ kind: "done", label: "Done" }, { recordNode: "filing.apply" })).toBe(
      "filing.apply"
    );
    expect(nodeOf({ kind: "done", label: "Done" })).toBe("turn.done");
  });

  it("only ever returns registered ids", () => {
    const kinds = [
      "gate",
      "brief",
      "ack",
      "plan",
      "model",
      "search",
      "read",
      "calc",
      "write",
      "report",
      "file",
      "check",
      "spend",
      "correction",
      "source",
      "note",
      "error",
      "done",
    ] as const;
    const labels = [
      "gate",
      "briefing",
      "ack",
      "plan",
      "research",
      "write",
      "image",
      "check",
      "fix",
      "voice.start",
      "voice.round",
      "voice.sofar",
      "voice.answer",
      "voice.check",
      "search cost",
      "read cost",
      "answer",
      "put_in_report",
      "filed this answer",
      "make_file",
      "sources",
      "correction round",
      "error",
      "Done",
      "Stopped",
      "round 1",
      "so far",
      "Working on it",
      "persisted",
      "trace truncated",
      "Placed a table on the canvas",
      "Offered a file",
      "doubt",
      "figure check",
      "answer check",
      "Checking 4 claims against their sources",
      "x",
    ];
    for (const kind of kinds)
      for (const label of labels) {
        const id = nodeOf({ kind, label });
        if (id !== null) expect(isMoeNodeId(id), `${kind}/${label} → ${id}`).toBe(true);
      }
  });
});

describe("nodeOfFrame: a live frame to the node it lights", () => {
  it("lights the running node from the strip's frames", () => {
    expect(nodeOfFrame({ event: "run:started" })).toEqual({ node: "turn.gate", state: "active" });
    expect(nodeOfFrame({ event: "activity", kind: "round", stepId: "r2" })).toEqual({
      node: "turn.research",
      state: "active",
    });
    expect(nodeOfFrame({ event: "activity", kind: "read", stepId: "a4" })).toEqual({
      node: "tool.read",
      state: "done",
    });
    expect(
      nodeOfFrame({
        event: "activity",
        kind: "check",
        label: "Checking 5 claims against their sources",
      })
    ).toEqual({ node: "turn.check.claims", state: "active" });
    expect(
      nodeOfFrame({ event: "activity", kind: "note", stepId: "so1", label: "So far…" })
    ).toEqual({ node: "turn.voice.sofar", state: "done" });
    expect(nodeOfFrame({ event: "tool_call:completed", name: "make_file" })).toEqual({
      node: "tool.make_file",
      state: "done",
    });
    expect(nodeOfFrame({ event: "run:completed" })).toEqual({ node: "turn.done", state: "done" });
  });

  it("lights nothing for a frame it does not know", () => {
    expect(nodeOfFrame({ event: "credit:warning" })).toBeNull();
    expect(nodeOfFrame({ event: "activity", kind: "note", label: "Done" })).toBeNull();
  });

  it("only ever returns registered ids", () => {
    const events = [
      "run:started",
      "run:ack",
      "activity",
      "activity:phrased",
      "tool_call:completed",
      "text",
      "citations:labeled",
      "run:summary",
      "run:completed",
      "run:errored",
    ];
    const kinds = ["round", "search", "read", "calc", "check", "image", "file", "canvas", "note"];
    const names = ["put_in_report", "make_file", "web_search", "cite", "other"];
    for (const event of events)
      for (const kind of kinds)
        for (const name of names) {
          const mark = nodeOfFrame({ event, kind, name, label: "Offered a file" });
          if (mark) expect(isMoeNodeId(mark.node), `${event}/${kind}/${name}`).toBe(true);
        }
  });
});

describe("nodeOf: the activity lines stored as notes", () => {
  const note = (label: string, ctx = {}) => nodeOf({ kind: "note", label }, ctx);

  it("maps the attached-file and attached-image lines, and the files that could not be read", () => {
    expect(note("Reading the attached file")).toBe("turn.research");
    expect(note("Reading 3 attached files")).toBe("turn.research");
    expect(note("Reading the attached image")).toBe("turn.images");
    expect(note("Reading 2 attached images")).toBe("turn.images");
    expect(note("Couldn't read image 2")).toBe("turn.images");
    expect(note("Couldn't read Q3 report.pdf")).toBe("tool.read");
    expect(note("Read Q3 report.pdf")).toBe("tool.read");
  });

  it("maps the filing step lines put_in_report returns", () => {
    for (const line of [
      "This answer goes into the report when it is done",
      "Charted a table in the report",
      "Put it into the report",
      "Put an answer into the report",
    ])
      expect(note(line), line).toBe("tool.put_in_report");
    // "Putting this answer into the simpledoc" goes to the strip only, never to the record.
    expect(note("Putting this answer into the simpledoc")).toBeNull();
  });

  it("maps the loop's budget and draft notes", () => {
    expect(note("Stopping here: this answer reached its spend limit")).toBe("turn.budget");
    // Saved notes from before the wording change still map.
    expect(note("Stopping here: this turn reached its spend boundary")).toBe("turn.budget");
    expect(note("This chat is at its budget, so I'm answering from what I have")).toBe(
      "turn.budget"
    );
    expect(note("Research budget reached — writing the answer")).toBe("turn.budget");
    expect(note("Kept the full answer written with the last step")).toBe("turn.answer");
  });

  it("maps a tool that threw to the tool's node, and an unknown tool to the research loop", () => {
    expect(note("A search failed")).toBe("tool.search");
    expect(note("A page read failed")).toBe("tool.read");
    expect(note("A calculation failed")).toBe("tool.calculate");
    expect(note("Placing on the canvas failed")).toBe("tool.canvas");
    expect(note("The file offer failed")).toBe("tool.make_file");
    expect(note("Putting it into the report failed")).toBe("tool.put_in_report");
    expect(note("A step failed")).toBe("turn.research");
    expect(note("Something else failed")).toBeNull();
  });

  it("marks the nodes these lines reach as ones that write rows", () => {
    for (const id of ["turn.budget", "turn.images", "tool.read", "tool.put_in_report"])
      expect(MOE_NODES.find((n) => n.id === id)?.records, id).toBe(true);
  });
});
