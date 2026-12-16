// Uploads a finished run's folder to GCS as the replay corpus (STAGING-LIVE-RUNS-SCOPE-2026-09-25
// §2.5 "Page text": "Round 3 uploads it to gs://$GCS_BUCKET_NAME/engine-runs/<runId>/ as the
// replay corpus"; §3 Round 3 item a). Called once at the end of execute.ts's own finally block,
// after outputs.ts has already written results.json/scorecard.json/events.jsonl/etc to `runDir`
// (run.ts's try/finally guarantees this even when a stage throws) and before that directory is
// removed. An upload failure is logged here, never fatal -- the engine_runs row's status,
// results and scorecard are already the real, complete outcome regardless of whether its bytes
// also made it to GCS.
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

export type UploadFileFn = (bucketName: string, destPath: string, buffer: Buffer) => Promise<void>;

export type UploadRunArtifactsDeps = {
  bucketName?: string;
  /** Injectable for tests. The real path lazy-imports @google-cloud/storage, same convention as
   *  lib/image-storage.ts's uploadImageBytesToGCS -- a dev/test process without GCS configured
   *  never pays the require cost. */
  uploadFile?: UploadFileFn;
};

async function defaultUploadFile(
  bucketName: string,
  destPath: string,
  buffer: Buffer
): Promise<void> {
  const { Storage } = await import("@google-cloud/storage");
  const storage = new Storage();
  await storage.bucket(bucketName).file(destPath).save(buffer, { resumable: false });
}

/**
 * Uploads every file under `runDir`, preserving its relative layout, to
 * gs://<bucket>/engine-runs/<runId>/<relative path>. Returns the gs:// URI (the run's own
 * `artifacts_uri`) on success, or null -- after logging, never throwing -- when no bucket is
 * configured or the upload fails for any reason. Callers must treat a null return as "nothing to
 * record", not as a reason to fail the run.
 */
export async function uploadRunArtifacts(
  runDir: string,
  runId: string,
  deps: UploadRunArtifactsDeps = {}
): Promise<string | null> {
  const bucketName = deps.bucketName ?? process.env.GCS_BUCKET_NAME;
  if (!bucketName) return null; // local/test without GCS configured.

  const uploadFile = deps.uploadFile ?? defaultUploadFile;
  const prefix = `engine-runs/${runId}/`;
  try {
    const entries = await readdir(runDir, { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const absPath = join(entry.parentPath, entry.name);
      const relPath = relative(runDir, absPath).split(sep).join("/"); // GCS object names use "/"
      const buffer = await readFile(absPath);
      await uploadFile(bucketName, `${prefix}${relPath}`, buffer);
    }
    return `gs://${bucketName}/${prefix}`;
  } catch (err) {
    console.error(
      `[engine-runs] run ${runId}: failed to upload artifacts to GCS:`,
      err instanceof Error ? err.message : err
    );
    return null;
  }
}
