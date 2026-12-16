/**
 * cm-alert — the admin's Notices page: post, edit and end news and problem notices, and email a serious one.
 *
 *   GET   /admin/notices              newest first (news and problems; replies to feedback live on the Feedback page).
 *   POST  /admin/notices              post one. Never emails.
 *   PATCH /admin/notices/:id          edit one. Moves updated_at, so a dismissed problem line comes back.
 *   POST  /admin/notices/:id/end      end it now.
 *   POST  /admin/notices/:id/email    the admin's explicit "Also email everyone?" on a serious notice: one email per
 *                                     person, in Resend batches. Once only (emailed_at); the result is audited.
 *
 * Audience: "everyone", or one person by email.
 *
 * Each notice carries its `state` (scheduled, showing, ended), worked out by the database in the same statement that
 * wrote or read it, on the clock the app's own GET /notices uses: the page shows the server's word, never its own
 * clock's (a browser a second behind called a just-posted notice "Scheduled", and a just-ended one "Showing").
 */
import type { FastifyInstance } from "fastify";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  like,
  notInArray,
  sql,
} from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import type { Database } from "../../db/index.js";
import { z } from "zod";
import { notices, users } from "../../db/schema.js";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { adminAudit } from "../../lib/admin/audit.js";
import { sendMailBatch, textToHtml } from "../../lib/mail.js";
import { NOTICE_BODY_MAX_CHARS, NOTICE_TITLE_MAX_CHARS, noticeEmail } from "../../lib/comms.js";
import { PROTECTED_SYSTEM_USER_IDS } from "../../lib/erase-user.js";

const noticeFields = {
  kind: z.enum(["news", "problem"]),
  title: z.string().trim().min(1).max(NOTICE_TITLE_MAX_CHARS),
  body: z.string().trim().max(NOTICE_BODY_MAX_CHARS),
  /** "everyone", or one person's email. */
  audience: z.union([z.literal("everyone"), z.string().trim().toLowerCase().email()]),
  severity: z.enum(["normal", "serious"]),
  startsAt: z.string().datetime({ offset: true }).nullable(),
  endsAt: z.string().datetime({ offset: true }).nullable(),
};
const createSchema = z.object({
  ...noticeFields,
  body: noticeFields.body.default(""),
  audience: noticeFields.audience.default("everyone"),
  severity: noticeFields.severity.default("normal"),
  startsAt: noticeFields.startsAt.optional(),
  endsAt: noticeFields.endsAt.optional(),
});
const patchSchema = z.object(noticeFields).partial();
const idParam = z.object({ id: z.string().uuid() });

type NoticeState = "scheduled" | "showing" | "ended";

/** The notice's state now, by the database's clock (the same `now()` GET /notices filters with). */
const stateSql = sql<NoticeState>`CASE
  WHEN ${notices.endsAt} IS NOT NULL AND ${notices.endsAt} <= now() THEN 'ended'
  WHEN ${notices.startsAt} > now() THEN 'scheduled'
  ELSE 'showing' END`;
/** A notice's columns and its state: for select() and returning(). */
const withState = { ...getTableColumns(notices), state: stateSql };
type NoticeRow = typeof notices.$inferSelect & { state: NoticeState };

interface AdminNotice {
  id: string;
  kind: "news" | "problem";
  title: string;
  body: string;
  audience: "everyone" | string;
  severity: "normal" | "serious";
  startsAt: string;
  endsAt: string | null;
  state: NoticeState;
  emailedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Who the email would go to, counted now (for the "Also email everyone?" question). */
  recipients: number;
}

/**
 * Who a notice's email goes to: the one person it is for, or everyone with a live account (not deleted, not erased,
 * not one of the system users, a real sign-in).
 */
async function noticeRecipients(
  adminDb: Database,
  audienceUserId: string | null
): Promise<Array<{ email: string; name: string | null }>> {
  return adminDb
    .select({ email: users.email, name: users.name })
    .from(users)
    .where(
      and(
        isNull(users.deletedAt),
        isNull(users.erasedAt),
        like(users.clerkUserId, "user\\_%"),
        notInArray(users.id, [...PROTECTED_SYSTEM_USER_IDS]),
        audienceUserId ? eq(users.id, audienceUserId) : undefined
      )
    )
    .orderBy(asc(users.createdAt));
}

const noticeTarget = (req: { params: unknown }) => ({
  type: "notice",
  id: (req.params as { id?: string }).id ?? null,
});

