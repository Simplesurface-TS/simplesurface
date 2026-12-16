/**
 * H2 (29 Oct): what Moe did in earlier turns. Each earlier answer reaches Moe with a line saying what its turn did,
 * built by code from the turn's stored ledger in the strip's own words; a turn that stopped or failed before it
 * answered keeps what it had done by then; a history cut to fit says how many turns it left out (meta.ts conventions).
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const HISTORY_DID = "apps/api/src/moe-next/history-did.ts";

export const SLOTS: readonly QwSlot[] = [
  {
    node: "turn.history",
    id: "prompt:history-did",
    kind: "prompt",
    label: "What each earlier turn did, a turn that ended before its answer, and a cut history",
    path: HISTORY_DID,
    anchor: "prompt:history.DID",
  },
];

const did = at("turn.history", "prompt:history-did");

export const KEYS: readonly QwKey[] = [
  did.promptTable(
    "history.DID",
    "The line in front of an earlier answer: what its turn did (the items are the strip's own lines, joined by code)",
    {
      entries: {
        line: ["did"],
        joiner: [],
        picture: ["line", "alt"],
        simpledoc: [],
        workflow: ["name"],
        editor: ["result"],
        maybe: ["line"],
      },
    }
  ),
  did.promptTable(
    "history.ENDED",
    "The line a turn keeps when the analyst stopped it, or it failed, before its answer: what it had done by then",
    {
      entries: {
        stopped: ["did"],
        failed: ["did"],
        stopped_none: [],
        failed_none: [],
      },
    }
  ),
  did.promptTable(
    "history.CUT",
    "The line at the head of a history cut to fit: how many of the earliest turns Moe cannot see",
    {
      entries: {
        one: [],
        many: ["count"],
      },
    }
  ),
];
