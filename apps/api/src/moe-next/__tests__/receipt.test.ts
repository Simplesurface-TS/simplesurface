/**
 * H5: the receipt under an answer, built by code from the turn's ledger in the Bench's words (copy:receipt.*), kept on
 * the answer as a `moe_receipt` record and read back the way the web reads it (shared receiptOf).
 */
import { describe, expect, it } from "vitest";
import { RECEIPT_CALL, receiptOf, type LedgerEntry } from "@simplesurface/shared";
import { buildReceipt, receiptCallRecord, stoppedReceipt } from "../receipt.js";
import { EMPTY_SNAPSHOT, withContentScope } from "../../moe-content/store.js";

let seq = 0;
const entry = (e: Partial<LedgerEntry> & Pick<LedgerEntry, "tool" | "outcome">): LedgerEntry =>
  ({
    what: e.tool,
    ids: {},
    landed: e.outcome === "done",
    seq: ++seq,
    pass: "first",
    ...e,
  }) as LedgerEntry;

const everyKind = (): LedgerEntry[] => [
  entry({ tool: "place_on_canvas", outcome: "done", kind: "table", ids: { block: "b1" } }),
  entry({
    tool: "place_on_canvas",
    outcome: "done",
    kind: "image",
    ids: { block: "b2", image: "i0" },
  }),
  entry({
    tool: "change_on_canvas",
    outcome: "done",
    kind: "note",
    action: "edit",
    ids: { block: "b3" },
  }),
  entry({
    tool: "change_on_canvas",
    outcome: "done",
    kind: "text",
    action: "remove",
    ids: { block: "b4" },
  }),
  entry({
    tool: "change_on_canvas",
    outcome: "skipped",
    kind: "note",
    reason: "changed",
    ids: { block: "b5" },
  }),
  entry({ tool: "change_on_canvas", outcome: "pending", kind: "table", ids: { block: "b6" } }),
  entry({ tool: "put_in_report", outcome: "done", kind: "this", ids: { filing: "f1" } }),
  entry({ tool: "edit_simpledoc", outcome: "done", ids: { filing: "f2" } }),
  entry({ tool: "generate_image", outcome: "done", kind: "image", ids: { image: "i1" } }),
  entry({
    tool: "generate_image",
    outcome: "done",
    kind: "image",
    ids: { image: "i2" },
    onCanvas: true,
  }),
  entry({ tool: "make_file", outcome: "done", kind: "xlsx", ids: { offer: "o1" } }),
  entry({ tool: "weekly_digest", outcome: "done", what: "Weekly digest" }),
  entry({ tool: "put_in_report", outcome: "refused", reason: "stopped" }),
];

