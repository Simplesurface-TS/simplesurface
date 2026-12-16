/**
 * Looks S7: a workspace's own looks, read from its templates (apps/api routes/workspaces/looks.ts).
 */
import { apiFetch } from "./api";

/** A look as the gallery lists it (apps/api LookSummary). */
export type WorkspaceLookSummary = {
  id: string;
  name: string;
  when: string;
  tags: string[];
  swatches: string[];
  logo?: boolean;
};

/** What reading a template found: colours changed to read, and the face each of the template's is shown in. */
export type TemplateLookChecks = {
  contrastFixes: { token: string; from: string; to: string; before: number; after: number }[];
  fonts: { role: "body" | "title"; from: string; to: string }[];
  logo: boolean;
};

export type TemplateLookReply = {
  look: WorkspaceLookSummary;
  checks: TemplateLookChecks;
  /** The template had a look here already (read from the same file): it was read again in place, under its id. */
  updated?: boolean;
};

/** True for a file name a template can be read from. */
export const isTemplateName = (name: string) => /\.(pptx|potx)$/i.test(name);

export function apiWorkspaceLooks(workspaceId: string) {
  return apiFetch<{ looks: WorkspaceLookSummary[] }>(`/workspaces/${workspaceId}/looks`);
}

export function apiLookFromTemplate(workspaceId: string, documentId: string) {
  return apiFetch<TemplateLookReply>(`/workspaces/${workspaceId}/looks/from-template`, {
    method: "POST",
    body: JSON.stringify({ documentId }),
  });
}

export function apiDeleteWorkspaceLook(workspaceId: string, lookId: string) {
  return apiFetch<void>(`/workspaces/${workspaceId}/looks/${lookId}`, { method: "DELETE" });
}

/** The one-line note on fonts: "Fonts shown as Inter" (each mapped face once), or null when every face is kept. */
export function fontsShownLine(checks: Pick<TemplateLookChecks, "fonts">): string | null {
  const shown = [...new Set(checks.fonts.filter((f) => f.from !== f.to).map((f) => f.to))];
  return shown.length ? `Fonts shown as ${shown.join(" and ")}` : null;
}
