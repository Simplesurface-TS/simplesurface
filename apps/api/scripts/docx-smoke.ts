/**
 * pnpm --filter @simplesurface/api exec tsx scripts/docx-smoke.ts
 *
 * Makes a Word file from the writer fixture (plus a bar, a line and a pie chart) and, when LibreOffice is installed
 * (`soffice` on the PATH), converts it to PDF as a check that a second reader opens it. Prints where the files are.
 * Without LibreOffice it only writes the .docx. Nothing is installed or uploaded.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeDocx } from "../src/moe-next/writers/docx.js";

const fixture = readFileSync(
  fileURLToPath(new URL("../src/moe-next/writers/__tests__/fixtures/report.md", import.meta.url)),
  "utf8"
);
const chart = (kind: string) =>
  [
    `<!-- ss {"tid":"t-${kind}"} -->`,
    "",
    "| Year | Revenue ($M) | Profit ($M) |",
    "| ---- | ------------ | ----------- |",
    "| 2023 | 120 | 12 |",
    "| 2024 | 150 | 18 |",
    "| 2025 | 210 | 31 |",
    "",
    "```chart",
    JSON.stringify({
      cid: `c-${kind}`,
      tableId: `t-${kind}`,
      kind,
      title: `Revenue (${kind})`,
      labelCol: 0,
      valueCols: [1, 2],
    }),
    "```",
    "",
  ].join("\n");
const markdown = fixture.replace(
  "## Sources",
  `## Charts\n\n${["bar", "line", "pie"].map(chart).join("\n")}\n## Sources`
);

const out = path.join(tmpdir(), "docx-smoke");
mkdirSync(out, { recursive: true });
const made = await writeDocx({ title: "Smoke test report", markdown });
if (!made.ok) {
  console.error(made.reason);
  process.exit(1);
}
const file = path.join(out, made.fileName);
writeFileSync(file, made.bytes);
console.log(`Wrote ${file} (${made.bytes.length} bytes)${made.note ? ` - ${made.note}` : ""}`);

const probe = spawnSync("soffice", ["--version"], { encoding: "utf8" });
if (probe.error || probe.status !== 0) {
  console.log("LibreOffice (soffice) is not on the PATH: skipped the PDF check.");
} else {
  const run = spawnSync("soffice", ["--headless", "--convert-to", "pdf", "--outdir", out, file], {
    encoding: "utf8",
  });
  if (run.status !== 0) {
    console.error(run.stderr || run.stdout);
    process.exit(1);
  }
  console.log(`LibreOffice opened it and wrote ${file.replace(/\.docx$/, ".pdf")}`);
}