export default async function adminNoticesRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  /** The person an email audience names, or undefined when no live account has it. */
  async function audienceId(audience: string): Promise<string | null | undefined> {
    if (audience === "everyone") return null;
    const [u] = await fastify.adminDb
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, audience), isNull(users.deletedAt)))
      .limit(1);
    return u?.id;
  }

  async function view(rows: NoticeRow[]): Promise<AdminNotice[]> {
    const ids = [...new Set(rows.map((r) => r.audienceUserId).filter((v): v is string => !!v))];
    const emails = new Map(
      ids.length
        ? (
            await fastify.adminDb
              .select({ id: users.id, email: users.email })
              .from(users)
              .where(inArray(users.id, ids))
          ).map((u) => [u.id, u.email])
        : []
    );
    const everyone = rows.some((r) => !r.audienceUserId)
      ? (await noticeRecipients(fastify.adminDb, null)).length
      : 0;
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as AdminNotice["kind"],
      title: r.title,
      body: r.body,
      audience: r.audienceUserId ? (emails.get(r.audienceUserId) ?? "one person") : "everyone",
      severity: r.severity as AdminNotice["severity"],
      startsAt: r.startsAt.toISOString(),
      endsAt: r.endsAt?.toISOString() ?? null,
      state: r.state,
      emailedAt: r.emailedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      recipients: r.audienceUserId ? 1 : everyone,
    }));
  }

  fastify.get(
    "/admin/notices",
    { preHandler: requirePlatformAdmin(fastify, { action: "admin.notices.list" }) },
    async () => {
      const rows = await fastify.adminDb
        .select(withState)
        .from(notices)
        .where(inArray(notices.kind, ["news", "problem"]))
        .orderBy(desc(notices.createdAt))
        .limit(100);
      return { notices: await view(rows) };
    }
  );

  fastify.post(
    "/admin/notices",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.notices.create",
        getMetadata: (req) => {
          const b = (req.body ?? {}) as Record<string, unknown>;
          return { kind: b.kind ?? null, title: b.title ?? null, severity: b.severity ?? null };
        },
      }),
    },
    async (request, reply) => {
      const parsed = createSchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: "invalid_request" });
      const d = parsed.data;
      const audienceUserId = await audienceId(d.audience);
      if (audienceUserId === undefined) return reply.status(400).send({ error: "unknown_person" });
      const [row] = await fastify.adminDb
        .insert(notices)
        .values({
          kind: d.kind,
          title: d.title,
          body: d.body,
          audienceUserId,
          severity: d.severity,
          ...(d.startsAt ? { startsAt: new Date(d.startsAt) } : {}),
          endsAt: d.endsAt ? new Date(d.endsAt) : null,
          createdBy: request.authUser!.id,
        })
        .returning(withState);
      return reply.status(201).send({ notice: (await view([row!]))[0] });
    }
  );

  fastify.patch(
    "/admin/notices/:id",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.notices.update",
        getTarget: noticeTarget,
        getMetadata: (req) => ({ fields: Object.keys((req.body ?? {}) as object) }),
      }),
    },
    async (request, reply) => {
      const p = idParam.safeParse(request.params);
      const parsed = patchSchema.safeParse(request.body ?? {});
      if (!p.success || !parsed.success)
        return reply.status(400).send({ error: "invalid_request" });
      const { audience, startsAt, endsAt, ...rest } = parsed.data;
      const set: PgUpdateSetSource<typeof notices> = { ...rest, updatedAt: new Date() };
      if (audience !== undefined) {
        const id = await audienceId(audience);
        if (id === undefined) return reply.status(400).send({ error: "unknown_person" });
        set.audienceUserId = id;
      }
      if (startsAt !== undefined) set.startsAt = startsAt ? new Date(startsAt) : sql`now()`;
      if (endsAt !== undefined) set.endsAt = endsAt ? new Date(endsAt) : null;
      const [row] = await fastify.adminDb
        .update(notices)
        .set(set)
        .where(and(eq(notices.id, p.data.id), inArray(notices.kind, ["news", "problem"])))
        .returning(withState);
      if (!row) return reply.status(404).send({ error: "not_found" });
      return { notice: (await view([row]))[0] };
    }
  );

  fastify.post(
    "/admin/notices/:id/end",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.notices.end",
        getTarget: noticeTarget,
      }),
    },
    async (request, reply) => {
      const p = idParam.safeParse(request.params);
      if (!p.success) return reply.status(400).send({ error: "invalid_request" });
      const [row] = await fastify.adminDb
        .update(notices)
        .set({ endsAt: sql`now()`, updatedAt: new Date() })
        .where(eq(notices.id, p.data.id))
        .returning(withState);
      if (!row) return reply.status(404).send({ error: "not_found" });
      return { notice: (await view([row]))[0] };
    }
  );

  fastify.post(
    "/admin/notices/:id/email",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.notices.email",
        getTarget: noticeTarget,
      }),
    },
    async (request, reply) => {
      const p = idParam.safeParse(request.params);
      if (!p.success) return reply.status(400).send({ error: "invalid_request" });
      // Claim the send in one statement, so two clicks (or two admins) can never email twice.
      const [n] = await fastify.adminDb
        .update(notices)
        .set({ emailedAt: new Date() })
        .where(
          and(
            eq(notices.id, p.data.id),
            eq(notices.severity, "serious"),
            inArray(notices.kind, ["news", "problem"]),
            isNull(notices.emailedAt),
            sql`(${notices.endsAt} IS NULL OR ${notices.endsAt} > now())`
          )
        )
        .returning();
      if (!n) return reply.status(409).send({ error: "not_emailable" });

      const people = await noticeRecipients(fastify.adminDb, n.audienceUserId);
      const result = await sendMailBatch(
        people.map((person) => {
          const mail = noticeEmail({ name: person.name, title: n.title, body: n.body });
          return { to: person.email, ...mail, html: textToHtml(mail.text) };
        })
      );
      // Nothing went: free the notice so the admin can try again once the mail key is set.
      if (result.sent === 0)
        await fastify.adminDb.update(notices).set({ emailedAt: null }).where(eq(notices.id, n.id));
      await adminAudit(fastify.adminDb, request, {
        action: "admin.notices.emailed",
        targetType: "notice",
        targetId: n.id,
        metadata: {
          recipients: people.length,
          sent: result.sent,
          failed: result.failed,
          noKey: result.noKey,
        },
      });
      return {
        recipients: people.length,
        sent: result.sent,
        failed: result.failed,
        noKey: result.noKey,
      };
    }
  );
}
