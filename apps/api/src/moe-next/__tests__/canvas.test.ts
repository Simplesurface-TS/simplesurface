import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult, ReplyMsg as Msg } from "../llm.js";
import { newEvidence, webSource, imageSource, addPassage, calcSource } from "../evidence.js";
import {
  boardText,
  buildPlacement,
  changeOnCanvas,
  mayChange,
  placeOnCanvas,
  PLACE_ON_CANVAS_SPEC,
  type CanvasBoard,
  type CanvasChange,
  type CanvasPlacement,
  type ChangeTurn,
} from "../canvas.js";

// The model is scripted: no paid calls. Each `chat` call takes the next scripted message.
const calls: CallOpts[] = [];
let script: Msg[] = [];
const result = (message: Msg, model: CallOpts["model"]): CallResult => ({
  message,
  finish: "stop",
  host: "fireworks",
  model,
  ms: 1,
  inTok: 10,
  cachedTok: 0,
  outTok: 5,
  thinkTok: 0,
  usd: 0.0001,
});
vi.mock("../llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) => {
    calls.push({ ...o, messages: [...o.messages] });
    return result(script.shift() ?? { role: "assistant", content: "Done." }, o.model);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [], replacements: [] },
    calls: [result({ role: "assistant", content: "{}" }, o.model)],
  })),
}));

import { runAgentTurn } from "../run.js";
import { MOE, systemPrompt } from "../agent.js";

function evidence() {
  const ev = newEvidence();
  const zepto = webSource(ev, {
    url: "https://www.zepto.com/annual-report",
    title: "Zepto annual report",
  });
  addPassage(ev, zepto, "Zepto GOV reached $3.5 billion in FY25.");
  addPassage(ev, zepto, "Zepto operates 900 dark stores.");
  const blinkit = webSource(ev, { url: "https://eternal.com/q4", title: "Eternal Q4 letter" });
  addPassage(ev, blinkit, "Blinkit GOV was $4.1 billion in FY25.");
  calcSource(ev, { expression: "4.1 + 3.5", result: "7.6", label: "Combined GOV" });
  return ev;
}

const table = (rows: Record<string, string>[]) => ({
  kind: "table",
  title: "Quick commerce GOV",
  columns: [
    { id: "co", name: "Company" },
    { id: "gov", name: "GOV FY25", type: "currency" },
    { id: "src", name: "Source", type: "source" },
  ],
  rows: rows.map((cells) => ({ cells })),
});

