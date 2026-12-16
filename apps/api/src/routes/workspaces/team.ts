/**
 * K6 — a workspace's Team thread (collaboration V1): the lines people write to each other. Every member writes there,
 * Can view too; Moe never reads it. No live channel, no mentions, no notifications: the web re-reads on focus and on
 * Refresh, since its cursor.
 *
 *   GET  /workspaces/:id/team[?after=<cursor>]   any member: the latest lines, or only those after the cursor
 *   POST /workspaces/:id/team   { text }         any member: one line, at most setting:collab.team_line_max characters
 *   GET  /workspaces/:id/team/unread             any member: { unread, lastAt } (the top bar's Team count, polled)
 *   POST /workspaces/:id/team/read { through }   any member: I have read up to this line; answers { unread, lastAt }
 *
 * Read state (migration 0138) is workspace_members.team_read_at, my own row: the created_at of the last line I read,
 * copied in SQL and only ever moved forward. Unread counts lines by others after it, at most TEAM_UNREAD_CAP. The
 * unread GET is on READ_LIMIT (its own per-person counter); the web asks it about once a minute while the tab shows.
 *
 * Both run under the caller's RLS (migration 0133: members read; a member inserts only as themselves). A refusal the
 * analyst reads carries a copy:collab.LINES entry (`line`, `vars`), never a bare code. Off (setting:collab.enabled =
 * 0) the routes answer 404.
 *
 * The cursor is the id of the last line the caller has. Lines are ordered by (created_at, id) and "after" compares
 * against that row's own values in the database (microseconds, not a rounded time sent back and forth), so two lines
 * in the same instant are neither lost nor sent twice.
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import {
  TEAM_UNREAD_CAP,
  type TeamLine,
  type TeamPostReply,
  type TeamThreadReply,
  type TeamUnreadReply,
} from "@simplesurface/shared";
import { withRLS } from "../../db/with-rls.js";
import type { Database } from "../../db/index.js";
import { users, workspaceMembers, workspaceMessages } from "../../db/schema.js";
import { getWorkspaceRole } from "../../lib/authz.js";
import { collabEnabled, collabTeamLineMax } from "../../moe-content/collab.js";

/** The most lines one read sends: the latest this many on a first read, and at most this many after a cursor. */
const PAGE = 200;

const refuse = (
  reply: FastifyReply,
  status: number,
  error: string,
  line: string,
  vars?: Record<string, string | number>
) => reply.status(status).send({ error, line, ...(vars ? { vars } : {}) });

/** A cursor is a line's id (a uuid); null when it isn't one. */
export function parseCursor(raw: unknown): string | null {
  return typeof raw === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)
    ? raw.toLowerCase()
    : null;
}

/** The thread's lines (oldest first): the latest PAGE, or those after the cursor. RLS keeps a non-member's empty. */
export async function readTeam(
  tx: Database,
  workspaceId: string,
  after: string | null
): Promise<TeamLine[]> {
  const cols = {
    id: workspaceMessages.id,
    authorId: workspaceMessages.authorId,
    authorName: sql<string>`coalesce(nullif(${users.name}, ''), ${users.email}, '')`,
    text: workspaceMessages.text,
    createdAt: workspaceMessages.createdAt,
  };
  const base = tx
    .select(cols)
    .from(workspaceMessages)
    .leftJoin(users, eq(users.id, workspaceMessages.authorId));
  const rows = after
    ? await base
        .where(
          and(
            eq(workspaceMessages.workspaceId, workspaceId),
            sql`(${workspaceMessages.createdAt}, ${workspaceMessages.id}) > (
              SELECT c.created_at, c.id FROM workspace_messages c
               WHERE c.id = ${after} AND c.workspace_id = ${workspaceId})`
          )
        )
        .orderBy(asc(workspaceMessages.createdAt), asc(workspaceMessages.id))
        .limit(PAGE)
    : (
        await base
          .where(eq(workspaceMessages.workspaceId, workspaceId))
          .orderBy(desc(workspaceMessages.createdAt), desc(workspaceMessages.id))
          .limit(PAGE)
      ).reverse();
  return rows.map((r) => ({
    id: r.id,
    authorId: r.authorId,
    authorName: r.authorName ?? "",
    text: r.text,
    createdAt: new Date(r.createdAt).toISOString(),
  }));
}

/**
 * My unread count and the newest line's time; null when I am not a member. With `through` (a line of this
 * workspace), first moves my read mark up to that line (never back). The mark stays in SQL end to end, so a line in
 * the same millisecond as the last one I read is still counted.
 */
