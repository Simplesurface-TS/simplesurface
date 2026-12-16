// Settling a report once its run is over (migration 0113): what is not done is stopped, and the
// report is done or incomplete. report-run.ts settles at the end of every run; reapStaleRuns
// (reap.ts) settles a report whose run died without doing so (a killed job, a queued run cancelled
// or reaped). Kept apart from report-store.ts so reap.ts can import it without the engine.
import { and, eq, inArray, notExists } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { engineRuns, reports, reportSections, type ReportStatus } from "../db/schema.js";

/** Any section still waiting or looking becomes stopped; the report becomes done when every
 *  section is done, else incomplete. Only for a report with no run in flight. */
export async function settleReport(db: Database, reportId: string): Promise<ReportStatus> {
  await db
    .update(reportSections)
    .set({ state: "stopped" })
    .where(
      and(
        eq(reportSections.reportId, reportId),
        inArray(reportSections.state, ["waiting", "looking"])
      )
    );
  const rows = await db
    .select({ state: reportSections.state })
    .from(reportSections)
    .where(eq(reportSections.reportId, reportId));
  const status: ReportStatus =
    rows.length > 0 && rows.every((r) => r.state === "done") ? "done" : "incomplete";
  await db.update(reports).set({ status, updatedAt: new Date() }).where(eq(reports.id, reportId));
  return status;
}

/** Settles every report still marked running whose runs have all ended: a job killed mid-run, a
 *  queued run cancelled or reaped. reapStaleRuns calls this after reaping. */
export async function settleOrphanReports(db: Database): Promise<number> {
  const orphans = await db
    .select({ id: reports.id })
    .from(reports)
    .where(
      and(
        eq(reports.status, "running"),
        notExists(
          db
            .select({ id: engineRuns.id })
            .from(engineRuns)
            .where(
              and(
                eq(engineRuns.reportId, reports.id),
                inArray(engineRuns.status, ["queued", "running"])
              )
            )
        )
      )
    );
  for (const r of orphans) await settleReport(db, r.id);
  return orphans.length;
}
