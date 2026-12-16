/**
 * Looks S7, wired (walk 26 Nov, brief 3): Moe takes the analyst's template from the chat. When the analyst attaches a
 * .potx to the message that asks for a deck, or a .pptx with words that make it their template ("use my template",
 * "this template", "as a template"), or says "use my template", the new deck's card offers that template's look, and
 * Moe says what of it was actually applied, from facts code read (never a stock line). A .pptx in the turn without
 * such words is an old deck given as material: it is never read into a look.
 *
 *   1. A template attached to this message: the workspace look read from that very file (by its source document); if
 *      none was read from it yet, it is read now, as "Use my template" reads it (template-import.ts), and saved under
 *      Your templates. A file that can't be read says why, and the card keeps its own look.
 *   2. Else the analyst names their own template ("my template", "our template") with none attached: the workspace's
 *      newest template look (template-look-pick.ts). None in the workspace: Moe says so. A passing "the template"
 *      ("follow the template we discussed") is no ask: nothing changes.
 *   3. Else nothing: the card is offered exactly as before.
 *
 * What the card then shows is lib/file-jobs.ts's rule: the look the analyst asked for is the card's look over the
 * workspace's default (`lookAsked`), unless they picked another look on the card, which stays theirs (the template's
 * is then a suggestion, and Moe says so).
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Database } from "../db/index.js";
import { withRLS } from "../db/with-rls.js";
import { documents } from "../db/schema.js";
import { getFile } from "../lib/file-store.js";
import { loadWorkspaceLooks, summaryOf, type WorkspaceLook } from "./bench/workspace-looks.js";
import { asksForFileAsTemplate, asksForTemplate, templateLookFor } from "./template-look-pick.js";
import { importTemplateLook, isTemplateDocument, MAX_TEMPLATE_BYTES } from "./template-import.js";
import { templateToLook, type FontMap } from "../template-reader/template-to-look.js";

const POTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.template";
/** A PowerPoint template file (.potx): a template whatever the message says. */
const isPotx = (d: { mimeType: string; title: string }) =>
  d.mimeType === POTX_MIME || /\.potx$/i.test(d.title);

/** What Moe is told of the analyst's template for this card (make_file's result, prompt:make-file.OFFER_LINE). */
export type TemplateUse =
  | {
      kind: "look";
      /** The workspace look (`ws-<uuid>`). */
      lookId: string;
      name: string;
      /** The template file it was read from, when it is still in the workspace. */
      file: string | null;
      /** Read from the attached file just now (it was not under Your templates before). */
      imported: boolean;
      /** Faces shown on screen in place of the template's; empty when every face is shown as it is; null: not known. */
      fontsShown: string[] | null;
      /** Colours made darker or lighter to read; null: not known. */
      coloursAdjusted: number | null;
      logo: boolean;
    }
  | { kind: "unread"; file: string; why: string }
  | { kind: "none" };

/** The faces a template's own are shown in on screen (each once), from what reading it found. */
export const fontsShownOf = (fonts: readonly Pick<FontMap, "from" | "to">[]): string[] => [
  ...new Set(fonts.filter((f) => f.from !== f.to).map((f) => f.to)),
];

/** A failed import as Moe says it: the route's message, else a plain reason. */
function whyOf(body: { error: string; message?: string }): string {
  if (body.message) return body.message.replace(/\.$/, "");
  if (body.error === "insufficient_role")
    return "only an owner or editor of the workspace can add a template";
  if (body.error === "look_checks_failed")
    return "its style did not pass the checks every style must pass";
  return "it could not be read as a template";
}

export type TemplateDeps = {
  db: Database;
  who: { userId: string; orgId: string | null };
  log: Pick<FastifyBaseLogger, "warn">;
};

type Doc = {
  id: string;
  title: string;
  format: string;
  mimeType: string;
  sizeBytes: number;
  storagePath: string | null;
};

/** What reading the look's own file finds now (fonts, colours), or null when it is gone or can't be read. */
async function checksOf(doc: Doc | undefined) {
  if (!doc?.storagePath || doc.sizeBytes > MAX_TEMPLATE_BYTES) return null;
  try {
    const bytes = await getFile(doc.storagePath);
    if (!bytes || bytes.length > MAX_TEMPLATE_BYTES) return null;
    return templateToLook(new Uint8Array(bytes), doc.title).checks;
  } catch {
    return null;
  }
}

