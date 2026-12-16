/**
 * The quick-win keys of every area, joined: content.ts spreads `QUICKWIN_KEYS` into MOE_CONTENT_KEYS, and nodes.ts adds
 * `QUICKWIN_SLOTS` to their nodes with the keys that name them. See meta.ts for the conventions.
 */
import type { ContentKeyMeta } from "../content.js";
import { allEntryPlaceholders, type QwKey, type QwSlot, type RuleMeta } from "./meta.js";
import * as turn from "./turn.js";
import * as research from "./research.js";
import * as voice from "./voice.js";
import * as filing from "./filing.js";
import * as files from "./files.js";
import * as jobs from "./jobs.js";
import * as lines from "./lines.js";
import * as offer from "./offer.js";
import * as edit from "./edit.js";
import * as editor from "./editor.js";
// Moe draws pictures (22 Oct): the tool.image node's keys.
import * as images from "./images.js";
import * as deepResearch from "./deep-research.js";
// C2 (28 Oct): the canvas skill and how much of the board Moe reads.
import * as canvas from "./canvas.js";
// H2 (29 Oct): what Moe did in earlier turns, and a history cut to fit.
import * as history from "./history.js";
// K1 (29 Oct): collaboration's switch and lines.
import * as collab from "./collab.js";
// H3 (29 Oct): the words around Moe's situational record (MOE_REACH's lines, the run's lines).
import * as situation from "./situation.js";
// R1 (29 Oct): a research round's wait on a silent host, and the line when Moe switched host.
import * as host from "./host.js";
// H4 (29 Oct): every action confirmed, and Stop means stop.
import * as confirm from "./confirm.js";
// H5 (29 Oct): the receipt under an answer.
import * as receipt from "./receipt.js";
// H6 (30 Oct): the live turn box's switch.
import * as turnbox from "./turnbox.js";
// K8 (30 Oct): Moe knows the room (who is in a shared workspace, what is checked out).
import * as room from "./room.js";
// C6 (3 Nov): the design check (what it looks for; what Moe reads about it).
import * as designCheck from "./design-check.js";
// Money M1 (4 Nov): the words around every amount (copy:money.LINES).
import * as money from "./money.js";
// 28 Nov: the figure check after Make, and the lines that credit whoever published a figure.
import * as figureCheck from "./figure-check.js";

export type { QwKey, QwSlot, RuleMeta, RuleForm } from "./meta.js";
export { COLLAB_LINES_DEFAULT, type CollabLineId, type CollabLines } from "./collab.js";
export { MONEY_LINES_DEFAULT, type MoneyLineId, type MoneyLines } from "./money.js";
export {
  ABSENT_REASONS,
  REACH_TOOL_PLACEHOLDERS,
  reachToolKey,
  type AbsentReason,
} from "./situation.js";

const AREAS = [
  lines,
  offer,
  turn,
  research,
  voice,
  filing,
  files,
  jobs,
  edit,
  editor,
  images,
  deepResearch,
  canvas,
  history,
  collab,
  situation,
  host,
  confirm,
  receipt,
  turnbox,
  room,
  designCheck,
  money,
  figureCheck,
];

const ALL: readonly QwKey[] = AREAS.flatMap((a) => a.KEYS);

/** Every quick-win key's metadata, as content.ts lists it (node, slot and rule fields dropped). */
export const QUICKWIN_KEYS: readonly ContentKeyMeta[] = ALL.map(
  ({ node: _n, slot: _s, rule: _r, also: _a, knownFail: _f, entries, ...meta }) =>
    entries && !meta.placeholders ? { ...meta, placeholders: allEntryPlaceholders(entries) } : meta
);

/** The slots the quick wins add, each with the keys that name it (first key = the slot's main key). */
export const QUICKWIN_SLOTS: readonly (QwSlot & { keys: readonly string[] })[] = AREAS.flatMap(
  (a) => a.SLOTS
).map((s) => ({
  ...s,
  keys: [
    ...(s.existing ?? []),
    ...ALL.filter(
      (k) =>
        (k.node === s.node && k.slot === s.id) ||
        k.also?.some((o) => o.node === s.node && o.slot === s.id)
    ).map((k) => k.key),
  ],
}));

/** Rule keys' metadata: form, flags and the sample phrases the contract runs. */
export const QUICKWIN_RULES: Readonly<Record<string, RuleMeta>> = Object.fromEntries(
  ALL.filter((k) => k.rule).map((k) => [k.key, k.rule!])
);

/** Table keys: the placeholders each entry must keep (quick-win keys, and v1 keys that took a placeholder). */
export const QUICKWIN_ENTRIES: Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
> = {
  ...Object.fromEntries(ALL.filter((k) => k.entries).map((k) => [k.key, k.entries!])),
};

/** The node and slot each quick-win key fills. */
export const QUICKWIN_HOME: Readonly<Record<string, { node: string; slot: string }>> =
  Object.fromEntries(ALL.map((k) => [k.key, { node: k.node, slot: k.slot }]));

/** Quick-win keys whose default fails its own contract today, with why (meta.ts `knownFail`). */
export const QUICKWIN_KNOWN_FAILS: Readonly<Record<string, string>> = Object.fromEntries(
  ALL.filter((k) => k.knownFail).map((k) => [k.key, k.knownFail!])
);
