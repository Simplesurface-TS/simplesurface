/**
 * POC: compile an uploaded methodology zip (Genspark-style) or a PPTX
 * into a Classic-capable skill draft + slot map, and optionally seed a
 * firstOutline deck offer into the admin's own chat. Admin-only, not in nav.
 * Does not publish to Bench.
 *
 *   POST /admin/lab/template-reader/compile  multipart file=zip|pptx
 *   POST /admin/lab/template-reader/seed     JSON { thread, title?, outlineSeed, slots? }
 *   POST /admin/lab/template-reader/seed-jobs  Experiment 2: neutral titles + lab layout on rows
 *   POST /admin/lab/template-reader/clone-make  Clone researched offer → Make (skill / skillClear)
 *   GET  /admin/lab/template-reader/grade?jobId=  Grade labPlanned vs slots (+ look carried, from the file)
 */

import multipart from "@fastify/multipart";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { withRLS } from "../../db/with-rls.js";
import { compileTemplatePptx } from "../../template-reader/compile-pptx.js";
import { compileTemplateZip } from "../../template-reader/compile.js";
import {
  capSkillMarkdown,
  outlineInFromCompile,
  outlineInFromJobSeed,
  parseThreadId,
  type OutlineSeedRow,
} from "../../template-reader/seed-outline.js";
import { gradePlannedVsSlots, type LabPlannedRow } from "../../template-reader/lab-grade.js";
import { checkLookCarried, type LookCheck } from "../../template-reader/lab-look-check.js";
import {
  coverageOf,
  gradeByPick,
  libraryOf,
  type PickRow,
} from "../../template-reader/lab-structure.js";
import { planOf } from "../../slide-maker/plan-file.js";
import {
  applyLabTemplateToOutline,
  capLabTemplate,
  labTemplateFromCompile,
  summarizeLabVerify,
  thinOfFilledSlide,
  type LabVerifyRow,
} from "../../template-reader/lab-template.js";
import type { SlotMapping } from "../../template-reader/types.js";
import type { OutlineIn } from "../../document-agents/deck-material.js";
import { appendMessage } from "../moe/persistence.js";
import { loadThread } from "../moe/update-store.js";
import { dbFileServices, offerForThread } from "../moe/files.js";
import { createOffer, startJob, type Refusal } from "../../lib/file-jobs.js";

const MAX_FILE_BYTES = 20 * 1024 * 1024;

function kindOf(filename: string, mime: string): "zip" | "pptx" | null {
  if (/\.pptx$/i.test(filename) || /presentationml|powerpoint/i.test(mime)) return "pptx";
  if (
    /\.zip$/i.test(filename) ||
    mime === "application/zip" ||
    mime === "application/x-zip-compressed"
  )
    return "zip";
  return null;
}

type Ctx = { userId: string; orgId: string | null; orgRole?: string | null };

function ctxOf(request: FastifyRequest): Ctx {
  return {
    userId: request.authUser!.id,
    orgId: request.authUser!.activeOrgId ?? null,
    orgRole: request.authUser!.activeOrgRole ?? null,
  };
}

const isRefusal = (x: unknown): x is Refusal =>
  !!x && typeof x === "object" && typeof (x as Refusal).status === "number";

type JobRow = NonNullable<
  Awaited<ReturnType<ReturnType<typeof dbFileServices>["store"]["getJob"]>>
>;

/**
 * What a finished lab job is graded on, by code from its file: the arm it ran (none / template / forced), the look
 * check (against the record's look tokens, else the tokens posted with the grade: a none job has no record, and its
 * classic deck is still held against the template), and the structure (each drawn slide vs the template slide it
 * picked, and the library's coverage) when the record is a library.
 */
