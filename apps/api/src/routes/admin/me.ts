/**
 * GET /admin/me — Sprint 19 (Admin role) PR 1.
 *
 * The frontend's auth gate. The (admin) route group's layout hits
 * this endpoint on every mount: a 200 with `{ isAdmin: true, … }`
 * means "render the admin shell"; a 403 (or any non-200) means
 * "redirect to /dashboard".
 *
 * The endpoint exists separately from `GET /admin/users` (the
 * legacy admin route) because:
 *
 *   1. The gate question is "is the caller an admin?", not
 *      "give me admin data". A success body of `{ isAdmin: true }`
 *      is the smallest payload that answers it.
 *   2. We never want to leak any other admin's data through this
 *      endpoint — even if the caller IS an admin, the body
 *      reports the CALLER's identity only.
 *   3. The audit row written by `requirePlatformAdmin` (action
 *      `admin.me.view`) is the canonical "this admin opened the
 *      admin surface" event. Operators can grep Cloud Logging for
 *      `admin.me.view` to see every admin-shell mount.
 *
 * The 403 branch is the load-bearing one — non-admin calls produce
 * the same `{ error: "admin_required" }` shape every other admin
 * route returns. That shape is what the frontend layout switches on.
 */

import type { FastifyInstance } from "fastify";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";

export default async function adminMeRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get(
    "/admin/me",
    { preHandler: requirePlatformAdmin(fastify, { action: "admin.me.view" }) },
    async (request) => {
      // `requirePlatformAdmin` has already verified `authUser` is
      // populated and the caller is an admin. The non-null assertion
      // is therefore safe — if we reach this body, the gate passed.
      const auth = request.authUser!;
      return {
        isAdmin: true,
        userId: auth.id,
        email: auth.email,
        name: auth.displayName,
      };
    }
  );
}
