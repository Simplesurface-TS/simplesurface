/**
 * simplesheets in the web app (phase 1):
 *
 *   GET /documents/simplesheets/lines   → copy:simplesheet.WEB as the Bench has it (the web starts from the shared
 *                                         defaults until it answers)
 *
 * Which xlsx is a simplesheet rides on the documents themselves (`simplesheet: true`, routes/documents/index.ts); its
 * versions and restore are every file's (routes/documents/simpleslides.ts).
 */
import type { FastifyPluginAsync } from "fastify";
import { simplesheetWebLines } from "../../sheets/web-lines.js";

const simplesheetsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get("/documents/simplesheets/lines", { onRequest: [fastify.authenticate] }, async () =>
    simplesheetWebLines()
  );
};

export default simplesheetsRoutes;
