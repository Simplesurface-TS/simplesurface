/**
 * The OnlyOffice bridge plugin must get ordinary text through the Document Server's macro sanitizer, must put each
 * comment on the slide it belongs to, and must report honestly how many paragraphs replaceSlideText actually
 * changed. All three were found live against DS 9.4:
 *   - the sanitizer refuses any command whose code has the word "import" followed by a space or "(", and a command's
 *     code carries all of Asc.scope as JSON, so findings saying "net import position" were refused;
 *   - ApiSlide.AddComment ignores the slide it is called on and attaches to the CURRENT slide, so all 44 findings of a
 *     review landed on slide 1;
 *   - replaceSlideText matches a `find` string only within a single paragraph — a phrase split across separate text
 *     boxes matches nothing and changes 0, which is exactly what let Moe reply "Done." on 2026-09-16 while slide 4's
 *     "49% | 47% | 3%" (three separate text boxes) stayed untouched in the saved file. The web control's truth gate
 *     (report-review-button.tsx) depends on this `changed` count being honest.
 * The fake editor below reproduces all three behaviours.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const PLUGIN = fileURLToPath(
  new URL("../../plugin-src/onlyoffice-plugin/blitz/pluginCode.js", import.meta.url)
);

type Msg = { source: string; type: string; reqId?: string; payload?: unknown; error?: string };

function loadPlugin(
  opts: {
    refuseAll?: boolean;
    slides?: number;
    startOn?: number;
    /** Paragraphs per shape on slide 0, for replaceSlideText tests — each shape is a separate text box. */
    shapes?: string[][];
  } = {}
) {
  const slideCount = opts.slides ?? 4;
  const onSlide: string[][] = Array.from({ length: slideCount }, () => []);
  let current = opts.startOn ?? 0;
  const sent: Msg[] = [];
  const presentation = { Set_CurPage: (i: number) => void (current = i) };
  // Slide 0's shapes for replaceSlideText: each shape holds its own paragraphs, matching the Office API's shape ->
  // content -> paragraph structure. Mutated in place by AddText, so a test can read back what actually changed.
  const shapeParagraphs = opts.shapes ?? [];
  const makeShape = (paragraphs: string[]) => ({
    GetContent: () => ({
      GetElementsCount: () => paragraphs.length,
      GetElement: (k: number) => ({
        GetText: () => paragraphs[k],
        GetElementsCount: () => (paragraphs[k] ? 1 : 0),
        GetElement: () => ({ GetTextPr: () => null }),
        RemoveAllElements: () => {},
        AddText: (text: string) => {
          paragraphs[k] = text;
          return { SetTextPr: () => {} };
        },
      }),
    }),
  });
  const slide0Shapes = shapeParagraphs.map(makeShape);
  const Api = {
    GetPresentation: () => ({
      Presentation: presentation,
      GetSlidesCount: () => slideCount,
      GetCurSlideIndex: () => current,
      GetSlideByIndex: (i: number) =>
        i >= 0 && i < slideCount
          ? {
              // As DS 9.4 does: the comment goes to the current slide, not to this one.
              AddComment: (_x: number, _y: number, text: string) => {
                onSlide[current]!.push(text);
                return true;
              },
              GetAllShapes: () => (i === 0 ? slide0Shapes : []),
              GetAllTables: () => [],
            }
          : null,
    }),
  };
  const Asc: Record<string, unknown> = {
    scope: {},
    plugin: {
      info: { editorType: "slide" },
      // As DS 9.4 does: the command's code is Asc.scope as JSON plus the function source, sanitized, then run.
      // A refused command calls back with no value.
      callCommand(fn: () => unknown, _close: boolean, _calc: boolean, cb: (v: unknown) => void) {
        const code = `var Asc = {}; Asc.scope = ${JSON.stringify(Asc.scope)}; return (${fn.toString()})();`;
        if (opts.refuseAll || /\bimport\s*\(/.test(code) || /\bimport\s+/.test(code)) {
          return cb(undefined);
        }
        cb(new Function("Api", code)(Api));
      },
    },
  };
  let listener: ((e: { data: unknown; source?: unknown }) => void) | null = null;
  const win = {
    Asc,
    parent: { parent: { postMessage: (m: Msg) => sent.push(m) } },
    addEventListener: (_t: string, fn: (e: { data: unknown; source?: unknown }) => void) =>
      (listener = fn),
  };
  vm.runInNewContext(readFileSync(PLUGIN, "utf8"), { window: win, Asc, TextEncoder, JSON });
  const send = (cmd: Record<string, unknown>) =>
    listener!({
      data: { source: "blitz-oo-host", reqId: "r1", ...cmd },
      source: win.parent.parent,
    });
  return {
    onSlide,
    send,
    last: () => sent[sent.length - 1],
    currentSlide: () => current,
    shapeTexts: () => shapeParagraphs,
  };
}

describe("bridge plugin comments", () => {
  it("gets comment text with 'import ' through intact", () => {
    const text =
      'Outdated — the US net import position (2024) changed; import (MMT) fell. "import x"';
    const p = loadPlugin();
    p.send({ type: "addSlideComments", comments: [{ slideIndex: 0, text }] });
    expect(p.onSlide[0]).toEqual([text]);
    expect(p.last()).toMatchObject({ type: "result", reqId: "r1", payload: { added: 1 } });
  });

  it("puts each comment on its own slide and leaves the analyst where they were", () => {
    const p = loadPlugin({ slides: 6, startOn: 1 });
    p.send({
      type: "addSlideComments",
      comments: [
        { slideIndex: 2, text: "on slide three" },
        { slideIndex: 4, text: "on slide five" },
        { slideIndex: 2, text: "also slide three" },
      ],
    });
    expect(p.onSlide[2]).toEqual(["on slide three", "also slide three"]);
    expect(p.onSlide[4]).toEqual(["on slide five"]);
    expect(p.onSlide[1]).toEqual([]);
    expect(p.currentSlide()).toBe(1);
    expect(p.last()).toMatchObject({ payload: { added: 3 } });
  });

  it("reports a refused command as an error, not a silent success", () => {
    const p = loadPlugin({ refuseAll: true });
    p.send({ type: "addSlideComments", comments: [{ slideIndex: 0, text: "anything" }] });
    expect(p.onSlide[0]).toEqual([]);
    expect(p.last()).toMatchObject({ type: "error", reqId: "r1", error: "command_failed" });
  });
});

describe("bridge plugin replaceSlideText", () => {
  it("reports changed:0, and leaves the slide untouched, when the find text spans separate text boxes", () => {
    // The exact shape of the 2026-09-16 bug: "49%", "47%" and "3%" are three separate text boxes, so no single
    // paragraph contains "49% | 47% | 3%" even though that's what the slide shows visually.
    const p = loadPlugin({ shapes: [["US import shares: 49%"], ["47%"], ["3%"]] });
    p.send({
      type: "replaceSlideText",
      slideIndex: 0,
      find: "49% | 47% | 3%",
      replace: "54% | 44% | 2%",
    });
    expect(p.last()).toMatchObject({ type: "result", reqId: "r1", payload: { changed: 0 } });
    expect(p.shapeTexts()).toEqual([["US import shares: 49%"], ["47%"], ["3%"]]);
  });

  it("reports changed:1 and rewrites the paragraph when the find text is within one paragraph", () => {
    const p = loadPlugin({
      shapes: [["The US has remained the biggest importer in the past decade."]],
    });
    p.send({
      type: "replaceSlideText",
      slideIndex: 0,
      find: "The US has remained the biggest importer",
      replace: "India is now the largest importer by volume",
    });
    expect(p.last()).toMatchObject({ type: "result", reqId: "r1", payload: { changed: 1 } });
    expect(p.shapeTexts()[0]![0]).toBe(
      "India is now the largest importer by volume in the past decade."
    );
  });
});
