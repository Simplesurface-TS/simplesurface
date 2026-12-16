/**
 * Moe in the DOCX editor, at the bridge plugin: "Ask Moe" in the editor's menus, reading the selection with the
 * paragraphs it touches, and Moe's paragraph edits, applied in one command (one Ctrl+Z) only when every paragraph is
 * still as Moe read it, and read back so the reply says what actually changed.
 *
 * The fake editor below follows the DS 9.4 Office API the plugin uses (sdkjs word/apiBuilder.js @v9.4.1.22;
 * deployed image `onlyoffice/documentserver:9.4.0.1` in deploy/onlyoffice-vm-startup.sh). That build exposes
 * ApiParagraph.ToJSON. Without ToJSON (absent or throwing), blitzRichOf treats every paragraph as holding more
 * than text: replace is refused, insert_after still runs.
 * ApiDocument.GetAllParagraphs / GetRangeBySelect / GetCurrentParagraph, ApiParagraph.GetText({Numbering}) /
 * GetInternalId / SetText / Delete / Copy / InsertParagraph / GetStyle / GetNext / ToJSON, and the macro sanitizer that refuses
 * a command whose code (function + Asc.scope as JSON) holds "import ".
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const PLUGIN = fileURLToPath(
  new URL("../../plugin-src/onlyoffice-plugin/blitz/pluginCode.js", import.meta.url)
);

type Msg = { source: string; type: string; reqId?: string; payload?: unknown; error?: string };
/** `rich`: what else the paragraph holds (a picture, a link, a footnote mark), as the fake API shows it. */
type Para = { id: string; text: string; style: string; rich?: string[] };

