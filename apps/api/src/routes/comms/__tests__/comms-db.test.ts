/**
 * Comms (cm-fb, cm-alert) over HTTP against a real Postgres with RLS on: the person's routes on the app role (no
 * bypass), the admin's on the migrator. DB-backed: skipped without DATABASE_URL; CI's db-tests job runs it.
 *
 * Ana and Ben share workspace W; Vic has his own workspace V. Ada is the admin.
 */
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import type { Database } from "../../../db/index.js";
import * as schema from "../../../db/schema.js";
import feedbackRoutes from "../feedback.js";
import noticeRoutes from "../notices.js";
import adminFeedbackRoutes from "../../admin/feedback.js";
import adminNoticesRoutes from "../../admin/notices.js";
import { fetchNeedsYou } from "../../admin/overview.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

/** A 1×1 PNG. */
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4cb0000000049454e44ae426082",
  "hex"
);

/** A multipart body: text fields, and optionally one file. */
function multipart(fields: Record<string, string>, file?: { type: string; bytes: Buffer }) {
  const boundary = "----comms-test-boundary";
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields))
    parts.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)
    );
  if (file)
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="picture"; filename="p"\r\nContent-Type: ${file.type}\r\n\r\n`
      ),
      file.bytes,
      Buffer.from("\r\n")
    );
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(parts),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

describe.runIf(RUN)("comms: feedback and notices — against Postgres RLS", () => {
  const id = (n: number) => `00000000-0000-0000-c0c0-0000000000${String(n).padStart(2, "0")}`;
  const org = id(1);
  const ana = id(2);
  const ben = id(3);
  const vic = id(4);
  const ada = id(5);
  const ws = id(6);
  const vws = id(7);
  const run = id(8);
  const msg = id(9);
  const vrun = id(10);
  const gone = id(11);
  const robot = id(12);
  const people = [ana, ben, vic, ada, gone, robot];

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let adminDb: Database;
  let app: FastifyInstance;
  let acting = ana;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    adminDb = drizzle(migrator, { schema }) as unknown as Database;
    const m = migrator;
    await m`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${org}, 'clerk_org_c0c0', 'Org Comms')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id, role, is_admin) VALUES
        (${ana}, 'ana.comms@rls.test', 'Ana Rao', 'user_c0c0_ana', 'member', false),
        (${ben}, 'ben.comms@rls.test', 'Ben', 'user_c0c0_ben', 'member', false),
        (${vic}, 'vic.comms@rls.test', 'Vic', 'user_c0c0_vic', 'member', false),
        (${ada}, 'ada.comms@rls.test', 'Ada', 'user_c0c0_ada', 'admin', true),
        (${robot}, 'robot.comms@rls.test', 'Robot', 'svc_c0c0_robot', 'member', false)
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id, deleted_at) VALUES
        (${gone}, 'gone.comms@rls.test', 'Gone', 'user_c0c0_gone', now())
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${ws}, 'W (comms)', ${ana}, ${org}), (${vws}, 'V (comms)', ${vic}, ${org})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${ws}, ${ana}, 'owner'), (${ws}, ${ben}, 'editor'), (${vws}, ${vic}, 'owner')
      ON CONFLICT DO NOTHING`;
    await m`
      INSERT INTO moe_runs (id, workspace_id, user_id, title, status) VALUES
        (${run}, ${ws}, ${ana}, 'Market size', 'completed'),
        (${vrun}, ${vws}, ${vic}, 'Vic chat', 'completed')
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO moe_messages (id, run_id, role, segments, sequence_num) VALUES
        (${msg}, ${run}, 'assistant',
         ${JSON.stringify([
           { type: "text", text: "The market is " },
           { type: "text", text: "$4bn." },
         ])}::jsonb, 1)
      ON CONFLICT (id) DO NOTHING`;

    app = Fastify({ logger: false });
    app.decorate("db", drizzle(runtime) as unknown as FastifyInstance["db"]);
    app.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
    app.decorate("authenticate", async (request: { authUser?: unknown }) => {
      request.authUser = {
        id: acting,
        clerkUserId: `user_${acting}`,
        email: `${acting}@rls.test`,
        displayName: "x",
        activeOrgId: org,
        activeClerkOrgId: null,
      };
    });
    await app.register(feedbackRoutes);
    await app.register(noticeRoutes);
    await app.register(adminFeedbackRoutes);
    await app.register(adminNoticesRoutes);
    await app.ready();
  });

  beforeEach(() => {
    delete process.env.MAIL_API_KEY;
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await app?.close();
    const m = migrator;
    await m`DELETE FROM admin_audit_log WHERE actor_user_id = ${ada}`;
    await m`DELETE FROM notices WHERE created_by = ${ada} OR audience_user_id IN ${m(people)}`;
    await m`DELETE FROM feedback WHERE user_id IN ${m(people)}`;
    await m`DELETE FROM moe_runs WHERE id IN (${run}, ${vrun})`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${ws}, ${vws})`;
    await m`DELETE FROM workspaces WHERE id IN (${ws}, ${vws})`;
    await m`DELETE FROM users WHERE id IN ${m(people)}`;
    await m`DELETE FROM orgs WHERE id = ${org}`;
    await m.end();
    await runtime.end();
  });

  const send = (
    user: string,
    fields: Record<string, string>,
    file?: { type: string; bytes: Buffer }
  ) => {
    acting = user;
    return app.inject({ method: "POST", url: "/feedback", ...multipart(fields, file) });
  };
  const as = (user: string, method: "GET" | "POST" | "PATCH", url: string, payload?: object) => {
    acting = user;
    return app.inject({ method, url, ...(payload ? { payload } : {}) });
  };

  it("feedback from the menu: stored with the workspace, the chat and the page", async () => {
    const res = await send(ana, {
      text: "The export button is missing",
      workspaceId: ws,
      threadId: run,
      pagePath: "/workspace/x",
    });
    expect(res.statusCode).toBe(201);
    const [row] = await migrator`SELECT * FROM feedback WHERE id = ${res.json().id}`;
    expect(row).toMatchObject({
      user_id: ana,
      workspace_id: ws,
      thread_id: run,
      message_id: null,
      page_path: "/workspace/x",
      status: "new",
    });
  });

  it("feedback from an answer: the chat gives the workspace; a picture is kept by path", async () => {
    const res = await send(
      ben,
      { text: "Wrong number", threadId: run, messageId: msg },
      {
        type: "image/png",
        bytes: PNG,
      }
    );
    expect(res.statusCode).toBe(201);
    const fid = res.json().id;
    const [row] = await migrator`SELECT * FROM feedback WHERE id = ${fid}`;
    expect(row).toMatchObject({ workspace_id: ws, message_id: msg, picture_mime: "image/png" });
    expect(row!.picture_path).toBe(`feedback/${fid}.png`);
  });

  it("an answer must be the sender's to see; from the menu, a chat or workspace they cannot see is left off", async () => {
    expect((await send(ana, { text: "x", threadId: vrun, messageId: msg })).statusCode).toBe(404);
    expect((await send(vic, { text: "x", threadId: run, messageId: msg })).statusCode).toBe(404);

    const offChat = await send(vic, { text: "menu, other chat", threadId: run });
    const offWs = await send(vic, { text: "menu, other workspace", workspaceId: ws });
    expect([offChat.statusCode, offWs.statusCode]).toEqual([201, 201]);
    const rows = await migrator`
      SELECT thread_id, workspace_id FROM feedback WHERE id IN (${offChat.json().id}, ${offWs.json().id})`;
    expect(rows).toEqual([
      { thread_id: null, workspace_id: null },
      { thread_id: null, workspace_id: null },
    ]);
    expect(
      (await send(ana, { text: "x" }, { type: "application/pdf", bytes: Buffer.from("%PDF") }))
        .statusCode
    ).toBe(400);
    expect(
      (await send(ana, { text: "x" }, { type: "image/png", bytes: Buffer.from("nope") })).statusCode
    ).toBe(400);
    expect((await send(ana, { text: "  " })).statusCode).toBe(400);
  });

  it("a person cannot read others' feedback, or write a notice, on the app role", async () => {
    const rows = await runtime.begin(async (tx) => {
      await tx`SELECT set_config('app.current_user_id', ${vic}, true)`;
      return tx`SELECT user_id FROM feedback`;
    });
    // Vic sees only his own (the two from the menu above), never Ana's or Ben's.
    expect(rows.map((r) => r.user_id)).toEqual([vic, vic]);
    await expect(
      runtime`INSERT INTO notices (kind, title) VALUES ('news', 'sneaky')`
    ).rejects.toThrow();
  });

  it("the admin list: newest first, the attached answer's text only, audited; a member is refused", async () => {
    expect((await as(ana, "GET", "/admin/feedback")).statusCode).toBe(403);
    const res = await as(ada, "GET", "/admin/feedback?status=new");
    expect(res.statusCode).toBe(200);
    const mine = res
      .json()
      .items.filter((i: { user: { id: string } }) => [ana, ben].includes(i.user.id));
    expect(mine.map((i: { text: string }) => i.text)).toEqual([
      "Wrong number",
      "The export button is missing",
    ]);
    expect(mine[0]).toMatchObject({
      answerText: "The market is $4bn.",
      hasPicture: true,
      workspace: { id: ws, name: "W (comms)" },
      user: { email: "ben.comms@rls.test" },
    });
    expect(mine[1].answerText).toBeNull();
    const audits = await migrator`
      SELECT action FROM admin_audit_log WHERE actor_user_id = ${ada} AND action = 'admin.feedback.list'`;
    expect(audits.length).toBeGreaterThanOrEqual(1);
    expect((await fetchNeedsYou(adminDb, 1)).newFeedback.count).toBeGreaterThanOrEqual(2);
  });

  it("a reply: saved, in that person's bell only, and emailed", async () => {
    const [fb] = await migrator`SELECT id FROM feedback WHERE user_id = ${ben} LIMIT 1`;
    process.env.MAIL_API_KEY = "test-key";
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ id: "m1" }), { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);
    const res = await as(ada, "POST", `/admin/feedback/${fb!.id}/reply`, {
      text: "Fixed, thanks!",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ mailed: true });
    const sent = JSON.parse(
      (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string
    );
    expect(sent).toMatchObject({
      to: ["ben.comms@rls.test"],
      subject: "We replied to your feedback",
    });
    expect(sent.text).toContain("“Wrong number”");
    expect(sent.text).toContain("Fixed, thanks!");

    const [row] = await migrator`SELECT status, reply_text FROM feedback WHERE id = ${fb!.id}`;
    expect(row).toEqual({ status: "replied", reply_text: "Fixed, thanks!" });

    const benSees = (await as(ben, "GET", "/notices")).json();
    expect(benSees.items).toEqual([
      expect.objectContaining({
        kind: "reply",
        title: "Reply to your feedback",
        body: "Fixed, thanks!",
        unread: true,
      }),
    ]);
    const anaSees = (await as(ana, "GET", "/notices")).json();
    expect(anaSees.items.find((n: { kind: string }) => n.kind === "reply")).toBeUndefined();

    await as(ben, "POST", "/notices/read", { ids: [benSees.items[0].id] });
    expect((await as(ben, "GET", "/notices")).json().items[0].unread).toBe(false);
  });

  it("a reply with no mail key is saved and says so", async () => {
    const [fb] = await migrator`SELECT id FROM feedback WHERE user_id = ${ana} LIMIT 1`;
    const res = await as(ada, "POST", `/admin/feedback/${fb!.id}/reply`, {
      text: "Looking into it",
    });
    expect(res.json()).toEqual({ mailed: false, reason: "no_key" });
  });

  it("a problem notice: shown as the line, dismissed, back when the admin edits it, gone when ended", async () => {
    const posted = await as(ada, "POST", "/admin/notices", {
      kind: "problem",
      title: "Moe is slow",
      body: "A provider is out.",
      audience: "vic.comms@rls.test",
    });
    expect(posted.statusCode).toBe(201);
    const n = posted.json().notice;
    expect(n).toMatchObject({ audience: "vic.comms@rls.test", recipients: 1, severity: "normal" });
    // The state is the database's word, by the clock GET /notices uses: showing the moment it is posted.
    expect(n.state).toBe("showing");

    expect((await as(vic, "GET", "/notices")).json().problem).toMatchObject({
      title: "Moe is slow",
    });
    expect((await as(ana, "GET", "/notices")).json().problem?.id).not.toBe(n.id);

    await as(vic, "POST", `/notices/${n.id}/dismiss`);
    expect((await as(vic, "GET", "/notices")).json().problem).toBeNull();

    await as(ada, "PATCH", `/admin/notices/${n.id}`, { body: "Still slow." });
    expect((await as(vic, "GET", "/notices")).json().problem).toMatchObject({
      body: "Still slow.",
    });

    const ended = await as(ada, "POST", `/admin/notices/${n.id}/end`);
    expect(ended.json().notice.state).toBe("ended");
    expect((await as(vic, "GET", "/notices")).json().problem).toBeNull();
    const later = await as(ada, "POST", "/admin/notices", {
      kind: "news",
      title: "Tomorrow",
      audience: "vic.comms@rls.test",
      startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(later.json().notice.state).toBe("scheduled");
    const listed = (await as(ada, "GET", "/admin/notices")).json().notices as Array<{
      id: string;
      state: string;
    }>;
    expect(listed.find((x) => x.id === n.id)?.state).toBe("ended");
    expect(listed.find((x) => x.id === later.json().notice.id)?.state).toBe("scheduled");
    expect(
      (
        await as(ada, "POST", "/admin/notices", {
          kind: "news",
          title: "x",
          audience: "nobody@x.test",
        })
      ).statusCode
    ).toBe(400);
  });

  it("email only on the admin's explicit call, for a serious notice, once; audited with the counts", async () => {
    const normal = (
      await as(ada, "POST", "/admin/notices", {
        kind: "news",
        title: "New charts",
        audience: "vic.comms@rls.test",
      })
    ).json().notice;
    expect((await as(ada, "POST", `/admin/notices/${normal.id}/email`)).statusCode).toBe(409);

    process.env.MAIL_API_KEY = "test-key";
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ data: [{ id: "1" }] }), { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);
    const serious = (
      await as(ada, "POST", "/admin/notices", {
        kind: "problem",
        title: "Moe is down",
        severity: "serious",
        audience: "vic.comms@rls.test",
      })
    ).json().notice;
    expect(fetchMock).not.toHaveBeenCalled();

    const res = await as(ada, "POST", `/admin/notices/${serious.id}/email`);
    expect(res.json()).toEqual({ recipients: 1, sent: 1, failed: 0, noKey: false });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails/batch");
    expect(JSON.parse(init.body as string)).toEqual([
      expect.objectContaining({
        to: ["vic.comms@rls.test"],
        subject: "Simplesurface: Moe is down",
      }),
    ]);
    expect((await as(ada, "POST", `/admin/notices/${serious.id}/email`)).statusCode).toBe(409);

    const [audit] = await migrator`
      SELECT metadata FROM admin_audit_log
      WHERE actor_user_id = ${ada} AND action = 'admin.notices.emailed' AND target_id = ${serious.id}`;
    expect(audit!.metadata).toMatchObject({ recipients: 1, sent: 1, failed: 0 });
  });

  it("emailing everyone: one message per live account; not deleted ones, not system sign-ins", async () => {
    process.env.MAIL_API_KEY = "test-key";
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const n = (
      await as(ada, "POST", "/admin/notices", {
        kind: "news",
        title: "Planned upgrade",
        severity: "serious",
      })
    ).json().notice;
    expect(n.audience).toBe("everyone");
    const res = (await as(ada, "POST", `/admin/notices/${n.id}/email`)).json();
    const to = fetchMock.mock.calls.flatMap((c) =>
      JSON.parse((c as unknown as [string, RequestInit])[1].body as string).map(
        (m: { to: string[] }) => m.to
      )
    );
    expect(to.every((t: string[]) => t.length === 1)).toBe(true);
    const emails = to.flat();
    expect(res.recipients).toBe(emails.length);
    for (const e of ["ana", "ben", "vic", "ada"]) expect(emails).toContain(`${e}.comms@rls.test`);
    expect(emails).not.toContain("gone.comms@rls.test");
    expect(emails).not.toContain("robot.comms@rls.test");
    // Ended straight away, so it never shows to the other suites sharing this database.
    await as(ada, "POST", `/admin/notices/${n.id}/end`);
  });
});