async function teamUnread(
  tx: Database,
  workspaceId: string,
  userId: string,
  through: string | null = null
): Promise<TeamUnreadReply | null> {
  const mine = and(
    eq(workspaceMembers.workspaceId, workspaceId),
    eq(workspaceMembers.userId, userId)
  );
  const member = through
    ? await tx
        .update(workspaceMembers)
        .set({
          teamReadAt: sql`greatest(${workspaceMembers.teamReadAt}, (
            SELECT c.created_at FROM workspace_messages c
             WHERE c.id = ${through} AND c.workspace_id = ${workspaceId}))`,
        })
        .where(mine)
        .returning({ userId: workspaceMembers.userId })
    : await tx.select({ userId: workspaceMembers.userId }).from(workspaceMembers).where(mine);
  if (!member.length) return null;
  const [row] = (await tx.execute(sql`
    SELECT (SELECT count(*)::int FROM (
              SELECT 1 FROM workspace_messages m
               WHERE m.workspace_id = ${workspaceId} AND m.author_id <> ${userId}
                 AND m.created_at > coalesce((
                   SELECT r.team_read_at FROM workspace_members r
                    WHERE r.workspace_id = ${workspaceId} AND r.user_id = ${userId}), '-infinity')
               LIMIT ${TEAM_UNREAD_CAP}) x) AS unread,
           (SELECT max(m.created_at) FROM workspace_messages m
             WHERE m.workspace_id = ${workspaceId}) AS last_at`)) as unknown as Array<{
    unread: number;
    last_at: string | Date | null;
  }>;
  return {
    unread: Number(row?.unread ?? 0),
    lastAt: row?.last_at ? new Date(row.last_at).toISOString() : null,
  };
}

export default async function workspaceTeamRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);
  fastify.addHook("onRequest", async (_request, reply) => {
    if (collabEnabled() !== 1) return refuse(reply, 404, "workspace_not_found", "team_failed");
  });

  fastify.get("/workspaces/:id/team", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { after: rawAfter } = (request.query ?? {}) as { after?: unknown };
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const after = rawAfter === undefined || rawAfter === "" ? null : parseCursor(rawAfter);
    if (rawAfter !== undefined && rawAfter !== "" && !after)
      return refuse(reply, 400, "invalid_cursor", "team_failed");
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      if (!(await getWorkspaceRole(tx, id, userId))) return null;
      return readTeam(tx, id, after);
    });
    if (!out) return refuse(reply, 404, "workspace_not_found", "team_failed");
    const last = out.at(-1);
    return {
      lines: out,
      cursor: last?.id ?? after,
      maxChars: collabTeamLineMax(),
    } satisfies TeamThreadReply;
  });

  fastify.get("/workspaces/:id/team/unread", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const out = await withRLS(fastify.db, { userId, orgId }, (tx) => teamUnread(tx, id, userId));
    if (!out) return refuse(reply, 404, "workspace_not_found", "team_failed");
    return out;
  });

  fastify.post("/workspaces/:id/team/read", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const through = parseCursor(((request.body ?? {}) as { through?: unknown }).through);
    if (!through) return refuse(reply, 400, "invalid_cursor", "team_failed");
    const out = await withRLS(fastify.db, { userId, orgId }, (tx) =>
      teamUnread(tx, id, userId, through)
    );
    if (!out) return refuse(reply, 404, "workspace_not_found", "team_failed");
    return out;
  });

  fastify.post("/workspaces/:id/team", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const raw = ((request.body ?? {}) as { text?: unknown }).text;
    const text = typeof raw === "string" ? raw.trim() : "";
    if (!text) return refuse(reply, 400, "empty_line", "team_failed");
    const max = collabTeamLineMax();
    if (text.length > max) return refuse(reply, 400, "line_too_long", "team_too_long", { max });
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      // Any member, Can view included.
      if (!(await getWorkspaceRole(tx, id, userId))) return null;
      const [row] = await tx
        .insert(workspaceMessages)
        .values({ workspaceId: id, authorId: userId, text })
        .returning({ id: workspaceMessages.id });
      return row ?? null;
    });
    if (!out) return refuse(reply, 404, "workspace_not_found", "team_failed");
    const [line] = await withRLS(fastify.db, { userId, orgId }, (tx) =>
      tx
        .select({
          id: workspaceMessages.id,
          authorId: workspaceMessages.authorId,
          authorName: sql<string>`coalesce(nullif(${users.name}, ''), ${users.email}, '')`,
          text: workspaceMessages.text,
          createdAt: workspaceMessages.createdAt,
        })
        .from(workspaceMessages)
        .leftJoin(users, eq(users.id, workspaceMessages.authorId))
        .where(eq(workspaceMessages.id, out.id))
        .limit(1)
    );
    const sent: TeamLine = {
      id: out.id,
      authorId: userId,
      authorName: line?.authorName ?? "",
      text,
      createdAt: new Date(line?.createdAt ?? Date.now()).toISOString(),
    };
    return reply.status(201).send({ sent } satisfies TeamPostReply);
  });
}
