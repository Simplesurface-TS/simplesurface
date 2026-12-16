/**
 * Looks S7 wired (walk 26 Nov, brief 3), against Postgres (skips without DATABASE_URL; CI's db-tests job runs it): a
 * template attached in the chat is read into a workspace look once, through the same path as "Use my template", and
 * found again by its file after; "use my template" with none attached picks the workspace's template look; a member who
 * can only view, a file that is not a template, or a workspace with none says why, and nothing else is in play
 * otherwise. Run as the runtime role under RLS, as the chat runs it.
 */
import "dotenv/config";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { putFile } from "../../lib/file-store.js";
import { paintedTemplate } from "../../template-reader/__tests__/fixtures/synthetic-template.js";
import { templateForDeck, type TemplateDeps } from "../template-in-chat.js";
import type { Database } from "../../db/index.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("a template in the chat", () => {
  const orgId = "00000000-0000-0000-1126-000000000001";
  const clerkOrgId = "clerk_chat_template_1126";
  const ownerId = "00000000-0000-0000-1126-000000000002";
  const viewerId = "00000000-0000-0000-1126-000000000003";
  const wsA = "00000000-0000-0000-1126-00000000000a";
  const wsEmpty = "00000000-0000-0000-1126-00000000000b";
  const wsDeck = "00000000-0000-0000-1126-00000000000c";
  const docTpl = "00000000-0000-0000-1126-0000000000d1";
  const docPdf = "00000000-0000-0000-1126-0000000000d2";
  const docDeck = "00000000-0000-0000-1126-0000000000d3";

  let runtime: ReturnType<typeof postgres>;
  let migrator: ReturnType<typeof postgres>;
  let db: Database;
  const warned: unknown[] = [];
  const deps = (userId: string): TemplateDeps => ({
    db,
    who: { userId, orgId },
    log: { warn: (o: unknown) => void warned.push(o) } as never,
  });

  beforeAll(async () => {
    process.env.LOCAL_FILE_STORE_DIR = mkdtempSync(path.join(tmpdir(), "chat-template-"));
    delete process.env.GCS_BUCKET_NAME;
    delete process.env.K_SERVICE;
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    db = drizzle(runtime) as unknown as Database;
    const m = migrator;
    await m`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, ${clerkOrgId}, 'Chat template 1126')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ownerId}, 'chat-tpl-owner-1126@rls.test', 'Owner', 'clerk_chat_tpl_owner_1126'),
        (${viewerId}, 'chat-tpl-viewer-1126@rls.test', 'Viewer', 'clerk_chat_tpl_viewer_1126')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsA}, 'Chat template A', ${ownerId}, ${orgId}), (${wsEmpty}, 'Chat template empty', ${ownerId}, ${orgId}),
        (${wsDeck}, 'Chat template deck', ${ownerId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsA}, ${ownerId}, 'owner'), (${wsA}, ${viewerId}, 'viewer'), (${wsEmpty}, ${ownerId}, 'owner'),
        (${wsDeck}, ${ownerId}, 'owner')
      ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role`;
    const bytes = Buffer.from(paintedTemplate());
    await putFile("chat-tpl-1126/a.potx", bytes, "application/octet-stream");
    const potx = "application/vnd.openxmlformats-officedocument.presentationml.template";
    const pptx = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    await m`INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, storage_path) VALUES
        (${docTpl}, ${wsA}, 'Acme_Brand.potx', 'pptx', ${potx}, ${bytes.length}, 'chat-tpl-1126/a.potx'),
        (${docPdf}, ${wsA}, 'notes.pdf', 'pdf', 'application/pdf', 10, 'chat-tpl-1126/a.potx'),
        (${docDeck}, ${wsDeck}, 'Q2 board deck.pptx', 'pptx', ${pptx}, ${bytes.length}, 'chat-tpl-1126/a.potx')
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    const m = migrator;
    await m`DELETE FROM workspace_looks WHERE workspace_id IN (${wsA}, ${wsEmpty}, ${wsDeck})`;
    await m`DELETE FROM documents WHERE workspace_id IN (${wsA}, ${wsEmpty}, ${wsDeck})`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${wsA}, ${wsEmpty}, ${wsDeck})`;
    await m`DELETE FROM workspaces WHERE id IN (${wsA}, ${wsEmpty}, ${wsDeck})`;
    await m`DELETE FROM users WHERE id IN (${ownerId}, ${viewerId})`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await runtime?.end();
    await migrator?.end();
  });

  const looksIn = async (ws: string) =>
    (await migrator`SELECT id, source_document_id FROM workspace_looks WHERE workspace_id = ${ws}`)
      .length;

  it("nothing attached and no ask: no template in play, nothing read or saved", async () => {
    expect(
      await templateForDeck(deps(ownerId), wsA, { attached: [], message: "make slides" })
    ).toBeNull();
    expect(
      await templateForDeck(deps(ownerId), wsA, { attached: [docPdf], message: "slides on this" })
    ).toBeNull();
    expect(await looksIn(wsA)).toBe(0);
  });

  it("a viewer's attached template can't be read into a look: says why, saves nothing", async () => {
    const out = await templateForDeck(deps(viewerId), wsA, { attached: [docTpl], message: "" });
    expect(out?.use).toEqual({
      kind: "unread",
      file: "Acme_Brand.potx",
      why: "only an owner or editor of the workspace can add a template",
    });
    expect(await looksIn(wsA)).toBe(0);
  });

  it("an attached template is read now, with what was found; attached again, the same look is found", async () => {
    const first = await templateForDeck(deps(ownerId), wsA, {
      attached: [docPdf, docTpl],
      message: "",
    });
    expect(first?.use).toMatchObject({
      kind: "look",
      name: "Acme Brand",
      file: "Acme_Brand.potx",
      imported: true,
      logo: false,
    });
    const use = first!.use as Extract<NonNullable<typeof first>["use"], { kind: "look" }>;
    expect(use.lookId).toMatch(/^ws-/);
    expect(Array.isArray(use.fontsShown)).toBe(true);
    expect(typeof use.coloursAdjusted).toBe("number");
    // The card is offered in the looks as they are now, the new one among them.
    expect(first!.looks.map((l) => l.id)).toContain(use.lookId);
    expect(await looksIn(wsA)).toBe(1);

    const again = await templateForDeck(deps(ownerId), wsA, { attached: [docTpl], message: "" });
    expect(again?.use).toMatchObject({ kind: "look", lookId: use.lookId, imported: false });
    expect((again!.use as typeof use).fontsShown).toEqual(use.fontsShown);
    expect(await looksIn(wsA)).toBe(1);
  });

  it('"use my template" with none attached: the workspace\'s template look', async () => {
    const out = await templateForDeck(deps(ownerId), wsA, {
      attached: [],
      message: "Make 6 slides in my template",
    });
    expect(out?.use).toMatchObject({ kind: "look", name: "Acme Brand", imported: false });
  });

  it('"use my template" in a workspace with none: says so; a passing "the template" says nothing', async () => {
    const none = await templateForDeck(deps(ownerId), wsEmpty, {
      attached: [],
      message: "use my template please",
    });
    expect(none?.use).toEqual({ kind: "none" });
    expect(
      await templateForDeck(deps(ownerId), wsEmpty, {
        attached: [],
        message: "follow the template of last quarter's memo",
      })
    ).toBeNull();
  });

  it("review of #1314: an old .pptx given as material is never read into a look; 'use my template' reads it", async () => {
    expect(
      await templateForDeck(deps(ownerId), wsDeck, {
        attached: [docDeck],
        message: "make a deck from this",
      })
    ).toBeNull();
    expect(await looksIn(wsDeck)).toBe(0);
    const out = await templateForDeck(deps(ownerId), wsDeck, {
      attached: [docDeck],
      message: "make a deck from this, in my template",
    });
    expect(out?.use).toMatchObject({ kind: "look", file: "Q2 board deck.pptx", imported: true });
    expect(await looksIn(wsDeck)).toBe(1);
  });
});
