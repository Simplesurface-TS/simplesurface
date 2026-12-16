/**
 * The ask a charge belongs to (money M2): one question, one filing, one file or workflow job, one set of suggestions
 * (its own charge key, `suggest:…`), one batch of canvas summaries. Every metered event carries it as `metadata.ask`,
 * and the owner's spend table counts asks by it (payer.ts workspaceSpendThisMonth), so a question settled in three
 * ledger rows (the answer, the voice's re-flow, the correction round) is one ask. Work a question asked for is that
 * question's ask too (walk 11 Nov: one Billing row per question): a filing Moe makes in the turn
 * (routes/moe/put-in-report.ts) and the workspace's suggestions made just after its answer (routes/moe/suggestions.ts
 * questionAskOf).
 *
 * An explicit field, never a parse of the idempotency key: those keys differ per path, and a parse would break
 * silently on the next new one. The prefix also names the kind of work, so Billing's Recent list can label a row.
 */

/** One chat turn: every charge of the question asked at this sequence number (a retry of it is the same ask). */
export const turnAsk = (runId: string, turnSequenceNum: number): string =>
  `${runId}:turn-${turnSequenceNum}`;

/** One "Add to simpledoc", with every step of it. */
export const filingAsk = (threadId: string, filingId: string): string =>
  `${threadId}:filing:${filingId}`;

/** One file job, its outcome line included. */
export const fileJobAsk = (jobId: string): string => `file-job:${jobId}`;

/** One workflow job, every session of it. */
export const workflowJobAsk = (jobId: string): string => `workflow-job:${jobId}`;

/** One batch of canvas block summaries (a canvas save, or one summary read when it was missing). */
export const summariesAsk = (batchId: string): string => `canvas-summaries:${batchId}`;

/** What kind of work an ask is (money M3: the label Billing's Recent list shows beside a charge). Null when unknown. */
export function askKind(
  ask: string | null | undefined
): "answer" | "filing" | "file" | "workflow" | "suggestions" | "summaries" | null {
  if (!ask) return null;
  if (ask.startsWith("file-job:")) return "file";
  if (ask.startsWith("workflow-job:")) return "workflow";
  if (ask.startsWith("suggest:")) return "suggestions";
  if (ask.startsWith("canvas-summaries:")) return "summaries";
  if (ask.includes(":filing:")) return "filing";
  if (/:turn-\d+$/.test(ask)) return "answer";
  return null;
}
