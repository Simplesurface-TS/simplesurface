// calls.jsonl (PROBE-0-BRIEF-2026-09-24.md §7 "P9. Outputs", §6 CallLog, §12 step 3).
// One CallLogEntry per paid call, appended as it happens. Kept in memory always; also appended
// to a JSONL file when a file path is given (run.ts, step 9, will pass the real run folder's
// calls.jsonl path -- this step just needs the append-and-keep-a-copy mechanics to exist and be
// testable without touching disk).
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { CallLogEntry } from "./types.js";

export class CallLog {
  private readonly filePath: string | null;
  private readonly _entries: CallLogEntry[] = [];
  private readonly onAppend?: (c: CallLogEntry) => void;

  /** `onAppend` (run.ts's sink seam, §2.5 item 2): called with every entry right after it is
   *  appended, so a caller watching a live run sees the same calls in the same order calls.jsonl
   *  gets them. Optional and additive -- with none given, behaviour is exactly as before. */
  constructor(filePath: string | null = null, onAppend?: (c: CallLogEntry) => void) {
    this.filePath = filePath;
    this.onAppend = onAppend;
    if (filePath) {
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, ""); // fresh file for this run; append() grows it line by line
    }
  }

  append(entry: CallLogEntry): void {
    this._entries.push(entry);
    if (this.filePath) appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`);
    this.onAppend?.(entry);
  }

  get entries(): readonly CallLogEntry[] {
    return this._entries;
  }

  /** True when every mode field is the run's own mode -- guards against a live call slipping
   *  into a dry run's log or vice versa (done-criterion §13.1: "Every calls.jsonl line says
   *  mode:dry"). */
  allEntriesAreMode(mode: "dry" | "live"): boolean {
    return this._entries.every((e) => e.mode === mode);
  }
}