describe("place_on_canvas — checking the request against the evidence", () => {
  it("maps each source cell to the page behind the passage id", () => {
    const res = buildPlacement(
      table([
        { co: "Zepto", gov: "3.5", src: "S1.1" },
        { co: "Blinkit", gov: "4.1", src: "[S2.1]" },
        { co: "Zepto stores", gov: "900", src: "S1" },
      ]),
      evidence()
    );
    expect(res.ok).toBe(true);
    const p = (res as { placement: CanvasPlacement }).placement;
    const content = p.content as {
      columns: { type?: string; aiLocked?: boolean }[];
      rows: { cells: Record<string, string> }[];
    };
    expect(content.columns[2]).toMatchObject({ type: "citation", aiLocked: true });
    // The cell holds the id Moe cited, so two passages of one page stay two quotes.
    expect(content.rows.map((r) => r.cells.src)).toEqual(["S1.1", "S2.1", "S1"]);
    expect(p.sources).toEqual({
      "S1.1": {
        url: "https://www.zepto.com/annual-report",
        title: "Zepto annual report",
        site: "zepto.com",
        excerpt: "Zepto GOV reached $3.5 billion in FY25.",
      },
      "S2.1": {
        url: "https://eternal.com/q4",
        title: "Eternal Q4 letter",
        site: "eternal.com",
        excerpt: "Blinkit GOV was $4.1 billion in FY25.",
      },
      // A whole page cited: its first passage is the quote.
      S1: {
        url: "https://www.zepto.com/annual-report",
        title: "Zepto annual report",
        site: "zepto.com",
        excerpt: "Zepto GOV reached $3.5 billion in FY25.",
      },
    });
  });

  it("lets a row source a figure: the id its value stands on, with the quote", () => {
    const res = buildPlacement(
      {
        ...table([]),
        rows: [
          { cells: { co: "Zepto", gov: "3.5" }, sources: { gov: "S1.1" } },
          { cells: { co: "Zepto stores", gov: "900" }, sources: { gov: "S1.2" } },
        ],
      },
      evidence()
    );
    expect(res.ok).toBe(true);
    const p = (res as { placement: CanvasPlacement }).placement;
    const rows = (p.content as { rows: { cells: Record<string, string>; cites?: object }[] }).rows;
    // The cell keeps its words; the citation travels beside it.
    expect(rows.map((r) => r.cells.gov)).toEqual(["3.5", "900"]);
    expect(rows.map((r) => r.cites)).toEqual([{ gov: "S1.1" }, { gov: "S1.2" }]);
    expect(p.sources["S1.2"]!.excerpt).toBe("Zepto operates 900 dark stores.");
  });

  it("refuses a row source on a column that is not there, or on a source column", () => {
    const missing = buildPlacement(
      { ...table([]), rows: [{ cells: { co: "Zepto" }, sources: { nope: "S1.1" } }] },
      evidence()
    );
    expect((missing as { message: string }).message).toContain(
      'Row 1: `sources` names "nope", which is not a column'
    );
    const onSource = buildPlacement(
      { ...table([]), rows: [{ cells: { co: "Zepto" }, sources: { src: "S1.1" } }] },
      evidence()
    );
    expect((onSource as { message: string }).message).toContain('"src" is a source column');
    const unseen = buildPlacement(
      { ...table([]), rows: [{ cells: { co: "Zepto" }, sources: { gov: "S9.9" } }] },
      evidence()
    );
    expect((unseen as { message: string }).message).toContain('"S9.9" is not an id you were shown');
  });

  it("asks for a chart by the table it is drawn from, never by its points", () => {
    const ok = buildPlacement(
      { kind: "chart", from: "b3", x: "co", y: ["gov"], chart: "column", title: "GOV" },
      evidence()
    );
    expect(ok).toEqual({
      ok: true,
      placement: {
        kind: "chart",
        title: "GOV",
        // Columns are what the canvas calls bars; it lands beside its table.
        content: { from: "B3", x: "co", y: ["gov"], chart: "bar" },
        sources: {},
        near: "B3",
      },
    });
    const bare = buildPlacement({ kind: "chart", from: "B3" }, evidence());
    expect((bare as { placement: CanvasPlacement }).placement.content).toEqual({ from: "B3" });
    expect(buildPlacement({ kind: "chart" }, evidence())).toEqual({
      ok: false,
      message: "A chart needs `from`: the id in THE CANVAS of the table to draw (e.g. B3).",
    });
  });

  it("rejects ids the model was never shown, and says which it can use", () => {
    const res = buildPlacement(table([{ co: "Zepto", gov: "3.5", src: "S9.2" }]), evidence());
    expect(res.ok).toBe(false);
    const msg = (res as { message: string }).message;
    expect(msg).toContain('Row 1, "src": "S9.2" is not an id you were shown.');
    expect(msg).toContain("Pages you can cite: S1, S2.");
    expect(msg).toContain("call place_on_canvas again");
  });

  it("rejects a calculation or two ids in one source cell, with how to fix it", () => {
    const res = buildPlacement(
      table([
        { co: "Total", gov: "7.6", src: "C1" },
        { co: "Zepto", gov: "3.5", src: "S1.1, S2.1" },
      ]),
      evidence()
    );
    const msg = (res as { message: string }).message;
    expect(msg).toMatch(/"C1" is a calculation, not a page/);
    expect(msg).toMatch(/one id per source cell/);
  });

  it("rejects a table with no columns", () => {
    const res = buildPlacement({ kind: "table", rows: [] }, evidence());
    expect(res).toEqual({ ok: false, message: "A table needs `columns`: [{ id, name, type? }]." });
  });

  it("turns citations in prose into links to their pages and drops calculation ids", () => {
    const res = buildPlacement(
      { kind: "text", text: "Blinkit leads [S2.1]; the two total $7.6 billion [C1, S1.1, S2.1]." },
      evidence()
    );
    const p = (res as { placement: CanvasPlacement }).placement;
    expect(p.content.text).toBe(
      "Blinkit leads ([eternal.com](https://eternal.com/q4)); the two total $7.6 billion" +
        " ([zepto.com](https://www.zepto.com/annual-report), [eternal.com](https://eternal.com/q4))."
    );
  });

  it("treats an attached image like an attached file: dropped from prose, refused in a source cell", () => {
    const ev = evidence();
    const img = imageSource(ev, "attachment://r/m/1", "Image 1: chart");
    addPassage(ev, img, "Bar chart. | 2024 | 18% |");
    const prose = buildPlacement({ kind: "text", text: "EVs hit 18% [I1.1, S1.1]." }, ev);
    expect((prose as { placement: CanvasPlacement }).placement.content.text).toBe(
      "EVs hit 18% ([zepto.com](https://www.zepto.com/annual-report))."
    );
    const cell = buildPlacement(table([{ co: "EV", gov: "18", src: "I1.1" }]), ev);
    expect((cell as { message: string }).message).toMatch(
      /"I1.1" is an attached document or image/
    );
  });

  it("rejects an unknown id in a note", () => {
    const res = buildPlacement({ kind: "note", text: "Check this [S7.1]" }, evidence());
    expect(res.ok).toBe(false);
  });

  it("tells the model when there is no canvas", async () => {
    const res = await placeOnCanvas({ kind: "note", text: "x" }, evidence(), undefined);
    expect(res.text).toMatch(/canvas is not available/);
  });
});