describe("the receipt (H5)", () => {
  it("has one line per kind, from what is done, in the receipt's words", () => {
    const r = buildReceipt(everyKind(), "answered");
    expect(r.ended).toBe("answered");
    expect(r.lines).toEqual([
      {
        kind: "canvas",
        text: "Placed on the canvas: a table and 2 pictures. Changed: a note. Removed from the canvas: a text block",
        ids: ["b1", "b2", "b3", "b4", "i2"],
      },
      { kind: "canvas_skipped", text: "Not changed on the canvas: a note", ids: ["b5"] },
      { kind: "filed", text: "Added to the simpledoc", ids: ["f1"] },
      { kind: "simpledoc_edited", text: "Changed the simpledoc", ids: ["f2"] },
      { kind: "picture_drawn", text: "Drew 2 pictures", ids: ["i1", "i2"] },
      { kind: "file_offered", text: "Offered a file", ids: ["o1"] },
      { kind: "workflow_run", text: "Ran Weekly digest" },
    ]);
    // The pending change is never claimed; nor is the refused filing.
    expect(JSON.stringify(r.lines)).not.toContain("b6");
    expect(r.words.picture.on_canvas).toBe("Also on the canvas");
    expect(r.words.filed.added).toBe("Added {{what}} to {{where}}");
  });

  it("a stopped turn's receipt opens with what landed before the Stop, or that nothing did", () => {
    const entries = [
      entry({ tool: "place_on_canvas", outcome: "done", kind: "table", ids: { block: "b1" } }),
      entry({ tool: "edit_simpledoc", outcome: "refused", reason: "stopped" }),
    ];
    const r = buildReceipt(entries, "stopped");
    expect(r.lines[0]).toEqual({
      kind: "stopped",
      text: "Stopped. Done before the stop: Placed on the canvas: a table",
    });
    expect(stoppedReceipt([entry({ tool: "put_in_report", outcome: "refused" })])).toBe(
      "Stopped before Moe changed anything"
    );
    expect(buildReceipt([], "stopped").lines).toEqual([
      { kind: "stopped", text: "Stopped before Moe changed anything" },
    ]);
  });

  it("changes when the Bench's words change", () => {
    const drafts = new Map<string, unknown>([
      ["copy:receipt.CANVAS", { placed: "On your board now: {{kinds}}" }],
      ["copy:receipt.PICTURE", { on_canvas: "On your board as well" }],
    ]);
    const r = withContentScope(
      { snap: EMPTY_SNAPSHOT, drafts, draftOf: "00000000-0000-4000-8000-000000000001" },
      () =>
        buildReceipt(
          [entry({ tool: "place_on_canvas", outcome: "done", kind: "note", ids: { block: "b1" } })],
          "answered"
        )
    );
    expect(r.lines[0]!.text).toBe("On your board now: a note");
    expect(r.words.picture.on_canvas).toBe("On your board as well");
  });

  it("is kept as a moe_receipt record the web reads back unchanged (a reload)", () => {
    const r = buildReceipt(everyKind(), "failed");
    const rec = receiptCallRecord("round-1", r);
    expect(rec.name).toBe(RECEIPT_CALL);
    // Stored as JSON (the tool_calls column) and read back by the web's parser.
    const back = receiptOf(JSON.parse(JSON.stringify(rec.output)));
    expect(back).toEqual(r);
  });
});

describe("the canvas line counts what landed, in the analyst's words (H7)", () => {
  const placed = (kind: string, block: string): LedgerEntry =>
    entry({ tool: "place_on_canvas", outcome: "done", kind, ids: { block } });
  const line = (entries: LedgerEntry[]) =>
    buildReceipt(entries, "answered").lines.find((l) => l.kind === "canvas")?.text;

  it("says a block and several, by kind, and picture, never image", () => {
    expect(line([placed("note", "a")])).toBe("Placed on the canvas: a note");
    expect(line([placed("note", "a"), placed("note", "b")])).toBe("Placed on the canvas: 2 notes");
    expect(line([placed("image", "a"), placed("image", "b")])).toBe(
      "Placed on the canvas: 2 pictures"
    );
    expect(line([placed("note", "a"), placed("image", "b")])).toBe(
      "Placed on the canvas: a note and a picture"
    );
    expect(
      line([placed("note", "a"), placed("table", "b"), placed("note", "c"), placed("image", "d")])
    ).toBe("Placed on the canvas: 2 notes, a table and a picture");
  });

  it("counts a picture drawn onto the canvas with the ones placed", () => {
    const drawn = entry({ tool: "generate_image", outcome: "done", onCanvas: true, kind: "image" });
    expect(line([placed("image", "a"), drawn])).toBe("Placed on the canvas: 2 pictures");
  });

  it("a kind it has no words for is a block", () => {
    expect(line([placed("group", "a"), placed("group", "b")])).toBe(
      "Placed on the canvas: 2 blocks"
    );
  });

  it("never counts a block the page has not confirmed, and counts a block changed twice once", () => {
    const pending = entry({
      tool: "place_on_canvas",
      outcome: "pending",
      kind: "note",
      ids: { block: "p" },
    });
    expect(line([placed("note", "a"), pending])).toBe("Placed on the canvas: a note");
    const edit = () =>
      entry({
        tool: "change_on_canvas",
        outcome: "done",
        kind: "note",
        action: "edit",
        ids: { block: "a" },
      });
    expect(line([edit(), edit()])).toBe("Changed on the canvas: a note");
  });

  it("the kind words are the Bench's", () => {
    const text = withContentScope(
      {
        snap: EMPTY_SNAPSHOT,
        drafts: new Map<string, unknown>([
          ["copy:receipt.CANVAS", { many_note: "{{count}} sticky notes" }],
        ]),
        draftOf: "00000000-0000-4000-8000-000000000001",
      },
      () => line([placed("note", "a"), placed("note", "b")])
    );
    expect(text).toBe("Placed on the canvas: 2 sticky notes");
  });
});
