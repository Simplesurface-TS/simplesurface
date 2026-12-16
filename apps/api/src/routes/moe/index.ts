import type { FastifyInstance } from "fastify";
import { registerOrchestratorRoute } from "./orchestrator.js";
import { registerResumeRoute } from "./resume.js";
import { registerCancelRoute } from "./cancel.js";
import { registerFileRoutes } from "./file.js";
import { registerFilesRoutes } from "./files.js";
// feat/workflows: workflow jobs (Start, Stop, the card's poll).
import { registerWorkflowJobsRoutes } from "./workflow-jobs.js";
import { registerTiersRoute } from "./tiers.js";
import { registerSuggestionRoutes } from "./suggestions.js";
import { registerEditOutcomeRoute } from "./edit-outcome.js";
import { registerCanvasOutcomeRoute } from "./canvas-outcome.js";

export default async function moeRoutes(fastify: FastifyInstance) {
  await registerOrchestratorRoute(fastify);
  // Inc 8.7 — read-only SSE replay/resume route (gated on Redis +
  // MOE_SSE_RESUME; returns 503 resume_unavailable otherwise).
  await registerResumeRoute(fastify);
  // Inc 8.7b — explicit cross-instance run cancel (grace-keepalive era; same
  // gate). With grace off, closing the socket already cancels, so this 503s.
  await registerCancelRoute(fastify);
  // Filing (LEAD-CONTRACT.md Appendix F): Moe files chat answers into the thread's report as the analyst explores.
  await registerFileRoutes(fastify);
  // The Document Engine (LEAD-CONTRACT.md §3): offers, file jobs, Stop.
  await registerFilesRoutes(fastify);
  // Workflow jobs (feat/workflows): the Start card's Start, Stop, Not now and poll.
  await registerWorkflowJobsRoutes(fastify);
  // The tiers a chat can run on, as the chat's switch shows them.
  await registerTiersRoute(fastify);
  // Suggestion chips in the workspace's empty document panel and on Home (the next-questions engine, billed).
  await registerSuggestionRoutes(fastify);
  // What the editor did with Moe's edit of a DOCX (edit_file), reported by the page and kept on the chat.
  await registerEditOutcomeRoute(fastify);
  // H4: what the page did with a block Moe placed or changed, told to the turn that made it.
  await registerCanvasOutcomeRoute(fastify);
}
