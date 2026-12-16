"use client";

/**
 * Comms (cm-fb, cm-alert) in the app: the feedback dialog's open state and its send, and the notices the problem line
 * and the bell show. One fetch of GET /notices serves both (on load, when the window comes back into focus, and every
 * five minutes), so the bar never asks the API more than it needs to.
 */

import { create } from "zustand";
import { API_URL, apiFetch, getActiveClerkToken } from "./api";

export const FEEDBACK_COPY = {
  menuItem: "Send feedback",
  bylineLink: "Something wrong?",
  bylineTitle: "Tell us what is wrong with this answer",
  title: "Send feedback",
  titleForAnswer: "Something wrong?",
  description: "Tell us what is wrong or missing. A sentence is enough.",
  descriptionForAnswer:
    "Tell us what is wrong. This answer goes with it, so we can see what you mean.",
  label: "What is wrong or missing?",
  addPicture: "Add a picture",
  pasteHint: "or paste one",
  removePicture: "Remove picture",
  send: "Send",
  sending: "Sending…",
  cancel: "Cancel",
  close: "Close",
  thanks: "Thanks — we'll reply here and by email.",
  notAPicture: "Only a picture can go here (PNG, JPEG or WebP).",
  pictureTooBig: "That picture is over 5 MB. Try a smaller one.",
  failed: "Couldn't send. Try again.",
} as const;

export const NOTICE_COPY = {
  bell: "Notices",
  empty: "Nothing new.",
  dismiss: "Dismiss",
} as const;

export const FEEDBACK_PICTURE_MAX_BYTES = 5 * 1024 * 1024;
export const FEEDBACK_PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

/** The chat and answer a piece of feedback is about. */
interface FeedbackTurn {
  threadId: string;
  messageId?: string;
}

interface FeedbackState {
  /** The dialog is mounted (the app shell). Elsewhere (the Bench dock, the public demo) nothing offers feedback. */
  hosted: boolean;
  open: boolean;
  /** Set when opened from an answer's "Something wrong?". */
  turn: FeedbackTurn | null;
  openFeedback: (turn?: FeedbackTurn) => void;
  close: () => void;
}

export const useFeedbackStore = create<FeedbackState>()((set) => ({
  hosted: false,
  open: false,
  turn: null,
  openFeedback: (turn) => set({ open: true, turn: turn ?? null }),
  close: () => set({ open: false, turn: null }),
}));

/** Opens the feedback dialog (from anywhere, without a hook). */
export function openFeedback(turn?: FeedbackTurn): void {
  useFeedbackStore.getState().openFeedback(turn);
}

interface FeedbackInput {
  text: string;
  picture?: File | null;
  workspaceId?: string | null;
  threadId?: string | null;
  messageId?: string | null;
  pagePath?: string | null;
}

/** POST /feedback (multipart, so a picture can go with it). Throws on any refusal. */
export async function sendFeedback(input: FeedbackInput): Promise<void> {
  const form = new FormData();
  form.append("text", input.text);
  for (const key of ["workspaceId", "threadId", "messageId", "pagePath"] as const) {
    const v = input[key];
    if (v) form.append(key, v);
  }
  if (input.picture) form.append("picture", input.picture, input.picture.name || "picture.png");
  const token = (await getActiveClerkToken()) ?? "";
  const res = await fetch(`${API_URL}/feedback`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

export interface NoticeItem {
  id: string;
  kind: "news" | "problem" | "reply";
  title: string;
  body: string;
  severity: "normal" | "serious";
  startsAt: string;
  unread: boolean;
}

interface NoticesResponse {
  problem: NoticeItem | null;
  items: NoticeItem[];
}

interface NoticesState {
  problem: NoticeItem | null;
  items: NoticeItem[];
  load: () => Promise<void>;
  markRead: () => void;
  dismiss: (id: string) => void;
}

export const useNoticesStore = create<NoticesState>()((set, get) => ({
  problem: null,
  items: [],
  load: async () => {
    try {
      const data = await apiFetch<NoticesResponse>("/notices");
      set({ problem: data.problem, items: data.items });
    } catch {
      // Keep what is shown; the next load tries again.
    }
  },
  markRead: () => {
    const ids = get()
      .items.filter((n) => n.unread)
      .map((n) => n.id);
    if (!ids.length) return;
    set({ items: get().items.map((n) => (n.unread ? { ...n, unread: false } : n)) });
    void apiFetch("/notices/read", { method: "POST", body: JSON.stringify({ ids }) }).catch(
      () => undefined
    );
  },
  dismiss: (id) => {
    if (get().problem?.id === id) set({ problem: null });
    void apiFetch(`/notices/${id}/dismiss`, { method: "POST" }).catch(() => undefined);
  },
}));
