"use client";

/**
 * The opening line of a new Moe chat (release #73, contract §2 "Idle, new thread"): one line in Moe's voice, written
 * by code (no model call, no cost), naming the workspace's files: "Three files here: A, B, C. Ask about them, or
 * anything." No starter chips: the analyst starts. Replaces the old welcome line, its starter chips, the
 * "Pick up where you left off" link and the History link (History stays a tab of the Moe panel).
 */

import type { ReactNode } from "react";
import { MoeIcon } from "@/components/icons/moe-icon";

const NUMBER_WORDS = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
];
/** Names said out loud; more than this and the line says how many and names the first few. */
const MAX_NAMED = 3;

/** The list ends a sentence: a full stop is added unless the last name already ends in one (or ? or !). */
const stop = (list: string): string => (/[.?!]$/.test(list) ? list : `${list}.`);

export function openingLine(fileNames: readonly string[]): string {
  const names = fileNames.map((n) => n.trim()).filter(Boolean);
  if (names.length === 0) return "No files here yet. Ask me anything.";
  if (names.length === 1) return `One file here: ${stop(names[0]!)} Ask about it, or anything.`;
  const count = NUMBER_WORDS[names.length] ?? String(names.length);
  if (names.length <= MAX_NAMED) {
    return `${count} files here: ${stop(names.join(", "))} Ask about them, or anything.`;
  }
  return `${count} files here, among them ${stop(names.slice(0, MAX_NAMED).join(", "))} Ask about them, or anything.`;
}

export function MoeOpeningLine({
  fileNames,
  name = "Moe",
  icon,
}: {
  fileNames: readonly string[];
  /** The agent's name on the byline (a custom agent's, when one is active). */
  name?: string;
  icon?: ReactNode;
}) {
  return (
    <div data-testid="moe-opening" className="min-w-0 text-[13px] leading-relaxed text-ink-dark">
      <div className="mb-1 flex items-center gap-1 text-[11px] font-medium text-accent-amber-dark">
        {icon ?? <MoeIcon size={10} className="text-accent-amber" />}
        {name}
      </div>
      <p data-testid="moe-opening-line">{openingLine(fileNames)}</p>
    </div>
  );
}