function loadWord(
  paras: Array<string | [string, string] | [string, string, string[]]>,
  opts: {
    selection?: { text: string; ids: string[] } | null;
    cursorOn?: string;
    /** A DS build without ApiParagraph.ToJSON. */
    noToJSON?: boolean;
  } = {}
) {
  let seq = 0;
  const doc: Para[] = paras.map((p) => {
    const [text, style, rich] = Array.isArray(p) ? p : [p, "Normal"];
    return { id: `p${++seq}`, text, style, ...(rich ? { rich } : {}) };
  });
  const wrap = (rec: Para): Record<string, unknown> => ({
    GetText: (o?: { Numbering?: boolean }) =>
      o?.Numbering === false ? rec.text : `1. ${rec.text}`,
    GetInternalId: () => rec.id,
    SetText: (t: string) => void (rec.text = t),
    Delete: () => {
      const at = doc.indexOf(rec);
      if (at >= 0) doc.splice(at, 1);
      return true;
    },
    Copy: () => wrap({ id: `p${++seq}`, text: rec.text, style: rec.style }),
    InsertParagraph: (np: { __rec: Para }, where: string, ret: boolean) => {
      const at = doc.indexOf(rec);
      doc.splice(where === "before" ? at : at + 1, 0, np.__rec);
      return ret ? np : wrap(rec);
    },
    GetStyle: () => ({ GetName: () => rec.style }),
    // DS 9.4: pictures by GetAllDrawingObjects, links as "hyperlink" elements, a footnote mark only in ToJSON.
    GetAllDrawingObjects: () => (rec.rich?.includes("image") ? [{}] : []),
    GetElementsCount: () => (rec.rich?.includes("link") ? 2 : 1),
    GetElement: (i: number) => ({ GetClassType: () => (i === 0 ? "run" : "hyperlink") }),
    ...(opts.noToJSON
      ? {}
      : {
          ToJSON: () =>
            JSON.stringify({
              type: "paragraph",
              content: [
                { type: "run", content: [rec.text] },
                ...(rec.rich?.includes("footnote") ? [{ type: "footnoteReference" }] : []),
              ],
            }),
        }),
    GetNext: () => {
      const n = doc[doc.indexOf(rec) + 1];
      return n ? wrap(n) : null;
    },
    __rec: rec,
  });
  const byId = (id: string) => doc.find((p) => p.id === id)!;
  const Api = {
    GetDocument: () => ({
      GetAllParagraphs: () => doc.map(wrap),
      GetRangeBySelect: () =>
        opts.selection
          ? {
              GetText: () => opts.selection!.text,
              GetAllParagraphs: () => opts.selection!.ids.map((id) => wrap(byId(id))),
            }
          : null,
      GetCurrentParagraph: () => (opts.cursorOn ? wrap(byId(opts.cursorOn)) : null),
    }),
    CreateParagraph: () => wrap({ id: `p${++seq}`, text: "", style: "Normal" }),
  };
  const sent: Msg[] = [];
  const menus: { context: unknown[]; toolbar: unknown[] } = { context: [], toolbar: [] };
  const events: Record<string, (o?: unknown) => void> = {};
  const clicks: Record<string, () => void> = {};
  let commands = 0;
  const Asc: Record<string, unknown> = {
    scope: {},
    plugin: {
      guid: "asc.blitz-bridge-v1-0000-0000-000000000001",
      info: { editorType: "word" },
      callCommand(fn: () => unknown, _close: boolean, _calc: boolean, cb: (v: unknown) => void) {
        commands++;
        const code = `var Asc = {}; Asc.scope = ${JSON.stringify(Asc.scope)}; return (${fn.toString()})();`;
        if (/\bimport\s*\(/.test(code) || /\bimport\s+/.test(code)) return cb(undefined);
        cb(new Function("Api", code)(Api));
      },
      attachEvent: (name: string, fn: (o?: unknown) => void) => void (events[name] = fn),
      attachContextMenuClickEvent: (id: string, fn: () => void) => void (clicks[id] = fn),
      attachToolbarMenuClickEvent: (id: string, fn: () => void) => void (clicks[id] = fn),
      executeMethod: (name: string, args: unknown[]) => {
        if (name === "AddContextMenuItem") menus.context.push(args[0]);
        if (name === "AddToolbarMenuItem") menus.toolbar.push(args[0]);
      },
    },
  };
  let listener: ((e: { data: unknown; source?: unknown }) => void) | null = null;
  const host = { postMessage: (m: Msg) => sent.push(m) };
  const win = {
    Asc,
    parent: { parent: host },
    addEventListener: (_t: string, fn: (e: { data: unknown; source?: unknown }) => void) =>
      (listener = fn),
  };
  vm.runInNewContext(readFileSync(PLUGIN, "utf8"), { window: win, Asc, TextEncoder, JSON });
  (Asc.plugin as { init: () => void }).init();
  const send = (cmd: Record<string, unknown>, source: unknown = host) =>
    listener!({ data: { source: "blitz-oo-host", reqId: "r1", ...cmd }, source });
  return {
    send,
    sent,
    last: () => sent[sent.length - 1]!,
    texts: () => doc.map((p) => p.text),
    styles: () => doc.map((p) => p.style),
    menus,
    events,
    clicks,
    commands: () => commands,
  };
}

describe("Ask Moe in the DOCX editor", () => {
  it("adds Ask Moe to the right-click menu and the toolbar, and a click only tells the page", () => {
    const w = loadWord(["One."]);
    w.events.onContextMenuShow!({ type: "Selection" });
    expect(w.menus.context[0]).toMatchObject({ items: [{ id: "blitzAskMoe", text: "Ask Moe" }] });
    expect(JSON.stringify(w.menus.toolbar[0])).toContain('"text":"Ask Moe"');
    const before = w.sent.length;
    w.clicks.blitzAskMoe!();
    w.clicks.blitzAskMoeButton!();
    expect(w.sent.slice(before)).toEqual([
      { source: "blitz-oo-plugin", type: "askMoe" },
      { source: "blitz-oo-plugin", type: "askMoe" },
    ]);
    expect(w.commands()).toBe(0);
  });

  it("ignores commands that do not come from the page itself", () => {
    const w = loadWord(["One."]);
    const before = w.sent.length;
    w.send({ type: "ping" }, { postMessage: () => {} });
    expect(w.sent.length).toBe(before);
    w.send({ type: "ping" });
    expect(w.last()).toMatchObject({ type: "result", payload: { editorType: "word" } });
  });
});

describe("readSelection", () => {
  it("gives the selected words and each paragraph they touch, by place, without numbering", () => {
    const w = loadWord(["Title", "Revenue grew 12%.", "Margins fell.", "Outlook."], {
      selection: { text: "grew 12%. Margins", ids: ["p2", "p3"] },
    });
    w.send({ type: "readSelection" });
    expect(w.last()).toMatchObject({
      type: "result",
      payload: {
        text: "grew 12%. Margins",
        paragraphs: [
          { index: 1, text: "Revenue grew 12%." },
          { index: 2, text: "Margins fell." },
        ],
        count: 4,
      },
    });
  });

  it("with nothing selected, gives the paragraph the cursor is in", () => {
    const w = loadWord(["A.", "The net import position widened."], {
      selection: null,
      cursorOn: "p2",
    });
    w.send({ type: "readSelection" });
    expect(w.last()).toMatchObject({
      payload: { text: "", paragraphs: [{ index: 1, text: "The net import position widened." }] },
    });
  });

  it("marks a paragraph that holds more than text, so Moe does not rewrite it whole", () => {
    const w = loadWord(["Plain.", ["Logo and link.", "Normal", ["image", "link"]]], {
      selection: { text: "Plain. Logo", ids: ["p1", "p2"] },
    });
    w.send({ type: "readSelection" });
    const got = (w.last().payload as { paragraphs: unknown[] }).paragraphs;
    expect(got).toEqual([
      { index: 0, text: "Plain." },
      { index: 1, text: "Logo and link.", rich: ["image", "link"] },
    ]);
  });
});

describe("editParagraphs", () => {
  it("replaces a paragraph in one command and says what it now reads", () => {
    const w = loadWord(["Intro is long and winding and long.", "Body."]);
    w.send({
      type: "editParagraphs",
      ops: [
        { op: "replace", before: "Intro is long and  winding and long.", text: "Intro, short." },
      ],
    });
    expect(w.texts()).toEqual(["Intro, short.", "Body."]);
    expect(w.commands()).toBe(1);
    expect(w.last()).toMatchObject({
      type: "result",
      payload: {
        applied: true,
        results: [{ n: 0, op: "replace", done: true, after: "Intro, short." }],
      },
    });
  });

  it("writes nothing when any paragraph changed since Moe read it, and says which", () => {
    const w = loadWord(["First.", "Second, edited by the analyst."]);
    w.send({
      type: "editParagraphs",
      ops: [
        { op: "replace", before: "First.", text: "1st." },
        { op: "replace", before: "Second.", text: "2nd." },
      ],
    });
    expect(w.texts()).toEqual(["First.", "Second, edited by the analyst."]);
    expect(w.last()).toMatchObject({
      payload: { applied: false, refused: [{ n: 1, why: "changed" }] },
    });
  });

  it("uses the index only to choose between identical paragraphs", () => {
    const w = loadWord(["Same.", "Other.", "Same."]);
    w.send({ type: "editParagraphs", ops: [{ op: "delete", before: "Same." }] });
    expect(w.last()).toMatchObject({
      payload: { applied: false, refused: [{ why: "ambiguous" }] },
    });
    w.send({ type: "editParagraphs", ops: [{ op: "delete", before: "Same.", index: 2 }] });
    expect(w.texts()).toEqual(["Same.", "Other."]);
    expect(w.last()).toMatchObject({ payload: { applied: true, results: [{ done: true }] } });
  });

  it("inserts after a paragraph in its style, in order, and after a heading in the next paragraph's style", () => {
    const w = loadWord([
      ["Market", "Heading 1"],
      ["Body text.", "Normal"],
      ["Bullet one", "List"],
    ]);
    w.send({
      type: "editParagraphs",
      ops: [
        { op: "insert_after", before: "Market", text: "Lead line." },
        { op: "insert_after", before: "Bullet one", text: "Bullet two\n\nBullet three" },
      ],
    });
    expect(w.texts()).toEqual([
      "Market",
      "Lead line.",
      "Body text.",
      "Bullet one",
      "Bullet two",
      "Bullet three",
    ]);
    expect(w.styles()).toEqual(["Heading 1", "Normal", "Normal", "List", "List", "List"]);
  });

  it("a replace with blank lines becomes several paragraphs in the same style", () => {
    const w = loadWord([["Old point.", "List"], "End."]);
    w.send({
      type: "editParagraphs",
      ops: [{ op: "replace", before: "Old point.", text: "Point A.\n\nPoint B." }],
    });
    expect(w.texts()).toEqual(["Point A.", "Point B.", "End."]);
    expect(w.styles()).toEqual(["List", "List", "Normal"]);
    expect(w.last()).toMatchObject({
      payload: { results: [{ done: true, after: "Point A.\nPoint B." }] },
    });
  });

  it("refuses to rewrite a paragraph holding a picture, a link or a footnote mark, and writes nothing", () => {
    const w = loadWord([
      ["Chart below.", "Normal", ["image"]],
      ["See the source.", "Normal", ["link"]],
      ["Revenue rose.", "Normal", ["footnote"]],
      "Plain.",
    ]);
    w.send({
      type: "editParagraphs",
      ops: [
        { op: "replace", before: "Chart below.", text: "x" },
        { op: "replace", before: "See the source.", text: "y" },
        { op: "replace", before: "Revenue rose.", text: "z" },
        { op: "replace", before: "Plain.", text: "Plainer." },
      ],
    });
    expect(w.texts()).toEqual(["Chart below.", "See the source.", "Revenue rose.", "Plain."]);
    expect(w.last()).toMatchObject({
      payload: {
        applied: false,
        refused: [
          { n: 0, why: "rich", kinds: ["image"] },
          { n: 1, why: "rich", kinds: ["link"] },
          { n: 2, why: "rich", kinds: ["footnote"] },
        ],
      },
    });
    // Adding after such a paragraph, or deleting it, is not a silent loss: those still run.
    w.send({
      type: "editParagraphs",
      ops: [{ op: "insert_after", before: "Chart below.", text: "New." }],
    });
    expect(w.texts()).toEqual([
      "Chart below.",
      "New.",
      "See the source.",
      "Revenue rose.",
      "Plain.",
    ]);
  });

  it("on the deployed 9.4 build, ToJSON is present: a plain paragraph is rewritten", () => {
    const w = loadWord(["Revenue rose.", "Plain."], {
      selection: { text: "Revenue rose.", ids: ["p1"] },
    });
    w.send({ type: "readSelection" });
    expect(
      (w.last().payload as { paragraphs: { rich?: string[] }[] }).paragraphs[0]!.rich
    ).toBeUndefined();
    w.send({
      type: "editParagraphs",
      ops: [{ op: "replace", before: "Revenue rose.", text: "Revenue rose 12%." }],
    });
    expect(w.texts()).toEqual(["Revenue rose 12%.", "Plain."]);
  });

  it("without ToJSON, treats every paragraph as holding more than text: no rewrite, adding after still runs", () => {
    const w = loadWord(["Revenue rose.", "Plain."], {
      noToJSON: true,
      selection: { text: "Revenue rose.", ids: ["p1"] },
    });
    w.send({ type: "readSelection" });
    expect((w.last().payload as { paragraphs: unknown[] }).paragraphs).toEqual([
      { index: 0, text: "Revenue rose.", rich: ["other"] },
    ]);
    w.send({
      type: "editParagraphs",
      ops: [{ op: "replace", before: "Revenue rose.", text: "Revenue rose 12%." }],
    });
    expect(w.texts()).toEqual(["Revenue rose.", "Plain."]);
    expect(w.last()).toMatchObject({
      payload: { applied: false, refused: [{ n: 0, why: "rich", kinds: ["other"] }] },
    });
    w.send({
      type: "editParagraphs",
      ops: [{ op: "insert_after", before: "Revenue rose.", text: "New." }],
    });
    expect(w.texts()).toEqual(["Revenue rose.", "New.", "Plain."]);
  });

  it("matches a paragraph Moe read from the saved file, with the reader's bold and list marks", () => {
    const w = loadWord(["Revenue grew 12% in Q3.", "Margins held."]);
    w.send({
      type: "editParagraphs",
      ops: [{ op: "replace", before: "- Revenue grew **12%** in Q3.", text: "Revenue grew 12%." }],
    });
    expect(w.texts()).toEqual(["Revenue grew 12%.", "Margins held."]);
  });

  it("gets text with 'import ' through the macro sanitizer", () => {
    const w = loadWord(["Exports rose."]);
    w.send({
      type: "editParagraphs",
      ops: [{ op: "replace", before: "Exports rose.", text: "The net import position widened." }],
    });
    expect(w.texts()).toEqual(["The net import position widened."]);
  });

  it("refuses an op with no text to write, and two edits of one paragraph", () => {
    const w = loadWord(["A.", "B."]);
    w.send({
      type: "editParagraphs",
      ops: [
        { op: "replace", before: "A.", text: "  " },
        { op: "delete", before: "B." },
        { op: "replace", before: "B.", text: "Bee." },
      ],
    });
    expect(w.texts()).toEqual(["A.", "B."]);
    expect(w.last()).toMatchObject({
      payload: {
        applied: false,
        refused: [
          { n: 0, why: "empty" },
          { n: 2, why: "twice" },
        ],
      },
    });
  });
});
