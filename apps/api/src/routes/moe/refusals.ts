/**
 * The plain words for a run request the server refuses before it starts. The web shows one line for each reason
 * (apps/web/lib/moe-error-messages.ts), so the server names the reason here instead of leaving it in the schema's issues.
 */
import { defineTable, fill } from "../../moe-content/store.js";

/** The limits the run request is checked against (orchestrator.ts uses the same numbers). */
export const RUN_LIMITS = {
  promptChars: 4000,
  filesPerPrompt: 5,
  imagesPerPrompt: 5,
} as const;

export type RefusalReason =
  | "too_many_files"
  | "too_many_images"
  | "prompt_too_long"
  | "image_too_large"
  | "image_type"
  | "other";

type Issue = { code: string; path: (string | number)[]; message?: string };

/** Which limit a rejected run request broke, from the schema's first issue. */
export function refusalReason(issues: Issue[]): RefusalReason {
  for (const i of issues) {
    const [field, , sub] = i.path;
    if (i.code === "too_big" && field === "prompt") return "prompt_too_long";
    if (i.code === "too_big" && field === "documentIds") return "too_many_files";
    if (i.code === "too_big" && field === "attachments")
      return sub === "dataBase64" ? "image_too_large" : "too_many_images";
    if (field === "attachments" && i.message === "unsupported_media_type") return "image_type";
  }
  return "other";
}

/**
 * The sentence for a second question while others run (content/quickwins: copy:gate.CONCURRENT_RUNS): one entry for
 * one question still running, one for several (`{{count}}`). Which one is code's.
 */
const concurrentRuns = defineTable("copy:gate.CONCURRENT_RUNS", {
  one: "Another of your questions is still running. Ask this one when it finishes.",
  many: "{{count}} of your questions are still running. Ask this one when one of them finishes.",
});

/** The sentence the server says for a second question while others run: how many, and what to do. */
export function concurrentRunsMessage(running: number): string {
  const t = concurrentRuns();
  return running <= 1 ? t.one : fill(t.many, { count: String(running) });
}
