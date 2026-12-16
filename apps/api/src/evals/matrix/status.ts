/**
 * `matrix:status` — a free, no-cost coverage report over the behavioral
 * matrix (CELLS in cells.ts). Prints a grouped table of covered / red / todo
 * cells so a non-technical admin can see, at a glance, which contract
 * guarantees have a LOCK test and which are still open. No API calls, no DB,
 * no model — pure metadata. Exit 0 always (informational).
 *
 * Run: pnpm --filter @simplesurface/api matrix:status
 */
import { CELLS, type CellStatus, type MatrixCell } from "./cells.js";

const ORDER: CellStatus[] = ["covered", "red", "todo"];
const LABEL: Record<CellStatus, string> = {
  covered: "COVERED (asserts target behavior)",
  red: "RED (pins current bug; a fix chunk inverts it)",
  todo: "TODO (no lock test yet)",
};

function line(c: MatrixCell): string {
  const flag = c.priority ? "★" : " ";
  const test = c.testFile ? `  → ${c.testFile}` : "";
  const codes =
    c.toolExitCodes && c.toolExitCodes.length > 0
      ? `\n      covers exit code(s): ${c.toolExitCodes.join(", ")}`
      : "";
  return `  ${flag} ${c.id.padEnd(34)} ${c.contractRef}${test}${codes}`;
}

function main(): void {
  const byStatus = new Map<CellStatus, MatrixCell[]>();
  for (const c of CELLS) {
    const arr = byStatus.get(c.status) ?? [];
    arr.push(c);
    byStatus.set(c.status, arr);
  }

  console.log("\nMoe behavioral matrix — coverage status");
  console.log("(★ = priority cell: a failure mode or the multi-turn state)\n");

  for (const status of ORDER) {
    const cells = byStatus.get(status) ?? [];
    console.log(`${LABEL[status]} — ${cells.length}`);
    for (const c of cells.sort((a, b) => a.id.localeCompare(b.id))) console.log(line(c));
    console.log("");
  }

  const covered = (byStatus.get("covered") ?? []).length;
  const red = (byStatus.get("red") ?? []).length;
  const todo = (byStatus.get("todo") ?? []).length;
  const priorityOpen = CELLS.filter((c) => c.priority && c.status === "todo").length;
  console.log(`Totals: ${CELLS.length} cells — ${covered} covered, ${red} red, ${todo} todo`);
  console.log(`Priority cells still without a lock test: ${priorityOpen}\n`);
}

main();
