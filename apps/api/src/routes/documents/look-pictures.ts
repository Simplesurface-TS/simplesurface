/**
 * W1-E, the Styles picker's pictures (simpleslides/look-pictures.ts):
 *
 *   GET /documents/simpleslides/looks/:id/pictures/:n?v=<version>   any signed-in user → image/png (n: 1, 2 or 3)
 *
 * A Bench Style (`classic`, `editorial`, …) is everyone's: any signed-in user may see its pictures, unless it is a
 * draft (404 for everyone). A workspace Style
 * (`ws-<uuid>`, read from a user's template) is its workspace's: only a member sees its pictures, drawn from its own
 * row; anyone else gets 404, as for a Style that does not exist (lib/authz.ts never says 403 for a workspace's things).
 *
 * The first request for a Style's pictures draws them (one render for the three); later ones are served from the file
 * store. No pictures (no renderer, a failed render): 404 `no_pictures`, and the web keeps the Style's colour strip. A
 * URL whose `v` is the Style's current version is cached by the browser for a day; any other is not.
 *
 * Authenticated like routes/images/index.ts: `fastify.authenticate`, then the workspace check under RLS.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { eq } from "drizzle-orm";
import { workspaceLooks } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { getWorkspaceRole } from "../../lib/authz.js";
import { lookRecord } from "../../simpleslides/bench/looks.js";
import {
  inWorkspaceLooks,
  isWorkspaceLookId,
  loadWorkspaceLooks,
  rowIdOf,
  type WorkspaceLook,
} from "../../simpleslides/bench/workspace-looks.js";
import { LOOK_PICTURES, lookPictureVersion } from "../../simpleslides/look-picture-urls.js";
import {
  lookPicture,
  lookPictureDeps,
  type LookPictureDeps,
} from "../../simpleslides/look-pictures.js";

/** A workspace Style the caller may see, with the rest of its workspace's Styles; null when they may not. */
type WorkspaceLookFor = (
  request: FastifyRequest,
  id: string
) => Promise<{ workspaceId: string; look: WorkspaceLook; looks: WorkspaceLook[] } | null>;

/** A picture's number as its URL spells it: one digit, 1 to LOOK_PICTURES. */
const PICTURE_N = new RegExp(`^[1-${LOOK_PICTURES}]$`);

export type LookPicturesRouteOptions = {
  /** Tests inject a fake renderer and store. */
  deps?: LookPictureDeps;
  /** Tests inject the workspace check. */
  workspaceLookFor?: WorkspaceLookFor;
};

export default async function lookPicturesRoutes(
  fastify: FastifyInstance,
  opts: LookPicturesRouteOptions = {}
) {
  const deps = opts.deps ?? lookPictureDeps;

  /** The row's workspace, then the caller's membership of it, under RLS (a non-member never sees the row). */
  const workspaceLookFor: WorkspaceLookFor =
    opts.workspaceLookFor ??
    (async (request, id) => {
      const rowId = rowIdOf(id);
      if (!rowId) return null;
      const { id: userId, activeOrgId: orgId } = request.authUser!;
      return withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [row] = await tx
          .select({ workspaceId: workspaceLooks.workspaceId })
          .from(workspaceLooks)
          .where(eq(workspaceLooks.id, rowId))
          .limit(1);
        if (!row || !(await getWorkspaceRole(tx, row.workspaceId, userId))) return null;
        const looks = await loadWorkspaceLooks(tx, row.workspaceId);
        const look = looks.find((l) => l.id === id);
        return look ? { workspaceId: row.workspaceId, look, looks } : null;
      });
    });

  fastify.get<{ Params: { id: string; n: string }; Querystring: { v?: string } }>(
    "/documents/simpleslides/looks/:id/pictures/:n",
    { onRequest: [fastify.authenticate] },
    async (request, reply) => {
      const { id } = request.params;
      // One spelling per picture (never `1.0`, `0x1`): one cache key, one URL.
      if (!PICTURE_N.test(request.params.n))
        return reply.status(404).send({ error: "look_not_found" });
      const n = Number(request.params.n);
      const log = request.log;

      let png: Buffer | null;
      let version: string;
      if (isWorkspaceLookId(id)) {
        const found = await workspaceLookFor(request, id);
        if (!found) return reply.status(404).send({ error: "look_not_found" });
        const { look } = found;
        version = lookPictureVersion(look.rec);
        // Drawn in its workspace's scope, as a deck in it is.
        png = await inWorkspaceLooks(found.workspaceId, found.looks, () =>
          lookPicture({ id, rec: look.rec, logo: look.logo }, n, deps, log)
        );
      } else {
        const rec = lookRecord(id);
        // A Bench draft is not released: its summary shows the strip, and its pictures are not drawn for anyone.
        if (!rec || rec.draft) return reply.status(404).send({ error: "look_not_found" });
        version = lookPictureVersion(rec);
        png = await lookPicture({ id, rec }, n, deps, log);
      }

      if (!png) return reply.status(404).send({ error: "no_pictures" });
      reply.header(
        "cache-control",
        request.query.v === version ? "private, max-age=86400, immutable" : "private, no-cache"
      );
      return reply.type("image/png").send(png);
    }
  );
}