describe("a block with no words is never placed or made empty", () => {
  it("refuses an empty or blank note or text at the tool, saying nothing was placed", () => {
    for (const kind of ["note", "text"])
      for (const text of [undefined, "", "   \n "])
        expect(
          buildPlacement({ kind, ...(text === undefined ? {} : { text }) }, evidence())
        ).toEqual({
          ok: false,
          message: `Nothing was placed: a ${kind} block needs its \`text\`.`,
        });
  });

  it("refuses an edit that would empty a note, saying nothing was changed", async () => {
    const change = vi.fn();
    const board = {
      text: () => "",
      typeOf: (ref: string) => (ref === "B1" ? "note" : null),
      change,
    } as unknown as CanvasBoard;
    const res = await changeOnCanvas({ block: "B1", action: "edit", text: " " }, evidence(), board);
    expect(res.text).toBe("Nothing was changed: a note block needs its `text`.");
    expect(res.changed).toBeUndefined();
    expect(change).not.toHaveBeenCalled();
  });
});

describe("place_on_canvas — in Moe's research turn", () => {
  beforeEach(() => {
    calls.length = 0;
    script = [];
  });

  it("is one of Moe's tools; no canvas rule in the prompt and no 'belongs in a table' in its description", () => {
    expect(MOE.tools).toEqual([
      "search",
      "read",
      "calculate",
      "read_help",
      "place_on_canvas",
      "change_on_canvas",
      "make_file",
      "put_in_report",
      "edit_simpledoc",
      "generate_image",
      "edit_file",
      "edit_simplesheet",
      "rename_file",
    ]);
    const prompt = systemPrompt(MOE, "2026-10-06");
    expect(prompt).not.toContain("place_on_canvas");
    expect(prompt).not.toMatch(/canvas/i);
    expect(PLACE_ON_CANVAS_SPEC.function.description).not.toMatch(/belongs in a table/);
    expect(PLACE_ON_CANVAS_SPEC.function.description).not.toMatch(/only when the analyst asks/);
  });

  it("is not offered when the turn has no canvas", async () => {
    await runAgentTurn({ agent: MOE, question: "Hi", depth: "quick" });
    const names = calls[0]!.tools!.map((t) => t.function.name);
    expect(names).toEqual(["search", "read", "calculate", "read_help"]);
    // A run with no canvas shell has no canvas: not offered, and not named absent either (H3 follow-up).
    expect(calls[0]!.messages[0]!.content).not.toContain("place_on_canvas");
  });

  it("make_file is offered only when the turn can show an offer, and returns its line", async () => {
    script = [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "f1",
            type: "function",
            function: {
              name: "make_file",
              arguments: JSON.stringify({ what: "slides for the board" }),
            },
          },
        ],
      },
      { role: "assistant", content: "Slides from the report, five parts." },
    ];
    const asked: unknown[] = [];
    await runAgentTurn({
      agent: MOE,
      question: "Make me slides for the board",
      depth: "quick",
      makeFile: async (args) => {
        asked.push(args);
        return { text: "Offer shown: PowerPoint, about 20¢, about 12 slides." };
      },
    });
    expect(calls[0]!.tools!.map((t) => t.function.name)).toContain("make_file");
    expect(asked).toEqual([{ what: "slides for the board" }]);
    const toolReply = calls[1]!.messages.find((m) => m.role === "tool");
    expect(toolReply?.content).toBe("Offer shown: PowerPoint, about 20¢, about 12 slides.");
  });

  it("places a block through the turn's canvas without spending a search or read", async () => {
    const placed: CanvasPlacement[] = [];
    script = [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "t1",
            type: "function",
            function: {
              name: "place_on_canvas",
              arguments: JSON.stringify({
                kind: "note",
                title: "Follow up",
                text: "Ask about margins",
              }),
            },
          },
        ],
      },
      { role: "assistant", content: "I put a note on the canvas." },
    ];
    const activity: string[] = [];
    const turn = await runAgentTurn({
      agent: MOE,
      question: "Put a note on the canvas to ask about margins",
      depth: "quick",
      canvas: async (p) => {
        placed.push(p);
        return { ok: true, blockId: "b-1" };
      },
      onActivity: (a) => activity.push(a.text),
    });
    expect(calls[0]!.tools!.map((t) => t.function.name)).toContain("place_on_canvas");
    expect(placed).toEqual([
      { kind: "note", title: "Follow up", content: { text: "Ask about margins" }, sources: {} },
    ]);
    const toolReply = calls[1]!.messages.find((m) => m.role === "tool")!.content;
    expect(toolReply).toContain('Placed a note block "Follow up" on the canvas.');
    // The receipt: code's line names what landed, and Moe hears that it need not say where.
    expect(activity).toContain("Placed on the canvas: a note");
    expect(toolReply).toContain("you need not say where things went");
    expect(turn.stats).toMatchObject({ searches: 0, reads: 0 });
  });
});

