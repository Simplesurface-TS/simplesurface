/**
 * Unit tests for the shared hard-delete-sweep query helper.
 *
 * The helper is the single source of truth shared by the audited
 * human route (POST /admin/hard-delete-sweep) and the OIDC cron route
 * (POST /internal/hard-delete-sweep), so its dryRun-vs-real contract
 * is worth pinning with a stub DB (no live Postgres needed).
 *
 * Since D1 (2026-07-03) the real path also deletes each expired
 * document's GCS object BEFORE its row, and RETAINS a row whose object
 * delete fails hard so the next sweep retries it. These are covered by
 * injecting a stub `deleteObjectByPath`.
 */

import { describe, expect, it, vi } from "vitest";
import { runHardDeleteSweep } from "../hard-delete-sweep.js";
import type { SweepDeps } from "../hard-delete-sweep.js";
import type { Database } from "../../db/index.js";
import { fileVersions } from "../../db/schema.js";

type ExpiredRow = { id: string; workspaceId?: string; storagePath: string | null };
type VersionRow = { documentId: string; storagePath: string };

/**
 * Minimal Drizzle-shaped stub. `select().from().where()` resolves to
 * either the count (dryRun) or the expired rows (real run) — the helper
 * calls the same chain shape for both, distinguished by what the caller
 * requested; we return `selectResult`. `delete().where().returning()`
 * echoes back the ids the helper asked to delete so `deleted` reflects
 * exactly the deletable set.
 */
function makeDb(opts: {
  selectResult: Array<{ value: number }> | ExpiredRow[];
  /** What the file_versions read answers (LEG1); empty by default. */
  versions?: VersionRow[];
  /** Order of reads and the delete, to pin "versions read before the row delete". */
  log?: string[];
}): {
  db: Database;
  deletedWhereIds: string[][];
} {
  const deletedWhereIds: string[][] = [];
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: async () => {
          if (table === fileVersions) {
            opts.log?.push("read versions");
            return opts.versions ?? [];
          }
          return (opts.selectResult as ExpiredRow[]).map((r) =>
            "id" in r ? { workspaceId: "w1", ...r } : r
          );
        },
      }),
    }),
    delete: () => ({
      where: (_cond: unknown) => ({
        // The helper builds `inArray(documents.id, deletableRowIds)`; we
        // can't read the ids back out of the drizzle condition object, so
        // we return one {id} per row that was in the expired set minus
        // the ones the test marked as GCS-failures. Simpler: the helper
        // only calls delete when deletableRowIds is non-empty, and passes
        // them to returning via the DB — so we echo the deletable ids the
        // test wired through `_deletable`.
        returning: async () => {
          opts.log?.push("delete rows");
          return (db as unknown as { _deletable: string[] })._deletable.map((id) => ({ id }));
        },
      }),
    }),
  } as unknown as Database & { _deletable: string[] };
  (db as unknown as { _deletable: string[] })._deletable = [];
  return { db, deletedWhereIds };
}

