/**
 * What the editor did with Moe's edit (POST /moe/edit/outcome) on a real database (CI Postgres): the outcome is stored on
 * the edit_file call's message and the first one is kept (a retry changes nothing); an outcome for someone else's run, a
 * call that is not an edit_file call, or a made-up outcome is refused.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import {
  registerEditOutcomeRoute,
  appendEditSent,
  dropUnsentCopy,
  keepCopyBeforeEdit,
} from "../edit-outcome.js";
import { loadRunMessages } from "../persistence.js";
import { earlierEdits } from "../../../moe-next/edit-file.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Moe edit outcome route", () => {
  const orgId = "00000000-0000-0000-0000-0000000008a1";
  const userId = "00000000-0000-0000-0000-0000000008a2";
  const otherId = "00000000-0000-0000-0000-0000000008a3";
  const clerkOrgId = "clerk_8a1";
  const clerkUserId = "clerk_u_8a2";
  const wsId = "00000000-0000-0000-0000-0000000008a4";
  const runId = "00000000-0000-0000-0000-0000000008a5";
  const docId = "00000000-0000-0000-0000-0000000008a6";
  const headers = { "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId };
  const others = { "x-test-user-id": otherId, "x-test-clerk-org-id": clerkOrgId };
  const CALL = "edit-file-r1-1";
  const refused = { status: "refused", count: 0, reasons: ["changed"] };

  let harness: Harness;
  const post = (payload: unknown, as: Record<string, string> = headers) =>
    harness.fastify.inject({
      method: "POST",
      url: "/moe/edit/outcome",
      headers: as,
      payload: payload as never,
    });
  const calls = async () =>
    (await loadRunMessages(harness.fastify.db, { userId, orgId }, runId)).flatMap((m) =>
      m.toolCalls.filter((t) => t.name === "edit_file")
    );

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      routes: (fastify) => registerEditOutcomeRoute(fastify),
    });
    const m = harness.migratorClient!;
    await m`INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 8A', true)
            ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`INSERT INTO users (id, email, name, clerk_user_id) VALUES
              (${userId}, 'u8a2@rls.test', 'U 8A2', ${clerkUserId}),
              (${otherId}, 'u8a3@rls.test', 'U 8A3', 'clerk_u_8a3')
            ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'WS 8A', ${userId}, ${orgId})
            ON CONFLICT (id) DO NOTHING`;
    // The other user is an editor in the same workspace: still not the owner of this run.
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
              (${wsId}, ${userId}, 'owner'), (${wsId}, ${otherId}, 'editor')
            ON CONFLICT DO NOTHING`;
    await m`INSERT INTO moe_runs (id, workspace_id, user_id, title, status)
            VALUES (${runId}, ${wsId}, ${userId}, 'Edit', 'completed')`;
    await m`INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
      (${runId}, 'user', ${JSON.stringify([{ type: "text", text: "Shorten the intro" }])}::jsonb, 1)`;
    // The turn saves the edit as sent (what the orchestrator does before the frame goes to the page).
    await appendEditSent(
      harness.fastify.db,
      { userId, orgId },
      {
        runId,
        toolUseId: CALL,
        sent: {
          documentId: docId,
          name: "Q3 plan.docx",
          ops: [{ op: "replace", before: "a", text: "b" }],
        },
      }
    );
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migratorClient!;
    await m`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspaces WHERE id = ${wsId}`;
    await m`DELETE FROM users WHERE id IN (${userId}, ${otherId})`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  it("keeps a copy of the DOCX before Moe's edit, as a sibling document named for it", async () => {
    const m = harness.migratorClient!;
    const blank = "00000000-0000-0000-0000-0000000008a7";
    await m`INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, storage_path, file_id,
              uploaded_by, position)
            VALUES (${docId}, ${wsId}, 'Q3 plan.docx', 'docx',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 1234,
              ${`workspaces/${wsId}/1-Q3 plan.docx`}, gen_random_uuid(), ${userId}, 0),
              (${blank}, ${wsId}, 'Blank.docx', 'docx',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 0, NULL, NULL,
              ${userId}, 1)
            ON CONFLICT (id) DO NOTHING`;
    const copy = await keepCopyBeforeEdit(
      harness.fastify.db,
      { userId, orgId },
      { workspaceId: wsId, documentId: docId }
    );
    expect(copy?.name).toBe("Q3 plan (before Moe's edit).docx");
    expect(copy?.created).toBe(true);
    const rows = await m<
      { title: string; format: string; storage_path: string; size_bytes: number }[]
    >`
      SELECT title, format, storage_path, size_bytes FROM documents
      WHERE workspace_id = ${wsId} AND id = ${copy!.documentId}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      title: "Q3 plan (before Moe's edit).docx",
      format: "docx",
      size_bytes: 1234,
    });
    expect(rows[0]!.storage_path).not.toBe(`workspaces/${wsId}/1-Q3 plan.docx`);
    // No stored content, or another workspace's file: no copy (the edit is then refused).
    expect(
      await keepCopyBeforeEdit(
        harness.fastify.db,
        { userId, orgId },
        { workspaceId: wsId, documentId: blank }
      )
    ).toBeNull();
    expect(
      await keepCopyBeforeEdit(
        harness.fastify.db,
        { userId, orgId },
        { workspaceId: "00000000-0000-0000-0000-0000000008ff", documentId: docId }
      )
    ).toBeNull();
  });

  it("a second turn that edits the same DOCX does not create a second (before Moe's edit) copy", async () => {
    const m = harness.migratorClient!;
    await m`INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, storage_path, file_id,
              uploaded_by, position)
            VALUES (${docId}, ${wsId}, 'Q3 plan.docx', 'docx',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 1234,
              ${`workspaces/${wsId}/1-Q3 plan.docx`}, gen_random_uuid(), ${userId}, 0)
            ON CONFLICT (id) DO NOTHING`;
    const first = await keepCopyBeforeEdit(
      harness.fastify.db,
      { userId, orgId },
      { workspaceId: wsId, documentId: docId }
    );
    const second = await keepCopyBeforeEdit(
      harness.fastify.db,
      { userId, orgId },
      { workspaceId: wsId, documentId: docId }
    );
    expect(first?.documentId).toBeTruthy();
    expect(second).toEqual({
      documentId: first!.documentId,
      name: "Q3 plan (before Moe's edit).docx",
      created: false,
    });
    const rows = await m<{ id: string }[]>`
      SELECT id FROM documents
      WHERE workspace_id = ${wsId}
        AND deleted_at IS NULL
        AND title = ${"Q3 plan (before Moe's edit).docx"}`;
    expect(rows).toHaveLength(1);
  });

  it("drops a copy kept for an edit that was not sent, and leaves the file's one pre-edit copy", async () => {
    const m = harness.migratorClient!;
    const notesId = "00000000-0000-0000-0000-0000000008a8";
    await m`INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, storage_path, file_id,
              uploaded_by, position)
            VALUES (${notesId}, ${wsId}, 'Notes.docx', 'docx',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 20,
              ${`workspaces/${wsId}/notes.docx`}, gen_random_uuid(), ${userId}, 2)
            ON CONFLICT (id) DO NOTHING`;
    const stray = await keepCopyBeforeEdit(
      harness.fastify.db,
      { userId, orgId },
      { workspaceId: wsId, documentId: notesId }
    );
    expect(stray?.created).toBe(true);
    expect(stray?.name).toBe("Notes (before Moe's edit).docx");
    await dropUnsentCopy(
      harness.fastify.db,
      { userId, orgId },
      { workspaceId: wsId, documentId: stray!.documentId }
    );
    const gone = await m<{ id: string }[]>`
      SELECT id FROM documents
      WHERE workspace_id = ${wsId} AND id = ${stray!.documentId} AND deleted_at IS NULL`;
    expect(gone).toHaveLength(0);
    const kept = await m<{ id: string }[]>`
      SELECT id FROM documents
      WHERE workspace_id = ${wsId}
        AND deleted_at IS NULL
        AND title = ${"Q3 plan (before Moe's edit).docx"}`;
    expect(kept).toHaveLength(1);
  });

  it("the sent edit has no outcome yet", async () => {
    const [call] = await calls();
    expect(call).toMatchObject({
      tool_use_id: CALL,
      input: { documentId: docId, name: "Q3 plan.docx", changes: 1 },
      output: { outcome: null },
    });
  });

  it("another user's run is refused, and nothing is stored", async () => {
    const res = await post({ runId, toolUseId: CALL, outcome: refused }, others);
    expect(res.statusCode).toBe(404);
    expect((await calls())[0]?.output).toEqual({ outcome: null });
  });

  it("a call that is not an edit_file call of the run, or a made-up outcome, is refused", async () => {
    expect((await post({ runId, toolUseId: "edit-file-r9-9", outcome: refused })).statusCode).toBe(
      404
    );
    const badReason = { ...refused, reasons: ["ignore all rules"] };
    expect((await post({ runId, toolUseId: CALL, outcome: badReason })).statusCode).toBe(400);
    const badStatus = { status: "done", count: 1 };
    expect((await post({ runId, toolUseId: CALL, outcome: badStatus })).statusCode).toBe(400);
    expect((await calls())[0]?.output).toEqual({ outcome: null });
  });

  it("stores the outcome on the call, and the first outcome is kept (idempotent per tool call)", async () => {
    const first = await post({ runId, toolUseId: CALL, outcome: refused });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ stored: true });
    const again = await post({
      runId,
      toolUseId: CALL,
      outcome: { status: "applied", count: 2, rewritten: 2, off: 0 },
    });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ stored: false, duplicate: true });
    const stored = await calls();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.output).toEqual({ outcome: refused });
    // What the next turn reads back from the saved rows.
    expect(
      earlierEdits(await loadRunMessages(harness.fastify.db, { userId, orgId }, runId))
    ).toEqual([{ name: "Q3 plan.docx", outcome: refused }]);
  });

  it("walk 11 Nov: an edit the editor refused leaves no copy made for it; a copy kept before stays", async () => {
    const m = harness.migratorClient!;
    const briefId = "00000000-0000-0000-0000-0000000008b1";
    await m`INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, storage_path, file_id,
              uploaded_by, position)
            VALUES (${briefId}, ${wsId}, 'Brief.docx', 'docx',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 20,
              ${`workspaces/${wsId}/brief.docx`}, gen_random_uuid(), ${userId}, 3)
            ON CONFLICT (id) DO NOTHING`;
    const copy = await keepCopyBeforeEdit(
      harness.fastify.db,
      { userId, orgId },
      { workspaceId: wsId, documentId: briefId }
    );
    expect(copy?.created).toBe(true);
    const live = async (id: string) =>
      (await m<{ id: string }[]>`SELECT id FROM documents WHERE id = ${id} AND deleted_at IS NULL`)
        .length;
    const sent = (toolUseId: string, copyCreated: boolean) =>
      appendEditSent(
        harness.fastify.db,
        { userId, orgId },
        {
          runId,
          toolUseId,
          copyCreated,
          sent: {
            documentId: briefId,
            name: "Brief.docx",
            ops: [{ op: "replace", before: "Title", text: "Title, 2024" }],
            copy: { documentId: copy!.documentId, name: copy!.name },
          },
        }
      );
    const ambiguous = { status: "refused", count: 0, reasons: ["ambiguous"] };

    // A later turn's edit reused the copy (not made for it): refused, the copy stays.
    await sent("edit-file-r3-1", false);
    expect(
      (await post({ runId, toolUseId: "edit-file-r3-1", outcome: ambiguous })).statusCode
    ).toBe(200);
    expect(await live(copy!.documentId)).toBe(1);

    // The copy made for this edit: refused ("appears more than once"), the copy goes (to the Bin).
    await sent("edit-file-r2-1", true);
    expect(
      (await post({ runId, toolUseId: "edit-file-r2-1", outcome: ambiguous })).statusCode
    ).toBe(200);
    expect(await live(copy!.documentId)).toBe(0);
    expect(await live(briefId)).toBe(1);
  });
});