/**
 * The analyst's template for a new deck's card in this chat (see the head), with the workspace's looks as they are
 * after it (a template read now is among them): the card is offered inside those looks so it can show the new one.
 * Null: no template is in play, and the card is offered as before.
 */
export async function templateForDeck(
  deps: TemplateDeps,
  workspaceId: string,
  ask: { attached: readonly string[]; message: string }
): Promise<{ use: TemplateUse; looks: WorkspaceLook[] } | null> {
  const docs: Doc[] = ask.attached.length
    ? await withRLS(deps.db, deps.who, (tx) =>
        tx
          .select({
            id: documents.id,
            title: documents.title,
            format: documents.format,
            mimeType: documents.mimeType,
            sizeBytes: documents.sizeBytes,
            storagePath: documents.storagePath,
          })
          .from(documents)
          .where(
            and(
              inArray(documents.id, [...ask.attached]),
              eq(documents.workspaceId, workspaceId),
              isNull(documents.deletedAt)
            )
          )
      )
    : [];
  // The files that are the analyst's template: a .potx, or a .pptx their words name as one ("use my template", "this
  // template"). Any other .pptx in the turn (an old deck attached or @-mentioned as material, the scoped document) is
  // source material: no look is read from it or forced onto the card. A .potx first, then in the order attached.
  const fileAsked = asksForFileAsTemplate(ask.message);
  const templates = ask.attached
    .flatMap((id) => {
      const d = docs.find((x) => x.id === id);
      return d && isTemplateDocument(d) && (isPotx(d) || fileAsked) ? [d] : [];
    })
    .sort((a, b) => Number(isPotx(b)) - Number(isPotx(a)));
  if (!templates.length && !asksForTemplate(ask.message)) return null;

  let looks = await withRLS(deps.db, deps.who, (tx) => loadWorkspaceLooks(tx, workspaceId));
  const use = (
    look: WorkspaceLook,
    imported: boolean,
    checks: Awaited<ReturnType<typeof checksOf>>,
    doc?: Doc
  ): TemplateUse => ({
    kind: "look",
    lookId: look.id,
    name: look.rec.name,
    file: doc?.title ?? null,
    imported,
    fontsShown: checks ? fontsShownOf(checks.fonts) : null,
    coloursAdjusted: checks ? checks.contrastFixes.length : null,
    logo: !!look.logo,
  });

  const file = templates[0];
  if (file) {
    const had = looks.find((l) => l.sourceDocumentId === file.id);
    if (had) return { use: use(had, false, await checksOf(file), file), looks };
    const read = await importTemplateLook(deps.db, deps.who, workspaceId, file.id, deps.log);
    if (!read.ok)
      return { use: { kind: "unread", file: file.title, why: whyOf(read.body) }, looks };
    looks = [read.saved, ...looks.filter((l) => l.id !== read.saved.id)];
    const checks = {
      fonts: read.body.checks.fonts,
      contrastFixes: read.body.checks.contrastFixes,
    };
    return { use: use(read.saved, true, checks, file), looks };
  }

  // Asked for with none attached: the look the picker names.
  const picked = templateLookFor({
    attachments: [],
    message: ask.message,
    looks: looks.map((l) => summaryOf(l.id, l.rec)),
  });
  const look = picked ? looks.find((l) => l.id === picked.id) : undefined;
  // They named their own ("my template"; a passing "the template" never gets here) and the workspace has none.
  if (!look) return { use: { kind: "none" }, looks };
  const [source] = look.sourceDocumentId
    ? await withRLS(deps.db, deps.who, (tx) =>
        tx
          .select({
            id: documents.id,
            title: documents.title,
            format: documents.format,
            mimeType: documents.mimeType,
            sizeBytes: documents.sizeBytes,
            storagePath: documents.storagePath,
          })
          .from(documents)
          .where(
            and(
              eq(documents.id, look.sourceDocumentId!),
              eq(documents.workspaceId, workspaceId),
              isNull(documents.deletedAt)
            )
          )
          .limit(1)
      )
    : [];
  return { use: use(look, false, await checksOf(source), source), looks };
}