async function gradeFromFile(
  svc: ReturnType<typeof dbFileServices>,
  job: JobRow,
  posted: Record<string, string> | undefined,
  postedFrame?: Record<string, string>
): Promise<{
  arm: "none" | "template" | "forced";
  look: LookCheck | null;
  lookAgainst: "record" | "posted" | null;
  structure: {
    rows: PickRow[];
    coverage: ReturnType<typeof coverageOf>;
    summary: ReturnType<typeof summarizeLabVerify>;
  } | null;
}> {
  const record = (() => {
    try {
      const raw = job.detail.answers.labTemplate;
      return raw ? capLabTemplate(JSON.parse(raw)) : undefined;
    } catch {
      return undefined;
    }
  })();
  const arm = !record ? "none" : job.detail.answers.labForceLayout === "1" ? "forced" : "template";
  const tokens = record?.theme ?? posted;
  // The frame the deck is held to: the record's (the arm that drew in it), else the template's as posted.
  const frameTokens = record?.frame ?? postedFrame;
  const lookAgainst = record?.theme ? "record" : posted ? "posted" : null;
  try {
    if (!job.resultDocumentId || !svc.readDocument)
      return { arm, look: null, lookAgainst, structure: null };
    const bytes = await svc.readDocument(job.workspaceId, job.resultDocumentId);
    if (!bytes) return { arm, look: null, lookAgainst, structure: null };
    const look = tokens ? checkLookCarried(new Uint8Array(bytes), tokens, frameTokens) : null;
    const library = libraryOf(record);
    const plan = library.length ? planOf(bytes)?.plan : undefined;
    const rows = plan
      ? gradeByPick({
          slides: plan.slides.map((x) => ({ planned: x.planned, slide: x.slide })),
          library,
          forced: arm === "forced",
          thin: thinOfFilledSlide,
        })
      : null;
    return {
      arm,
      look,
      lookAgainst,
      structure: rows
        ? { rows, coverage: coverageOf(rows, library), summary: summarizeLabVerify(rows) }
        : null,
    };
  } catch {
    return { arm, look: null, lookAgainst, structure: null };
  }
}

type CloneArm = "none" | "template" | "forced";
const isCloneArm = (x: unknown): x is CloneArm =>
  x === "none" || x === "template" || x === "forced";

