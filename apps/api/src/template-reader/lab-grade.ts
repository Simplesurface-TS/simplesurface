/**
 * Lab-only: grade a job's early planned slides against SlotMapping.classic (skeleton primary, block partial).
 */

import type { SlotMapping } from "./types.js";

export type LabPlannedRow = {
  skeleton: string;
  blocks: string[];
  headline?: string;
  message?: string;
};

export type GradeRow = {
  slide: number;
  title?: string;
  planned: { skeleton: string; blocks: string[] };
  expected: { skeleton?: string; blocks?: string[] };
  grade: "met" | "partly" | "not";
  note: string;
};

function cleanTitle(title: string): string {
  return title.replace(/^\d+\s*[·.:—–-]\s*/, "").trim() || title.trim();
}

function isCoverSlot(slot: SlotMapping | undefined, title: string): boolean {
  if (/^cover$/i.test(title.trim())) return true;
  if (!slot) return false;
  if (/\brole\s*:\s*cover\b/i.test(slot.classic.note)) return true;
  if (slot.n === 1 && /cover\/title|cover\/title treated|cover slide/i.test(slot.classic.note))
    return true;
  return false;
}

/** After-cover slots in order (same cover skip as seed-outline). */
export function contentSlots(slots: SlotMapping[]): SlotMapping[] {
  return slots.filter((s) => !isCoverSlot(s, cleanTitle(s.title)));
}

export function gradePlannedVsSlots(planned: LabPlannedRow[], slots: SlotMapping[]): GradeRow[] {
  const expected = contentSlots(slots);
  const n = Math.max(planned.length, expected.length);
  const rows: GradeRow[] = [];
  for (let i = 0; i < n; i++) {
    const p = planned[i];
    const e = expected[i];
    const slide = i + 2;
    if (!p && e) {
      rows.push({
        slide,
        title: e.title,
        planned: { skeleton: "", blocks: [] },
        expected: { skeleton: e.classic.skeleton, blocks: e.classic.blocks },
        grade: "not",
        note: "no planned slide",
      });
      continue;
    }
    if (p && !e) {
      rows.push({
        slide,
        planned: { skeleton: p.skeleton, blocks: p.blocks },
        expected: {},
        grade: "not",
        note: "no template slot",
      });
      continue;
    }
    if (!p || !e) continue;
    const wantSk = (e.classic.skeleton ?? "").trim().toLowerCase();
    const gotSk = (p.skeleton ?? "").trim().toLowerCase();
    const wantBlocks = (e.classic.blocks ?? []).map((b) =>
      b
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_")
    );
    const gotBlocks = (p.blocks ?? []).map((b) =>
      b
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_")
    );
    const skOk = !wantSk || wantSk === gotSk;
    const blockOk =
      !wantBlocks.length ||
      wantBlocks.some((w) => gotBlocks.includes(w)) ||
      (gotBlocks[0] != null && wantBlocks.includes(gotBlocks[0]!));
    let grade: GradeRow["grade"];
    let note: string;
    if (skOk && blockOk) {
      grade = "met";
      note = "skeleton and block match";
    } else if (skOk) {
      grade = "partly";
      note = `skeleton ok; block ${gotBlocks[0] ?? "—"} vs ${wantBlocks[0] ?? "—"}`;
    } else {
      grade = "not";
      note = `skeleton ${gotSk || "—"} vs ${wantSk || "—"}`;
    }
    rows.push({
      slide,
      title: e.title,
      planned: { skeleton: p.skeleton, blocks: p.blocks },
      expected: { skeleton: e.classic.skeleton, blocks: e.classic.blocks },
      grade,
      note,
    });
  }
  return rows;
}
