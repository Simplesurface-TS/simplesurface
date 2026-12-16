// replies.jsonl (2026-09-24 reply-room fix, batch 2; types.ts's ReplyLogEntry has the full
// rationale). One ReplyLogEntry per raw model reply, appended as it happens -- the same
// append-and-keep-a-copy mechanics as calllog.ts's CallLog, kept as its own small class rather
// than folded into CallLog so a caller that only wants calls.jsonl (most of run.ts's own exa_*
// call sites) never has to thread a reply log it will never write to.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ReplyLogEntry } from "./types.js";

export class ReplyLog {
  private readonly filePath: string | null;
  private readonly _entries: ReplyLogEntry[] = [];

  constructor(filePath: string | null = null) {
    this.filePath = filePath;
    if (filePath) {
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, ""); // fresh file for this run; append() grows it line by line
    }
  }

  append(entry: ReplyLogEntry): void {
    this._entries.push(entry);
    if (this.filePath) appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`);
  }

  get entries(): readonly ReplyLogEntry[] {
    return this._entries;
  }
}