export default async function adminTemplateReaderRoutes(fastify: FastifyInstance) {
  await fastify.register(multipart, {
    limits: { fileSize: MAX_FILE_BYTES, files: 1 },
  });

  fastify.addHook("onRequest", fastify.authenticate);

  fastify.post(
    "/admin/lab/template-reader/compile",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.lab.template_reader.compile",
        getMetadata: () => ({ poc: true }),
      }),
    },
    async (request, reply) => {
      const data = await request.file();
      if (!data) {
        return reply.status(400).send({ error: "file_required" });
      }
      const name = data.filename || "upload.bin";
      const kind = kindOf(name, data.mimetype || "");
      if (!kind) {
        return reply.status(400).send({
          error: "unsupported_file",
          hint: "Upload a Genspark-style .zip (SKILL.md + HTML deck) or a .pptx.",
          filename: name,
        });
      }

      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of data.file) {
        total += chunk.length;
        if (total > MAX_FILE_BYTES) {
          return reply.status(413).send({ error: "file_too_large" });
        }
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const bytes = new Uint8Array(Buffer.concat(chunks));

      try {
        const result =
          kind === "pptx"
            ? await compileTemplatePptx(bytes, name)
            : await compileTemplateZip(bytes);
        return {
          ok: true,
          sourceFilename: name,
          sourceKind: kind,
          interpretation: result.interpretation,
          model: result.interpretationModel ?? null,
          result,
        };
      } catch (err) {
        const code = err instanceof Error ? err.message : "compile_failed";
        if (code === "zip_missing_skill_md") {
          return reply.status(400).send({
            error: code,
            hint: "Zip must contain SKILL.md (Genspark-style skill pack).",
          });
        }
        if (code === "pptx_no_slides") {
          return reply.status(400).send({
            error: code,
            hint: "PPTX had no readable slides.",
          });
        }
        request.log.error({ err }, "template-reader compile failed");
        return reply.status(500).send({ error: "compile_failed" });
      }
    }
  );

  /**
   * Seed a firstOutline deck offer into the caller's own chat thread (same createOffer
   * + file_offer segment path as make_file). Optional skillMarkdown rides on the offer
   * into Make as a one-run Classic overlay — never Bench-published.
   */
  fastify.post<{
    Body: {
      thread?: string;
      threadId?: string;
      title?: string;
      outlineSeed?: OutlineSeedRow[];
      slots?: SlotMapping[];
      /** Genre skill draft from compile; applied on Make when applySkill is not false. */
      skillMarkdown?: string;
      /** Default true: store skillMarkdown on the offer for this deck's Make. */
      applySkill?: boolean;
      themeTokens?: Record<string, string>;
      /** The template's frame tokens (compile result, template-frame.ts): carried on the record beside the look's. */
      frameTokens?: Record<string, string>;
      disciplines?: string[];
      corePrinciple?: string | null;
    };
  }>(
    "/admin/lab/template-reader/seed",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.lab.template_reader.seed",
        getMetadata: () => ({ poc: true }),
      }),
    },
    async (request, reply) => {
      const body = request.body ?? {};
      const threadId = parseThreadId(body.thread ?? body.threadId ?? "");
      if (!threadId) {
        return reply.status(400).send({
          error: "thread_required",
          hint: "Paste a workspace chat URL or the thread (run) UUID you own.",
        });
      }

      const outlineSeed = Array.isArray(body.outlineSeed) ? body.outlineSeed : [];
      const slots = Array.isArray(body.slots) ? body.slots : undefined;
      const outline = outlineInFromCompile({ outlineSeed, slots });
      if (!outline.length) {
        return reply.status(400).send({
          error: "outline_empty",
          hint: "No after-cover outline rows to seed (cover-only or empty seed).",
        });
      }

      const ctx = ctxOf(request);
      const thread = await loadThread(fastify.db, ctx, threadId);
      if (!thread) {
        return reply.status(404).send({
          error: "thread_not_found",
          hint: "Thread not found, or it is not your chat (seed only works on chats you own).",
        });
      }

      const access = await withRLS(fastify.db, ctx, (tx) =>
        requireWorkspaceAccess(tx, reply, thread.workspaceId, ctx.userId, { minRole: "editor" })
      );
      if (!access) return;

      const title =
        typeof body.title === "string" && body.title.trim()
          ? body.title.trim().slice(0, 200)
          : undefined;

      const applySkill = body.applySkill !== false;
      const capped = applySkill
        ? capSkillMarkdown(typeof body.skillMarkdown === "string" ? body.skillMarkdown : undefined)
        : { text: undefined as string | undefined, truncated: false };

      const labTemplate = labTemplateFromCompile({
        name: title ?? "template",
        slots: slots ?? [],
        themeTokens:
          body.themeTokens &&
          typeof body.themeTokens === "object" &&
          !Array.isArray(body.themeTokens)
            ? (body.themeTokens as Record<string, string>)
            : undefined,
        frameTokens:
          body.frameTokens &&
          typeof body.frameTokens === "object" &&
          !Array.isArray(body.frameTokens)
            ? (body.frameTokens as Record<string, string>)
            : undefined,
        disciplines: Array.isArray(body.disciplines)
          ? body.disciplines.filter((x): x is string => typeof x === "string")
          : undefined,
        corePrinciple: typeof body.corePrinciple === "string" ? body.corePrinciple : null,
      });

      const svc = dbFileServices(fastify, ctx);
      const out = await offerForThread(
        svc,
        {
          threadId,
          workspaceId: thread.workspaceId,
          documentId: null,
          userId: ctx.userId,
          tier: thread.tier,
        },
        "pptx",
        null,
        {
          outline,
          firstOutline: true,
          ...(labTemplate.slides.length ? { labTemplate } : {}),
          ...(title ? { title } : {}),
          ...(capped.text ? { skillMarkdown: capped.text } : {}),
        }
      );

      if (isRefusal(out)) {
        return reply.status(out.status).send({
          error: out.error,
          message: out.message,
          ...(out.extra ?? {}),
        });
      }

      try {
        await appendMessage(fastify.db, ctx, {
          runId: threadId,
          role: "assistant",
          segments: [{ type: "file_offer", offerId: out.offerId }],
        });
      } catch (err) {
        request.log.error(
          { err, threadId, offerId: out.offerId },
          "template-reader seed: file_offer segment not saved"
        );
      }

      const openPath = `/workspace/${thread.workspaceId}`;
      const skillApplied = !!capped.text;
      return {
        ok: true,
        offerId: out.offerId,
        workspaceId: thread.workspaceId,
        threadId,
        openPath,
        rowCount: outline.length,
        firstOutline: true as const,
        skillApplied,
        skillTruncated: capped.truncated,
        note: skillApplied
          ? `Skill draft rides this offer into Make (Classic overlay, not Bench)${capped.truncated ? "; truncated to 12k chars" : ""}. Sign off → Research it → then Make slides.`
          : "Skill draft not applied. In the chat: sign off → Research it → then Make slides.",
      };
    }
  );

  /**
   * Experiment 2 seed: neutral job titles + labSkeleton/labBlocks/labNeeds on rows.
   * Still firstOutline → Research → Make; structural signal is layout-on-rows (not skill prose).
   */
  fastify.post<{
    Body: {
      thread?: string;
      threadId?: string;
      title?: string;
      outlineSeed?: OutlineSeedRow[];
      slots?: SlotMapping[];
      skillMarkdown?: string;
      applySkill?: boolean;
      themeTokens?: Record<string, string>;
      /** The template's frame tokens (compile result, template-frame.ts): carried on the record beside the look's. */
      frameTokens?: Record<string, string>;
      disciplines?: string[];
      corePrinciple?: string | null;
      /** Rows to seed (default 12, the storyline of the template kept in its order). */
      rows?: number;
    };
  }>(
    "/admin/lab/template-reader/seed-jobs",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.lab.template_reader.seed_jobs",
        getMetadata: () => ({ poc: true }),
      }),
    },
    async (request, reply) => {
      const body = request.body ?? {};
      const threadId = parseThreadId(body.thread ?? body.threadId ?? "");
      if (!threadId) {
        return reply.status(400).send({
          error: "thread_required",
          hint: "Paste a workspace chat URL or the thread (run) UUID you own.",
        });
      }

      const outlineSeed = Array.isArray(body.outlineSeed) ? body.outlineSeed : [];
      const slots = Array.isArray(body.slots) ? body.slots : undefined;
      // The analyst's deck, not the template's slide count: `rows` (default 12) slides of its storyline.
      const rowsWanted =
        typeof body.rows === "number" && Number.isFinite(body.rows) ? Math.round(body.rows) : 12;
      const outline = outlineInFromJobSeed({ outlineSeed, slots, max: rowsWanted });
      if (!outline.length) {
        return reply.status(400).send({
          error: "outline_empty",
          hint: "No after-cover outline rows to seed (cover-only or empty seed).",
        });
      }

      const ctx = ctxOf(request);
      const thread = await loadThread(fastify.db, ctx, threadId);
      if (!thread) {
        return reply.status(404).send({
          error: "thread_not_found",
          hint: "Thread not found, or it is not your chat (seed only works on chats you own).",
        });
      }

      const access = await withRLS(fastify.db, ctx, (tx) =>
        requireWorkspaceAccess(tx, reply, thread.workspaceId, ctx.userId, { minRole: "editor" })
      );
      if (!access) return;

      const title =
        typeof body.title === "string" && body.title.trim()
          ? body.title.trim().slice(0, 200)
          : undefined;

      // Experiment 2 default: no skill prose (layout on rows is the signal). Opt-in applySkill still allowed.
      const applySkill = body.applySkill === true;
      const capped = applySkill
        ? capSkillMarkdown(typeof body.skillMarkdown === "string" ? body.skillMarkdown : undefined)
        : { text: undefined as string | undefined, truncated: false };

      // One template record for the deck: layouts, message kinds, evidence, theme, house rules.
      const labTemplate = labTemplateFromCompile({
        name: title ?? "template",
        slots: slots ?? [],
        themeTokens:
          body.themeTokens &&
          typeof body.themeTokens === "object" &&
          !Array.isArray(body.themeTokens)
            ? (body.themeTokens as Record<string, string>)
            : undefined,
        frameTokens:
          body.frameTokens &&
          typeof body.frameTokens === "object" &&
          !Array.isArray(body.frameTokens)
            ? (body.frameTokens as Record<string, string>)
            : undefined,
        disciplines: Array.isArray(body.disciplines)
          ? body.disciplines.filter((x): x is string => typeof x === "string")
          : undefined,
        corePrinciple: typeof body.corePrinciple === "string" ? body.corePrinciple : null,
      });

      const svc = dbFileServices(fastify, ctx);
      const out = await offerForThread(
        svc,
        {
          threadId,
          workspaceId: thread.workspaceId,
          documentId: null,
          userId: ctx.userId,
          tier: thread.tier,
        },
        "pptx",
        null,
        {
          outline,
          firstOutline: true,
          ...(labTemplate.slides.length ? { labTemplate } : {}),
          ...(title ? { title } : {}),
          ...(capped.text ? { skillMarkdown: capped.text } : {}),
          ...(!capped.text ? { skillClear: true as const } : {}),
        }
      );

      if (isRefusal(out)) {
        return reply.status(out.status).send({
          error: out.error,
          message: out.message,
          ...(out.extra ?? {}),
        });
      }

      try {
        await appendMessage(fastify.db, ctx, {
          runId: threadId,
          role: "assistant",
          segments: [{ type: "file_offer", offerId: out.offerId }],
        });
      } catch (err) {
        request.log.error(
          { err, threadId, offerId: out.offerId },
          "template-reader seed-jobs: file_offer segment not saved"
        );
      }

      const openPath = `/workspace/${thread.workspaceId}`;
      const withLayout = outline.filter((r) => r.labSkeleton || r.labBlocks?.length).length;
      return {
        ok: true,
        offerId: out.offerId,
        workspaceId: thread.workspaceId,
        threadId,
        openPath,
        rowCount: outline.length,
        firstOutline: true as const,
        jobTitles: true as const,
        layoutOnRows: withLayout,
        labTemplateSlides: labTemplate.slides.length,
        skillApplied: !!capped.text,
        skillTruncated: capped.truncated,
        note: `Seeded ${outline.length} job-title rows (${withLayout} with lab layout; template record ${labTemplate.slides.length} slides). Sign off → Research → then clone-make (arms none / template / forced).`,
      };
    }
  );

  /**
   * Clone a researched pptx offer onto the same thread as a ready-to-Make card (no firstOutline): exact copies of one
   * researched card, one per arm, so the arms differ only in what the lab adds.
   *   none      no lab record at all (labClear: inherits none either): a normal classic Make, the baseline
   *   template  the record as built: look + structure as the default, the planner picks or departs with why
   *   forced    the record, and each row drawn in its picked (or default) template layout
   * `arms` makes and starts one clone per arm in turn (each started before the next is placed, so none replaces
   * another) and returns each arm's offer and job. Without `arms`: one clone, as before (labForceLayout = forced).
   * Every clone takes the same neutral title (it is printed on the deck): never the arm's name.
   */
  fastify.post<{
    Body: {
      sourceOfferId?: string;
      title?: string;
      skillMarkdown?: string | null;
      skillClear?: boolean;
      /** Third arm: force each row's labSkeleton/labBlocks after the planner. */
      labForceLayout?: boolean;
      arm?: CloneArm;
      arms?: CloneArm[];
      start?: boolean;
    };
  }>(
    "/admin/lab/template-reader/clone-make",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.lab.template_reader.clone_make",
        getMetadata: () => ({ poc: true }),
      }),
    },
    async (request, reply) => {
      const body = request.body ?? {};
      const sourceOfferId = typeof body.sourceOfferId === "string" ? body.sourceOfferId.trim() : "";
      if (!sourceOfferId) {
        return reply.status(400).send({ error: "source_offer_required" });
      }

      const ctx = ctxOf(request);
      const svc = dbFileServices(fastify, ctx);
      const source = await svc.store.getOffer(sourceOfferId);
      if (!source || source.format !== "pptx") {
        return reply.status(404).send({ error: "offer_not_found" });
      }
      if (source.detail.hints?.edit) {
        return reply.status(400).send({
          error: "not_new_deck",
          hint: "clone-make only clones a new-deck outline offer, not a change card.",
        });
      }

      const access = await withRLS(fastify.db, ctx, (tx) =>
        requireWorkspaceAccess(tx, reply, source.workspaceId, ctx.userId, { minRole: "editor" })
      );
      if (!access) return;

      const stored = source.detail.outline ?? [];
      const hintRows = source.detail.hints?.outline ?? [];
      const labTemplate = source.detail.hints?.labTemplate;
      const outline: OutlineIn[] = applyLabTemplateToOutline(
        stored.map((r, i) => {
          const lab = hintRows[i];
          return {
            title: r.title,
            from: r.from,
            ...(r.message ? { message: r.message } : {}),
            ...(lab?.labSkeleton ? { labSkeleton: lab.labSkeleton } : {}),
            ...(lab?.labBlocks?.length ? { labBlocks: lab.labBlocks } : {}),
            ...(lab?.labNeeds?.trim() ? { labNeeds: lab.labNeeds.trim() } : {}),
          };
        }),
        labTemplate
      );
      if (!outline.length) {
        return reply.status(400).send({
          error: "outline_empty",
          hint: "Source offer has no outline rows.",
        });
      }
      const usable = outline.filter(
        (r) =>
          (r.from.answers?.length ?? 0) > 0 ||
          (r.from.parts?.length ?? 0) > 0 ||
          (r.from.answerParts?.length ?? 0) > 0 ||
          (r.from.files?.length ?? 0) > 0
      );
      if (!usable.length) {
        return reply.status(400).send({
          error: "not_researched",
          hint: "Source rows have no usable from (Research first, then clone-make).",
        });
      }

      const title =
        typeof body.title === "string" && body.title.trim()
          ? body.title.trim().slice(0, 200)
          : (source.detail.title ?? source.detail.documentTitle).slice(0, 200);

      const arms = Array.isArray(body.arms) ? body.arms.filter(isCloneArm).slice(0, 3) : [];
      if (Array.isArray(body.arms) && !arms.length) {
        return reply
          .status(400)
          .send({ error: "arms_invalid", hint: 'arms: ["none", "template", "forced"]' });
      }

      /** One clone in one arm: placed on the thread, then started when asked. */
      const cloneOne = async (arm: CloneArm, start: boolean) => {
        const forceLayout = arm === "forced";
        const skillClear =
          arm !== "template" || body.skillClear === true || body.skillMarkdown === null;
        const capped = !skillClear
          ? capSkillMarkdown(
              typeof body.skillMarkdown === "string" ? body.skillMarkdown : undefined
            )
          : { text: undefined as string | undefined, truncated: false };
        // none: the rows as Moe's card holds them, with no lab layout on any row.
        const rows: OutlineIn[] =
          arm === "none"
            ? outline.map((r) => ({
                title: r.title,
                from: r.from,
                ...(r.message ? { message: r.message } : {}),
              }))
            : outline;
        const out = await createOffer(svc, {
          threadId: source.threadId,
          workspaceId: source.workspaceId,
          userId: ctx.userId,
          documentId: source.detail.deckDocumentId ?? null,
          format: "pptx",
          request: { what: "slides" },
          tier: source.tier,
          hints: {
            outline: rows,
            title,
            // Carry the one template record from the researched source (never rebuild); none: no record at all.
            ...(arm !== "none" && labTemplate ? { labTemplate } : {}),
            ...(arm === "none" ? { labClear: true as const } : {}),
            ...(capped.text ? { skillMarkdown: capped.text } : {}),
            ...(skillClear || !capped.text ? { skillClear: true as const } : {}),
            ...(forceLayout ? { labForceLayout: true as const } : {}),
          },
        });
        if (isRefusal(out)) return { arm, refusal: out };
        try {
          await appendMessage(fastify.db, ctx, {
            runId: source.threadId,
            role: "assistant",
            segments: [{ type: "file_offer", offerId: out.offerId }],
          });
        } catch (err) {
          request.log.error(
            { err, threadId: source.threadId, offerId: out.offerId },
            "template-reader clone-make: file_offer segment not saved"
          );
        }
        let jobId: string | null = null;
        let startError: { error: string; message: string } | null = null;
        if (start) {
          const started = await startJob(svc, out.offerId, {
            userId: ctx.userId,
            answers: {},
            onlyPartsWithMaterial: false,
          });
          if (isRefusal(started)) startError = { error: started.error, message: started.message };
          else {
            jobId = started.id;
            try {
              await appendMessage(fastify.db, ctx, {
                runId: source.threadId,
                role: "assistant",
                segments: [{ type: "file_job", jobId }],
              });
            } catch (err) {
              request.log.error(
                { err, threadId: source.threadId, jobId },
                "template-reader clone-make: file_job segment not saved"
              );
            }
          }
        }
        return {
          arm,
          offerId: out.offerId,
          jobId,
          ...(startError ? { startError: startError.error, startMessage: startError.message } : {}),
          skillApplied: !!capped.text,
          skillClear: skillClear || !capped.text,
          skillTruncated: capped.truncated,
          labForceLayout: forceLayout,
          labTemplate: arm !== "none" && !!labTemplate,
        };
      };

      if (arms.length) {
        // Each arm is started before the next is placed: an open clone would be replaced by the next one.
        const made = [];
        for (const arm of arms) made.push(await cloneOne(arm, true));
        return {
          ok: true,
          threadId: source.threadId,
          workspaceId: source.workspaceId,
          openPath: `/workspace/${source.workspaceId}`,
          rowCount: outline.length,
          title,
          arms: made.map((m) =>
            "refusal" in m && m.refusal
              ? { arm: m.arm, error: m.refusal.error, message: m.refusal.message }
              : m
          ),
        };
      }

      const arm: CloneArm = isCloneArm(body.arm)
        ? body.arm
        : body.labForceLayout === true
          ? "forced"
          : "template";
      const one = await cloneOne(arm, body.start === true);
      if ("refusal" in one && one.refusal) {
        return reply.status(one.refusal.status).send({
          error: one.refusal.error,
          message: one.refusal.message,
          ...(one.refusal.extra ?? {}),
        });
      }
      return {
        ok: true,
        threadId: source.threadId,
        workspaceId: source.workspaceId,
        openPath: `/workspace/${source.workspaceId}`,
        rowCount: outline.length,
        ...one,
      };
    }
  );

  /** Grade a job's labPlanned (or posted planned) against compile slots. */
  fastify.get<{
    Querystring: { jobId?: string };
  }>(
    "/admin/lab/template-reader/grade",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.lab.template_reader.grade",
        getMetadata: () => ({ poc: true }),
      }),
    },
    async (request, reply) => {
      const jobId = typeof request.query.jobId === "string" ? request.query.jobId.trim() : "";
      if (!jobId) {
        return reply.status(400).send({
          error: "job_id_required",
          hint: "GET ?jobId=… or POST with { jobId, slots } / { planned, slots }.",
        });
      }
      return reply.status(400).send({
        error: "use_post",
        hint: "POST /admin/lab/template-reader/grade with { jobId, slots } (slots from compile).",
        jobId,
      });
    }
  );

  fastify.post<{
    Body: {
      jobId?: string;
      jobIds?: string[];
      slots?: SlotMapping[];
      planned?: LabPlannedRow[];
      /** The template's look tokens (compile result): the look check for a job with no record (the none arm). */
      themeTokens?: Record<string, string>;
      /** …and its frame tokens, likewise. */
      frameTokens?: Record<string, string>;
    };
  }>(
    "/admin/lab/template-reader/grade",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.lab.template_reader.grade",
        getMetadata: () => ({ poc: true }),
      }),
    },
    async (request, reply) => {
      const body = request.body ?? {};
      const slots = Array.isArray(body.slots) ? body.slots : [];
      const ids = [
        ...(typeof body.jobId === "string" && body.jobId.trim() ? [body.jobId.trim()] : []),
        ...(Array.isArray(body.jobIds)
          ? body.jobIds.filter((x): x is string => typeof x === "string" && !!x.trim())
          : []),
      ];

      if (Array.isArray(body.planned) && !ids.length) {
        if (!slots.length) return reply.status(400).send({ error: "slots_required" });
        const rows = gradePlannedVsSlots(body.planned, slots);
        return { ok: true, rows, costUsd: null, spentUsd: null, ms: null };
      }

      if (!ids.length) {
        return reply.status(400).send({ error: "job_id_required" });
      }
      const posted =
        body.themeTokens && typeof body.themeTokens === "object" && !Array.isArray(body.themeTokens)
          ? (Object.fromEntries(
              Object.entries(body.themeTokens).filter(([, v]) => typeof v === "string")
            ) as Record<string, string>)
          : undefined;

      const postedFrame =
        body.frameTokens && typeof body.frameTokens === "object" && !Array.isArray(body.frameTokens)
          ? (Object.fromEntries(
              Object.entries(body.frameTokens).filter(([, v]) => typeof v === "string")
            ) as Record<string, string>)
          : undefined;

      const ctx = ctxOf(request);
      const svc = dbFileServices(fastify, ctx);
      const results = [];
      for (const jobId of ids) {
        const job = await svc.store.getJob(jobId);
        if (!job) {
          results.push({ jobId, error: "job_not_found" });
          continue;
        }
        const access = await withRLS(fastify.db, ctx, (tx) =>
          requireWorkspaceAccess(tx, reply, job.workspaceId, ctx.userId, { minRole: "viewer" })
        );
        if (!access) {
          results.push({ jobId, error: "forbidden" });
          continue;
        }
        const { arm, look, lookAgainst, structure } = await gradeFromFile(
          svc,
          job,
          posted,
          postedFrame
        );
        const planned = (job.detail.labPlanned ?? []) as LabPlannedRow[];
        const labVerify = job.detail.labVerify;
        const verifyRows = (labVerify?.rows ?? []) as LabVerifyRow[];
        if (!planned.length && !verifyRows.length) {
          results.push({
            jobId,
            error: "no_lab_planned",
            hint: "Job has no labPlanned / labVerify yet (still running, or older build).",
            status: job.status,
            costUsd: job.detail.costUsd ?? null,
            spentUsd: job.spentUsd,
            arm,
            lookCarried: look?.carried ?? null,
            lookAgainst,
            look,
            structure,
          });
          continue;
        }
        const rows = planned.length && slots.length ? gradePlannedVsSlots(planned, slots) : [];
        const verify = verifyRows.length ? summarizeLabVerify(verifyRows) : null;
        const started = job.snapshotAt?.getTime?.() ?? null;
        const finished = job.finishedAt?.getTime?.() ?? null;
        results.push({
          jobId,
          status: job.status,
          title: job.detail.title,
          costUsd: job.detail.costUsd ?? null,
          spentUsd: job.spentUsd,
          ms: started != null && finished != null ? finished - started : null,
          skillClear: job.detail.answers.skillClear === "1",
          skillApplied: !!job.detail.answers.skillMarkdown?.trim(),
          labForceLayout: job.detail.answers.labForceLayout === "1" || !!labVerify?.forced,
          followedShare: verify?.followedShare ?? null,
          departed: verify?.departed ?? null,
          departedWithReason: verify?.departedWithReason ?? null,
          departedWithoutReason: verify?.departedWithoutReason ?? null,
          thin: verify?.thin ?? null,
          verify,
          verifyRows: verifyRows.length ? verifyRows : undefined,
          rows,
          arm,
          // The template's look vs the finished file, by code (lab-look-check.ts); null: no tokens / no file.
          lookCarried: look?.carried ?? null,
          lookAgainst,
          look,
          // Each DRAWN slide vs the template slide it picked, and the library's coverage (library records only).
          structure,
        });
      }

      return { ok: true, results };
    }
  );
}
