/**
 * H5 (29 Oct 2026): the turn's receipt, the lines under an answer that say what Moe did, written by code from the turn's
 * ledger (apps/api moe-next/receipt.ts). One key per kind; the canvas line and the file offer's line are lines.ts's
 * (the strip says them in the same words), the "not made" and stopped lines confirm.ts's (H4).
 *
 * The defaults are shared moe/receipt.ts's: an empty store gives the same receipt.
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const RECEIPT = "apps/api/src/moe-next/receipt.ts";

export const SLOTS: readonly QwSlot[] = [
  {
    node: "tool.put_in_report",
    id: "copy:receipt-filed",
    kind: "copy",
    label: "The filed line under an answer",
    path: RECEIPT,
    anchor: "copy:receipt.FILED",
  },
  {
    node: "tool.edit_simpledoc",
    id: "copy:receipt-simpledoc",
    kind: "copy",
    label: "The line under an answer that changed the simpledoc",
    path: RECEIPT,
    anchor: "copy:receipt.SIMPLEDOC_EDITED",
  },
  {
    node: "tool.image",
    id: "copy:receipt-picture",
    kind: "copy",
    label: "Pictures drawn, and the badge under a picture on the canvas",
    path: RECEIPT,
    anchor: "copy:receipt.PICTURE",
  },
  {
    node: "turn.done",
    id: "copy:receipt-workflow",
    kind: "copy",
    label: "The line under an answer that ran a workflow",
    path: RECEIPT,
    anchor: "copy:receipt.WORKFLOW_RUN",
  },
];

export const KEYS: readonly QwKey[] = [
  at("tool.put_in_report", "copy:receipt-filed").copyTable(
    "receipt.FILED",
    "The filed line under an answer: what went into the simpledoc, and where",
    {
      entries: {
        line: [],
        added: ["what", "where"],
        added_to: ["where"],
        several: ["count", "names"],
        nothing_yet: [],
        repeats: ["where"],
        repeated_one: [],
        repeated_many: ["count"],
        and_more: ["names", "count"],
        in_doc: ["title"],
      },
    }
  ),
  at("tool.edit_simpledoc", "copy:receipt-simpledoc").copy(
    "receipt.SIMPLEDOC_EDITED",
    "The line under an answer that changed the simpledoc"
  ),
  at("tool.image", "copy:receipt-picture").copyTable(
    "receipt.PICTURE",
    "Pictures drawn under an answer, and the badge under a picture that is on the canvas too",
    { entries: { drawn: [], drawn_many: ["count"], on_canvas: [] } }
  ),
  at("turn.done", "copy:receipt-workflow").copy(
    "receipt.WORKFLOW_RUN",
    "The line under an answer that ran a workflow",
    { placeholders: ["name"] }
  ),
];