describe("the board and change_on_canvas (C2)", () => {
  beforeEach(() => {
    calls.length = 0;
    script = [];
  });

  const turnOf = (over: Partial<ChangeTurn> = {}): ChangeTurn => ({
    selected: new Set(),
    message: "",
    lastAnswer: "",
    ...over,
  });

  it("lets Moe change its own blocks, and the analyst's only when the message points at them", () => {
    const mine = { id: "m1", title: "Moe's note", byMoe: true };
    const theirs = { id: "a1", title: "Q3 risks", byMoe: false };
    expect(mayChange(mine, turnOf())).toBe(true);
    expect(mayChange(theirs, turnOf({ message: "make my note shorter" }))).toBe(false);
    expect(mayChange(theirs, turnOf({ selected: new Set(["a1"]) }))).toBe(true);
    expect(mayChange(theirs, turnOf({ message: "Shorten the q3 RISKS note, please" }))).toBe(true);
    // Moe asked about it last time: this message is the reply.
    expect(
      mayChange(theirs, turnOf({ message: "yes", lastAnswer: 'Shall I shorten "Q3 risks"?' }))
    ).toBe(true);
    // Named in the last answer without asking: not enough.
    expect(
      mayChange(theirs, turnOf({ message: "yes", lastAnswer: "Q3 risks is on the canvas." }))
    ).toBe(false);
    // A title too short to count as naming it.
    expect(mayChange({ id: "a2", title: "Q", byMoe: false }, turnOf({ message: "q" }))).toBe(false);
  });

  it("writes the board: id, kind, title, who made it, place, size and first line", () => {
    const text = boardText(
      [
        {
          ref: "B1",
          id: "a1",
          type: "note",
          title: "Q3 risks",
          text: "Supply chain",
          x: 10.4,
          y: 20,
          width: 320,
          height: 160,
          byMoe: false,
        },
      ],
      3
    );
    expect(text).toContain("THE CANVAS (blocks on it: 3)");
    expect(text).toContain(
      'B1 · note "Q3 risks" · the analyst\'s · at 10,20, 320×160 · Supply chain'
    );
    expect(text).toContain("Not listed here: 2 more.");
    expect(boardText([], 0)).toBe("");
  });

  it("is offered with the board in the turn and hands an edit to the shell", async () => {
    const changes: CanvasChange[] = [];
    const board: CanvasBoard = {
      text: () => 'THE CANVAS (1 blocks).\nB1 · note "Q3" · yours',
      typeOf: (ref) => (ref === "B1" ? "note" : null),
      change: async (c) => {
        changes.push(c);
        // H4: the page said it applied the change, so the receipt may say it.
        return {
          ok: true,
          text: "Changed B1 on the canvas.",
          kind: "note",
          action: c.action,
          page: { confirm: "b1#1", said: "applied" },
        };
      },
    };
    script = [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "c1",
            type: "function",
            function: {
              name: "change_on_canvas",
              arguments: JSON.stringify({ block: "b1", action: "edit", text: "Shorter." }),
            },
          },
        ],
      },
      { role: "assistant", content: "Shortened it." },
    ];
    const activity: string[] = [];
    await runAgentTurn({
      agent: MOE,
      question: "Shorten my note",
      depth: "quick",
      canvas: async () => ({ ok: true, blockId: "x" }),
      canvasBoard: board,
      onActivity: (a) => activity.push(a.text),
    });
    expect(calls[0]!.tools!.map((t) => t.function.name)).toContain("change_on_canvas");
    const userMsg = calls[0]!.messages.find((m) => m.role === "user")!.content as string;
    expect(userMsg).toContain("THE CANVAS (1 blocks).");
    expect(changes).toEqual([
      {
        action: "edit",
        ref: "B1",
        placement: { kind: "note", title: undefined, content: { text: "Shorter." }, sources: {} },
      },
    ]);
    expect(activity).toContain("Changed on the canvas: a note");
  });

  it("checks the request before the shell sees it", async () => {
    const board: CanvasBoard = {
      text: () => "",
      typeOf: (ref) => (ref === "B1" ? "image" : ref === "B2" ? "note" : null),
      change: async () => {
        throw new Error("not reached");
      },
    };
    const ev = evidence();
    expect((await changeOnCanvas({ block: "B9", action: "remove" }, ev, board)).text).toContain(
      "B9 is not a block"
    );
    expect(
      (await changeOnCanvas({ block: "B1", action: "edit", text: "x" }, ev, board)).text
    ).toContain("You cannot edit B1");
    expect((await changeOnCanvas({ block: "B2", action: "move" }, ev, board)).text).toContain(
      "needs `near`"
    );
    expect((await changeOnCanvas({ block: "B2", action: "paint" }, ev, board)).text).toContain(
      "action must be"
    );
  });

  it("will not edit a chart (it is drawn from its table), but moves and removes it", async () => {
    const seen: CanvasChange[] = [];
    const board: CanvasBoard = {
      text: () => "",
      typeOf: (ref) => (ref === "B1" ? "chart" : ref === "B2" ? "table" : null),
      change: async (c) => {
        seen.push(c);
        return { ok: true, text: "done", kind: "chart", action: c.action };
      },
    };
    const ev = evidence();
    const edit = await changeOnCanvas({ block: "B1", action: "edit", title: "x" }, ev, board);
    expect(edit.text).toContain("a chart is drawn from its table");
    expect(seen).toEqual([]);
    await changeOnCanvas({ block: "B1", action: "move", near: "B2" }, ev, board);
    await changeOnCanvas({ block: "B1", action: "remove" }, ev, board);
    expect(seen.map((c) => c.action)).toEqual(["move", "remove"]);
  });

  it("tells Moe what a chart left out", async () => {
    const out = await placeOnCanvas({ kind: "chart", from: "B3" }, evidence(), async () => ({
      ok: true,
      blockId: "c1",
      ref: "B4",
      note: 'Left out "Share (%)".',
    }));
    expect(out.text).toMatch(
      /^Placed a chart block on the canvas as B4\. Left out "Share \(%\)"\. Under your answer/
    );
  });
});
