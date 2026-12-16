// A report's rows in Postgres (migration 0113): the ReportStore report-run.ts writes through, and
// the one-call runner execute.ts uses for a report run.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { reports, reportSections, type ReportSectionState } from "../db/schema.js";
import { loadOutlineById, parseOutline, type Outline } from "../free-form/outline.js";
import type { LoopClient } from "../free-form/section.js";
import type { FreeFormOutcome } from "./free-form.js";
import { runReport, type ReportResults, type ReportSink, type ReportStore } from "./report-run.js";
import { settleReport } from "./report-settle.js";

export function dbReportStore(db: Database): ReportStore {
  return {
    async sections(reportId) {
      const rows = await db
        .select({
          sectionId: reportSections.sectionId,
          title: reportSections.title,
          ordinal: reportSections.ordinal,
          state: reportSections.state,
        })
        .from(reportSections)
        .where(eq(reportSections.reportId, reportId))
        .orderBy(asc(reportSections.ordinal));
      return rows.map((r) => ({ ...r, state: r.state as ReportSectionState }));
    },

    async mark(reportId, sectionIds, state, at) {
      if (sectionIds.length === 0) return;
      await db
        .update(reportSections)
        .set(
          state === "looking"
            ? { state, startedAt: at, finishedAt: null, error: null }
            : { state, error: null }
        )
        .where(
          and(eq(reportSections.reportId, reportId), inArray(reportSections.sectionId, sectionIds))
        );
    },

    async save(reportId, sectionId, outcome) {
      await db
        .update(reportSections)
        .set({
          state: outcome.state,
          ...(outcome.result ? { result: outcome.result } : {}),
          error: outcome.state === "done" ? null : (outcome.error ?? null),
          usd: sql`${reportSections.usd} + ${outcome.addUsd.toFixed(4)}::numeric`,
          finishedAt: outcome.state === "waiting" ? null : outcome.at,
        })
        .where(and(eq(reportSections.reportId, reportId), eq(reportSections.sectionId, sectionId)));
      await db.update(reports).set({ updatedAt: outcome.at }).where(eq(reports.id, reportId));
    },

    settle: (reportId) => settleReport(db, reportId),
  };
}

/** The report run for an engine_runs row with a report_id: its outline, its rows, its sections. */
export async function runReportFromDb(
  db: Database,
  input: {
    reportId: string;
    sink: ReportSink;
    loop: LoopClient;
    runDir: string;
    capUsd: number;
    mode: "dry" | "live";
  }
): Promise<FreeFormOutcome<ReportResults>> {
  const [report] = await db
    .select({ outlineId: reports.outlineId, outline: reports.outline })
    .from(reports)
    .where(eq(reports.id, input.reportId))
    .limit(1);
  if (!report) throw new Error(`report ${input.reportId} not found`);
  return runReport({
    ...input,
    outline: outlineOfReport(report),
    store: dbReportStore(db),
  });
}

/** A report's outline: the one frozen on its row when it was started from a draft (migration
 *  0114), else its outline file. */
export function outlineOfReport(report: { outlineId: string; outline: unknown }): Outline {
  return report.outline
    ? parseOutline(report.outline, `report outline '${report.outlineId}'`)
    : loadOutlineById(report.outlineId);
}
