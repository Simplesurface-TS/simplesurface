/**
 * H5: the receipt under an answer. Every output the receipt's own keys reach: a receipt with one line of each kind and
 * the words the web fills (the filed line, a picture's badge), a stopped turn's, and a failed turn's; and what Moe
 * hears when a picture cannot be placed (prompt:canvas.MESSAGES' picture lines).
 */
const PIC = "00000000-0000-4000-8000-0000000000a1";
const picture = (id: string, drawnNow?: { onCanvas: boolean }) =>
  buildPlacement(
    { kind: "image", ...(id ? { imageId: id } : {}) },
    newEvidence(),
    new Map([[PIC, { alt: "A lighthouse", ...(drawnNow ? { drawnNow } : {}) }]])
  );
import type { LedgerEntry } from "@simplesurface/shared";
import { buildPlacement, canvasMessages } from "../../../moe-next/canvas.js";
import { newEvidence } from "../../../moe-next/evidence.js";
import { buildReceipt } from "../../../moe-next/receipt.js";
import { json, type AreaHarness } from "./harness.js";

const entry = (e: Partial<LedgerEntry> & Pick<LedgerEntry, "tool" | "outcome">, i: number) =>
  ({
    what: e.tool,
    ids: {},
    landed: e.outcome === "done",
    seq: i + 1,
    pass: "first",
    ...e,
  }) as LedgerEntry;

const EVERY_KIND: LedgerEntry[] = [
  entry({ tool: "place_on_canvas", outcome: "done", kind: "table", ids: { block: "b1" } }, 0),
  entry({ tool: "change_on_canvas", outcome: "done", kind: "text", action: "remove" }, 1),
  entry({ tool: "put_in_report", outcome: "done", kind: "this", ids: { filing: "f1" } }, 2),
  entry({ tool: "edit_simpledoc", outcome: "done", ids: { filing: "f2" } }, 3),
  entry({ tool: "generate_image", outcome: "done", kind: "image", ids: { image: "i1" } }, 4),
  entry({ tool: "generate_image", outcome: "done", kind: "image", ids: { image: "i2" } }, 5),
  entry({ tool: "make_file", outcome: "done", kind: "xlsx", ids: { offer: "o1" } }, 6),
  entry({ tool: "weekly_digest", outcome: "done", what: "Weekly digest" }, 7),
];

export const harness: AreaHarness = {
  area: "receipt",
  compose: async () => ({
    "every-kind.json": json(buildReceipt(EVERY_KIND, "answered")),
    "one-picture.json": json(
      buildReceipt(
        [entry({ tool: "generate_image", outcome: "done", ids: { image: "i1" } }, 0)],
        "failed"
      ).lines
    ),
    "stopped.json": json(buildReceipt(EVERY_KIND.slice(0, 2), "stopped").lines),
    "pictures.json": json({
      placed: picture(PIC),
      no_id: picture(""),
      not_this_chat: picture("00000000-0000-4000-8000-0000000000b2"),
      drawn_on_canvas: picture(PIC, { onCanvas: true }),
      drawn_chat_only: picture(PIC, { onCanvas: false }),
      gone: canvasMessages.noPicture(),
    }),
    // T12: a placement the analyst's message did not ask for.
    "not-asked.txt": `${canvasMessages.notAsked()}\n`,
  }),
  readAtSite: {
    // H6: read when a turn ends, to decide whether the live service keeps its box (turn-box.test drives it).
    "setting:trace.turn_box_live": {
      file: "moe-next/turn-box.ts",
      reads: ["turnBoxLive() === 1"],
    },
  },
};
