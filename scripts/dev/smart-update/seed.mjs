#!/usr/bin/env node
/**
 * Creates the smart-update test simple.docs in a LOCAL workspace.
 *
 *   node scripts/dev/smart-update/seed.mjs --list
 *   node scripts/dev/smart-update/seed.mjs --workspace <workspace-uuid> [--only small,large,suggestions] [--reset]
 *   node scripts/dev/smart-update/seed.mjs --workspace <uuid> --check     (does everything, then rolls back)
 *
 * It writes the same two rows the app writes when someone creates a simple.doc
 * (POST /workspaces/:id/documents with format "simpledoc": a `documents` row and its `simple_docs`
 * row, in one transaction), except that the Yjs state is built from the fixture Markdown with the
 * same helper the agent edit route uses (applyMarkdownEdit "replace"), so every heading and table
 * gets a stable id exactly as it would after a Moe write.
 *
 * Idempotent: a document with the fixture's title already in the workspace is left alone and its id
 * printed. --reset soft-deletes those (deleted_at, the app's own trash flag) and creates fresh ones.
 * Prints document ids and nothing else. Never prints a connection string or a password.
 *
 * Safety: it connects with the local superuser URL from apps/api/.env (written by `pnpm local:db`)
 * and refuses to run unless that URL points at 127.0.0.1 / localhost and the database blitz_local.
 * Run it from the checkout the local app runs from, after building the simpledoc package, or point
 * it at that checkout's env file with --env <path>.
 */
import { fail, openLocalSql, describeError } from "./db.mjs";
import { TITLES, loadSimpledoc, loadWorkingDoc, parseArgs, readFixture } from "./lib.mjs";
import { generateLargeDoc } from "./large-doc.mjs";

const SIMPLEDOC_MIME = "application/vnd.simplesurface.simpledoc+json";
const args = parseArgs(process.argv.slice(2), ["list", "reset", "check"]);

const sql = openLocalSql(args.env);

async function listWorkspaces() {
  const rows = await sql`select id, name from workspaces order by created_at`;
  for (const w of rows) console.log(`${w.id}  ${w.name}`);
}

try {
  if (args.list) {
    await listWorkspaces();
    process.exit(0);
  }
  let workspaceId = args.workspace ?? process.env.SU_WORKSPACE;
  if (!workspaceId) {
    const rows = await sql`select id from workspaces`;
    if (rows.length !== 1) {
      fail("pass --workspace <uuid>. `--list` shows the workspaces here.");
    }
    workspaceId = rows[0].id;
  }
  const [ws] = await sql`select id, owner_id from workspaces where id = ${workspaceId}`;
  if (!ws) fail("no such workspace in the local database.");

  const simpledoc = await loadSimpledoc();
  const wanted = args.only ? args.only.split(",") : ["small", "large", "suggestions"];
  for (const w of wanted)
    if (!(w in TITLES)) fail(`--only takes small, large, suggestions (comma separated), got ${w}.`);

  const markdownOf = {
    small: () => loadWorkingDoc(),
    large: () => generateLargeDoc().markdown,
    suggestions: () => readFixture("suggestions-doc.md"),
  };

  /** One transaction: either every requested document is in place or nothing changed. */
  const results = [];
  const rolledBack = new Error("check complete");
  const pass = async (tx, again) => {
    for (const which of wanted) {
      const title = TITLES[which];
      const existing = await tx`
        select id from documents
        where workspace_id = ${workspaceId} and format = 'simpledoc' and title = ${title} and deleted_at is null`;
      if (existing.length > 0 && !args.reset) {
        results.push([
          which,
          existing[0].id,
          again ? "exists (second pass: idempotent)" : "exists",
        ]);
        continue;
      }
      for (const row of existing) {
        await tx`update documents set deleted_at = now() where id = ${row.id}`;
      }

      const state = simpledoc.applyMarkdownEdit(
        simpledoc.emptyStateUpdate(),
        "replace",
        markdownOf[which]()
      );
      const snapshot = simpledoc.deriveSnapshot(state);
      const [{ next }] = await tx`
        select coalesce(max(position) + 1, 0) as next from documents where workspace_id = ${workspaceId}`;
      const [doc] = await tx`
        insert into documents (workspace_id, title, format, mime_type, size_bytes, storage_path, file_id,
                               uploaded_by, position, version, updated_by)
        values (${workspaceId}, ${title}, 'simpledoc', ${SIMPLEDOC_MIME}, 0, null, null,
                ${ws.owner_id}, ${next}, 1, ${ws.owner_id})
        returning id`;
      await tx`
        insert into simple_docs (document_id, yjs_state, content_json, content_text, word_count, version, updated_by)
        values (${doc.id}, ${Buffer.from(state)}, ${tx.json(snapshot.json)}, ${snapshot.text},
                ${snapshot.wordCount}, 1, ${ws.owner_id})`;
      results.push([which, doc.id, args.check ? "would create" : "created"]);
    }
  };
  const work = async (tx) => {
    await pass(tx, false);
    if (args.check) {
      // Prove idempotency without keeping anything: run it again inside the same transaction.
      if (!args.reset) await pass(tx, true);
      throw rolledBack;
    }
  };

  try {
    await sql.begin(work);
  } catch (err) {
    if (err !== rolledBack) throw err;
  }
  for (const [which, id, what] of results) console.log(`${which}  ${id}  ${what}`);
  if (args.check) console.log("check: rolled back, nothing was saved.");
} catch (err) {
  // The postgres driver's errors can quote the statement; say what failed, not the details.
  fail(describeError(err));
} finally {
  await sql.end({ timeout: 2 });
}
