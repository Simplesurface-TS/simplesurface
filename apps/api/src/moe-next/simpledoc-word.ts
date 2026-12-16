/**
 * The product's word is "simpledoc"; Moe never calls it a report (walk 11 Nov: a progress line said "report"). A line
 * the analyst reads that names "the report" (or your, this, a, new, our report) means the simpledoc: a qualified report
 * ("the quarterly report", "Atlas Copco's annual report") is a source, and passes. A line is let through too when what
 * it was given says "report" (the question, the round's actions, the pages it reads, a file's name). Code checks it;
 * the model is never trusted to. Used on the voice's progress lines (voice.ts) and the filing lead's nudge
 * (update/engine.ts).
 */
const THE_REPORT = /\b(?:the|your|this|a|new|our)\s+reports?\b/i;
const REPORT_WORD = /\breports?\b/i;

export const callsItAReport = (line: string, given: string): boolean =>
  THE_REPORT.test(line) && !REPORT_WORD.test(given);
