/**
 * A rewound message (moe_messages.hidden_at, migration 0122) must never come back into the chat through a reader that
 * forgot it. Every file that reads moe_messages is named here: either it skips hidden rows, or it is one of the few
 * that read every row on purpose. A new reader fails this test until it is added to one list or the other.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

/** Readers of the chat as the analyst sees it: each skips hidden rows. */
const SKIPS_HIDDEN = [
  "lib/fork-run.ts",
  "lib/rewind-run.ts",
  "lib/workspace-template-clone.ts",
  // The bench's LLM grader reads the conversation as the analyst saw it (golden conversations' judge rows).
  "evals/bench/judge.ts",
  // The content-store eval replays a bench chat as the analyst saw it, so rolled-back messages are not replayed.
  "moe-content/evals.ts",
  // A turn's stored ledger (H2): what an earlier turn did, read back for the retry and the screens that show it.
  "moe-next/history-did.ts",
  // H6: Check a run's "What Moe did" reads the turn's answer (its ledger, receipt and words) beside its box.
  "evals/bench/turn-box-read.ts",
  // Money M1: the reaper's done line for a turn a crash cut off, on that turn's question and answer row.
  "lib/ended-turn.ts",
  // F1 rule: the strip's usual time, from the analyst's recent answered turns still in their chats.
  "lib/turn-timing.ts",
  "routes/moe/persistence.ts",
  "routes/moe/suggestions-store.ts",
  "routes/moe/update-store.ts",
  "routes/workspaces/moe-runs.ts",
  // cm-fb: "Something wrong?" attaches an answer the analyst can see.
  "routes/comms/feedback.ts",
];
/**
 * Readers that see every row on purpose: the admin and bench views (the turn as it ran). The sequence allocators in
 * persistence.ts also count every row (a new message must land above hidden ones); that file's chat readers skip them.
 * evals/bench/load.ts grades the turn as it ran (its filings count after a roll back), but what the chat shows (its
 * text, its file cards) leaves hidden rows out.
 * routes/moe/edit-outcome.ts asks only whether an edit_file call row exists (a rewound edit still takes its outcome);
 * nothing it reads goes back into the chat.
 */
const READS_EVERY_ROW = [
  // Founder alerts count questions asked (never their text): a question later rewound was still asked, as the admin
  // overview counts it.
  "lib/founder-alerts.ts",
  "routes/admin/moe-runs.ts",
  "evals/bench/load.ts",
  "routes/moe/edit-outcome.ts",
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return name === "__tests__" || name === "node_modules" ? [] : files(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });
}

describe("readers of moe_messages", () => {
  const readers = files(SRC)
    .filter((f) => /from\(moeMessages\)|FROM moe_messages/.test(readFileSync(f, "utf8")))
    .map((f) => relative(SRC, f).split(sep).join("/"))
    .sort();

  it("are all known", () => {
    expect(readers).toEqual([...SKIPS_HIDDEN, ...READS_EVERY_ROW].sort());
  });

  it("the grader leaves hidden rows out of what the chat shows", () => {
    expect(readFileSync(join(SRC, "evals/bench/load.ts"), "utf8")).toMatch(/hiddenAt/);
  });

  it("skip hidden rows where the chat is read", () => {
    for (const f of SKIPS_HIDDEN) {
      const text = readFileSync(join(SRC, f), "utf8");
      expect(/hiddenAt|hidden_at|visibleMessage/.test(text), f).toBe(true);
    }
  });
});
