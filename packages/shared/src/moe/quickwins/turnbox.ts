/**
 * H6 (30 Oct 2026): the live turn box, what each turn read and did, kept for Check a run. On the live service it is
 * written for every turn while this switch is on (default on); everywhere else it is always written. Off stops the
 * live writes at once, with no deploy.
 *
 * The default is apps/api's (moe-next/turn-box.ts).
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const BOX = "apps/api/src/moe-next/turn-box.ts";

export const SLOTS: readonly QwSlot[] = [
  {
    node: "turn.persist",
    id: "config:turn-box",
    kind: "config",
    label: "Keep each live turn's box (what Moe knew and did) for Check a run",
    path: BOX,
    anchor: "setting:trace.turn_box_live",
  },
];

export const KEYS: readonly QwKey[] = [
  {
    ...at("turn.persist", "config:turn-box").num(
      "trace.turn_box_live",
      "Keep each live turn's box: off or on",
      0,
      1
    ),
    choices: ["Off", "On"],
  },
];
