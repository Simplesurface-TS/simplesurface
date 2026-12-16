/**
 * Home's box draft and its one-shot notice, per tab (sessionStorage).
 *
 * Lost-send fix (walk bug 3): the draft is the analyst's question until a workspace has actually taken it.
 * Home no longer clears it when it sends; the workspace page clears it when it consumes the `moe-auto-run`
 * launch intent. If the workspace can't be opened, the page puts the question back here and leaves a plain
 * notice, so Home shows the text in the box with a line saying what happened.
 */

const DRAFT_KEY = "simplesurface:home-draft";
const NOTICE_KEY = "simplesurface:home-notice";
const PENDING_SEND_KEY = "simplesurface:home-pending-send";

export function readHomeDraft(): string {
  try {
    return window.sessionStorage.getItem(DRAFT_KEY) ?? "";
  } catch {
    return "";
  }
}

export function writeHomeDraft(text: string) {
  try {
    if (text) window.sessionStorage.setItem(DRAFT_KEY, text);
    else window.sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // Storage blocked: the draft just doesn't come back.
  }
}

/** A workspace has taken this question: Home's draft goes, unless the analyst has since typed something else. */
export function clearHomeDraftIfSent(prompt: string) {
  if (readHomeDraft().trim() === prompt.trim()) writeHomeDraft("");
}

/** The question goes back in Home's box, unless something else is already waiting there. */
export function restoreHomeDraft(prompt: string) {
  if (!readHomeDraft().trim()) writeHomeDraft(prompt);
}

export function writeHomeNotice(text: string) {
  try {
    window.sessionStorage.setItem(NOTICE_KEY, text);
  } catch {
    // Storage blocked: Home simply shows no line.
  }
}

/** Read once: the line shows on the next Home visit only. */
export function consumeHomeNotice(): string | null {
  try {
    const text = window.sessionStorage.getItem(NOTICE_KEY);
    if (text) window.sessionStorage.removeItem(NOTICE_KEY);
    return text || null;
  } catch {
    return null;
  }
}

/**
 * Review S-1 — the workspace a Home send made, until that workspace's page has taken the question.
 *
 * Written before Home navigates; cleared by the workspace page where it consumes the `moe-auto-run` intent.
 * If Home finds it still there (Back during the load, or the 20 s slow-open line), the send never reached Moe:
 * Home disarms that workspace's intent so the question can't fire later by itself, and the next Send goes into
 * this same workspace instead of creating another (no duplicate workspace, no duplicate run, none left empty).
 */
export interface PendingHomeSend {
  workspaceId: string;
  prompt: string;
}

export function writePendingSend(send: PendingHomeSend) {
  try {
    window.sessionStorage.setItem(PENDING_SEND_KEY, JSON.stringify(send));
  } catch {
    // Storage blocked: the next send simply makes a new workspace.
  }
}

export function readPendingSend(): PendingHomeSend | null {
  try {
    const raw = window.sessionStorage.getItem(PENDING_SEND_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingHomeSend>;
    return typeof parsed.workspaceId === "string" && typeof parsed.prompt === "string"
      ? { workspaceId: parsed.workspaceId, prompt: parsed.prompt }
      : null;
  } catch {
    return null;
  }
}

/**
 * Walk F3 — a send the analyst cancelled while its workspace was still opening. If that navigation lands anyway,
 * the workspace page sends the analyst back to Home (where the question is) instead of an empty workspace. Kept
 * for CANCELLED_SEND_MS; a new send clears it.
 */
const CANCELLED_SEND_KEY = "simplesurface:home-cancelled-send";
export const CANCELLED_SEND_MS = 120_000;

export function writeCancelledSend(workspaceId: string) {
  try {
    window.sessionStorage.setItem(
      CANCELLED_SEND_KEY,
      JSON.stringify({ workspaceId, at: Date.now() })
    );
  } catch {
    // Storage blocked: the late page just opens.
  }
}

export function clearCancelledSend() {
  try {
    window.sessionStorage.removeItem(CANCELLED_SEND_KEY);
  } catch {
    // Nothing to clear.
  }
}

/** True (once) when this workspace's send was cancelled moments ago. */
export function consumeCancelledSend(workspaceId: string): boolean {
  try {
    const raw = window.sessionStorage.getItem(CANCELLED_SEND_KEY);
    if (!raw) return false;
    const { workspaceId: id, at } = JSON.parse(raw) as { workspaceId?: string; at?: number };
    if (id !== workspaceId) return false;
    window.sessionStorage.removeItem(CANCELLED_SEND_KEY);
    return typeof at === "number" && Date.now() - at < CANCELLED_SEND_MS;
  } catch {
    return false;
  }
}

/** Clear the record; with an id, only if it is that workspace's. */
export function clearPendingSend(workspaceId?: string) {
  try {
    if (workspaceId && readPendingSend()?.workspaceId !== workspaceId) return;
    window.sessionStorage.removeItem(PENDING_SEND_KEY);
  } catch {
    // Storage blocked: nothing to clear.
  }
}
