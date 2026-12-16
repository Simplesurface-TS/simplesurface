/**
 * POST /user/account/delete — self-serve account deletion (#23).
 *
 * The caller's own Clerk identity is deleted via the Clerk backend API.
 * That delete fires Clerk's `user.deleted` webhook (routes/webhooks/
 * clerk.ts), which runs the SAME `eraseUser` engine as the admin
 * on-demand route and the daily OIDC cron backstop — this endpoint does
 * NOT call `eraseUser` itself, so erasure inherits #22's cancel-first
 * RazorPay cancellation and #24's trial re-farming guard for free.
 *
 * Requires a typed "DELETE" confirmation in the body — the client-side
 * warning (unused-credit forfeiture, irreversibility) gates the button,
 * this is the server-side backstop against a replayed/scripted call.
 *
 * Standard authenticate gate, no admin requirement — every signed-in
 * user may delete their own account.
 */
import { createClerkClient } from "@clerk/backend";
import { z } from "zod";
import type { FastifyInstance } from "fastify";

/** Override seam for tests — production builds a real Clerk client from CLERK_SECRET_KEY. */
export interface UserAccountOptions {
  deleteClerkUser?: (clerkUserId: string) => Promise<unknown>;
}

const bodySchema = z.object({
  confirm: z.literal("DELETE"),
});

export default async function userAccountRoutes(
  fastify: FastifyInstance,
  opts: UserAccountOptions = {}
): Promise<void> {
  fastify.addHook("onRequest", fastify.authenticate);

  const deleteClerkUser =
    opts.deleteClerkUser ??
    (async (clerkUserId: string) => {
      const secretKey = process.env.CLERK_SECRET_KEY;
      if (!secretKey) {
        throw new Error("CLERK_SECRET_KEY is not set");
      }
      return createClerkClient({ secretKey }).users.deleteUser(clerkUserId);
    });

  fastify.post("/user/account/delete", async (request, reply) => {
    const parsed = bodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: "confirmation_required" });
    }

    const clerkUserId = request.authUser!.clerkUserId;

    try {
      await deleteClerkUser(clerkUserId);
    } catch (err) {
      request.log.error(
        { err, userId: request.authUser!.id },
        "self-serve account delete: Clerk identity deletion failed"
      );
      return reply.status(502).send({ error: "delete_failed" });
    }

    request.log.info(
      { event: "self_serve_account_delete_requested", userId: request.authUser!.id },
      "user requested self-serve account deletion; erasure will run via the user.deleted webhook"
    );

    return reply.send({ ok: true });
  });
}
