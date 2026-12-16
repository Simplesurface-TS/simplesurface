/**
 * R1 (29 Oct 2026): a silent model host costs seconds, not minutes. How long a research round waits for a host to
 * start answering before the next host is asked, and the strip's line when that happened.
 *
 * The defaults are apps/api's (moe-next/run.ts): an empty store gives the same turn.
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const RUN = "apps/api/src/moe-next/run.ts";

export const SLOTS: readonly QwSlot[] = [
  {
    node: "turn.research",
    id: "config:host-wait",
    kind: "config",
    label: "How long a research round waits on a silent host",
    path: RUN,
    anchor: "setting:llm.first_byte_round_ms",
  },
  {
    node: "turn.research",
    id: "copy:host-slow",
    kind: "copy",
    label: "The line when the model service was slow",
    path: RUN,
    anchor: "copy:run.HOST_SLOW_LINE",
  },
];

export const KEYS: readonly QwKey[] = [
  at("turn.research", "config:host-wait").num(
    "llm.first_byte_round_ms",
    "How long a research round's host may stay silent before the next host is asked (ms; the last host gets the full wait)",
    10_000,
    240_000,
    5_000
  ),
  at("turn.research", "copy:host-slow").copy(
    "run.HOST_SLOW_LINE",
    "The model service was slow and Moe switched to its backup"
  ),
];