describe("runHardDeleteSweep", () => {
  it("dryRun: reports wouldDelete from the count and deletes nothing", async () => {
    const { db } = makeDb({ selectResult: [{ value: 7 }] });
    const res = await runHardDeleteSweep(db, { dryRun: true, olderThanDays: 30 });
    expect(res).toEqual({ dryRun: true, olderThanDays: 30, wouldDelete: 7 });
  });

  it("real run: deletes each object BEFORE the row, then removes the rows", async () => {
    const rows: ExpiredRow[] = [
      { id: "a", storagePath: "workspaces/w1/a.docx" },
      { id: "b", storagePath: "workspaces/w1/b.docx" },
    ];
    const { db } = makeDb({ selectResult: rows });
    (db as unknown as { _deletable: string[] })._deletable = ["a", "b"];

    const deletedPaths: string[] = [];
    const deps: SweepDeps = {
      deleteObjectByPath: async (p: string) => {
        deletedPaths.push(p);
        return "deleted";
      },
    };

    const res = await runHardDeleteSweep(db, { dryRun: false, olderThanDays: 14 }, deps);
    expect(deletedPaths).toEqual(["workspaces/w1/a.docx", "workspaces/w1/b.docx"]);
    expect(res).toEqual({ dryRun: false, olderThanDays: 14, deleted: 2, retained: 0 });
  });

  it("deletes the bench's thumbnails beside each file, and retains the row when that fails", async () => {
    const rows: ExpiredRow[] = [
      { id: "a", storagePath: "workspaces/w1/a.pptx" },
      { id: "b", storagePath: "workspaces/w1/b.pptx" },
    ];
    const { db } = makeDb({ selectResult: rows });
    (db as unknown as { _deletable: string[] })._deletable = ["a"];
    const prefixes: string[] = [];
    const res = await runHardDeleteSweep(
      db,
      { dryRun: false, olderThanDays: 30 },
      {
        logger: { error: vi.fn() },
        deleteObjectByPath: async () => "deleted",
        deleteObjectsByPrefix: async (prefix: string) => {
          if (prefix.startsWith("workspaces/w1/b")) throw new Error("gcs down");
          prefixes.push(prefix);
        },
      }
    );
    expect(prefixes).toEqual([
      "workspaces/w1/a.pptx.thumbs/",
      "workspaces/w1/a.pptx.renders/",
      "workspaces/w1/file-versions/a/",
    ]);
    expect(res).toEqual({ dryRun: false, olderThanDays: 30, deleted: 1, retained: 1 });
  });

  // LEG1: every saved copy of an Office file goes with the file (Privacy Policy, section 5).
  it("deletes the saved copies' folder and the first upload outside it, reading the versions before the row delete", async () => {
    const folder = "workspaces/w1/file-versions/a/";
    const rows: ExpiredRow[] = [{ id: "a", storagePath: `${folder}200-Plan.docx` }];
    const log: string[] = [];
    const { db } = makeDb({
      selectResult: rows,
      log,
      versions: [
        { documentId: "a", storagePath: "workspaces/w1/a-original.docx" },
        { documentId: "a", storagePath: `${folder}100-Plan.docx` },
        { documentId: "a", storagePath: `${folder}200-Plan.docx` },
      ],
    });
    (db as unknown as { _deletable: string[] })._deletable = ["a"];
    const objects: string[] = [];
    const prefixes: string[] = [];
    const res = await runHardDeleteSweep(
      db,
      { dryRun: false, olderThanDays: 30 },
      {
        deleteObjectByPath: async (p: string) => {
          objects.push(p);
          log.push(`object ${p}`);
          return "deleted";
        },
        deleteObjectsByPrefix: async (prefix: string) => {
          prefixes.push(prefix);
          log.push(`prefix ${prefix}`);
        },
      }
    );
    // The original upload sits outside the folder: deleted on its own, with its thumbnails and score renders.
    expect(objects).toEqual(["workspaces/w1/a-original.docx"]);
    expect(prefixes).toEqual([
      "workspaces/w1/a-original.docx.thumbs/",
      "workspaces/w1/a-original.docx.renders/",
      folder,
    ]);
    expect(log[0]).toBe("read versions");
    expect(log.at(-1)).toBe("delete rows");
    expect(res).toEqual({ dryRun: false, olderThanDays: 30, deleted: 1, retained: 0 });
  });

  it("a path shared by the file and a saved copy is deleted once, and one already gone is not an error", async () => {
    const rows: ExpiredRow[] = [{ id: "a", storagePath: "workspaces/w1/a.xlsx" }];
    const { db } = makeDb({
      selectResult: rows,
      // The current storage_path is also version 1's path.
      versions: [{ documentId: "a", storagePath: "workspaces/w1/a.xlsx" }],
    });
    (db as unknown as { _deletable: string[] })._deletable = ["a"];
    const deleteObjectByPath = vi.fn(async () => "not_found" as const);
    const res = await runHardDeleteSweep(
      db,
      { dryRun: false, olderThanDays: 30 },
      { deleteObjectByPath, deleteObjectsByPrefix: async () => undefined }
    );
    expect(deleteObjectByPath).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ dryRun: false, olderThanDays: 30, deleted: 1, retained: 0 });
  });

  it("RETAINS a row whose object delete fails hard (skips it for retry)", async () => {
    const rows: ExpiredRow[] = [
      { id: "a", storagePath: "workspaces/w1/a.docx" }, // ok → deleted
      { id: "b", storagePath: "workspaces/w1/b.docx" }, // fails → retained
    ];
    const { db } = makeDb({ selectResult: rows });
    // Only "a" is deletable; "b" is retained.
    (db as unknown as { _deletable: string[] })._deletable = ["a"];

    const logger = { error: vi.fn() };
    const deps: SweepDeps = {
      logger,
      deleteObjectByPath: async (p: string) => {
        if (p === "workspaces/w1/b.docx") throw new Error("gcs down");
        return "deleted";
      },
    };

    const res = await runHardDeleteSweep(db, { dryRun: false, olderThanDays: 30 }, deps);
    expect(res).toEqual({ dryRun: false, olderThanDays: 30, deleted: 1, retained: 1 });
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it("deletes a row with a null storage_path without calling GCS", async () => {
    const rows: ExpiredRow[] = [
      { id: "a", storagePath: null }, // blank doc, never uploaded
    ];
    const { db } = makeDb({ selectResult: rows });
    (db as unknown as { _deletable: string[] })._deletable = ["a"];

    const deleteObjectByPath = vi.fn(async () => "deleted" as const);
    const res = await runHardDeleteSweep(
      db,
      { dryRun: false, olderThanDays: 30 },
      { deleteObjectByPath }
    );
    expect(deleteObjectByPath).not.toHaveBeenCalled();
    expect(res).toEqual({ dryRun: false, olderThanDays: 30, deleted: 1, retained: 0 });
  });

  it("real run on a caught-up DB is idempotent (deleted: 0, retained: 0)", async () => {
    const { db } = makeDb({ selectResult: [] as ExpiredRow[] });
    const deleteObjectByPath = vi.fn(async () => "deleted" as const);
    const res = await runHardDeleteSweep(
      db,
      { dryRun: false, olderThanDays: 30 },
      { deleteObjectByPath }
    );
    expect(deleteObjectByPath).not.toHaveBeenCalled();
    expect(res).toEqual({ dryRun: false, olderThanDays: 30, deleted: 0, retained: 0 });
  });
});
