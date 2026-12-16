"use client";

import { create } from "zustand";
import { decodeHtmlEntities } from "./html-entities";

/**
 * Where a citation should land when its source opens (items 16, 17).
 *
 * A citation names a passage, and a PDF passage names its page. The viewer that opens the source is mounted
 * somewhere else (the document panel, the source pane), so the click leaves a request here and the viewer takes it
 * once it can show it: the PDF viewer scrolls to the page, the source reader marks the passage.
 */
export interface PdfJump {
  /** The workspace document the PDF is, as the document store knows it. */
  docId: string;
  page: number;
  /** Bumped on every request so asking for the same page twice jumps twice. */
  nonce: number;
}

export interface PassageFocus {
  /** The address of the source the passage is from. */
  url: string;
  excerpt: string;
  nonce: number;
}

interface CitationFocusState {
  pdfJump: PdfJump | null;
  passageFocus: PassageFocus | null;
  requestPdfPage: (docId: string, page: number) => void;
  clearPdfJump: (nonce: number) => void;
  requestPassage: (url: string, excerpt: string) => void;
  clearPassage: (nonce: number) => void;
}

let counter = 0;

export const useCitationFocusStore = create<CitationFocusState>((set, get) => ({
  pdfJump: null,
  passageFocus: null,
  requestPdfPage: (docId, page) => set({ pdfJump: { docId, page, nonce: ++counter } }),
  clearPdfJump: (nonce) => {
    if (get().pdfJump?.nonce === nonce) set({ pdfJump: null });
  },
  requestPassage: (url, excerpt) => set({ passageFocus: { url, excerpt, nonce: ++counter } }),
  clearPassage: (nonce) => {
    if (get().passageFocus?.nonce === nonce) set({ passageFocus: null });
  },
}));

/** One line of an excerpt as plain words: the markdown a page's passage is stored in is taken off. */
function plainWords(line: string): string {
  return decodeHtmlEntities(line)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*(?:#{1,6}|[-*+>]|\d+\.)[ \t]+/gm, "")
    .replace(/[*_`~]+/g, "")
    .replace(/[ \t]+/g, " ");
}

/**
 * Short pieces of a cited passage, to find it on the page it came from: the reader marks text inside one text node,
 * so each piece is the start of one sentence, at most 70 characters, cut at a word. At most four.
 *
 * Which piece is tried first matters, because the first one the page holds is the one marked and scrolled to. A
 * passage is often stored with the heading above it, and the heading is the longest line; marking that sent the
 * reader to the page's title instead of the figure the citation is about. So a piece with a number in it (the figure)
 * goes first, a heading line goes last, and length only breaks a tie.
 */
export function passageNeedles(excerpt: string): string[] {
  const pieces: { text: string; heading: boolean }[] = [];
  for (const line of excerpt.split("\n")) {
    const heading = /^[ \t]*#{1,6}[ \t]/.test(line) || /^[ \t]*\*\*[^*]+\*\*[ \t]*$/.test(line);
    for (const part of plainWords(line).split(/(?<=[.!?])\s+/)) {
      const t = part.trim();
      if (t.length < 25) continue;
      let text = t;
      if (t.length > 70) {
        const cut = t.slice(0, 70);
        const at = cut.lastIndexOf(" ");
        text = (at > 30 ? cut.slice(0, at) : cut).trim();
      }
      pieces.push({ text, heading });
    }
  }
  const rank = (p: { text: string; heading: boolean }) =>
    (p.heading ? 0 : 2) + (/\d/.test(p.text) ? 1 : 0);
  const seen = new Set<string>();
  return pieces
    .filter((p) => !seen.has(p.text) && seen.add(p.text))
    .sort((a, b) => rank(b) - rank(a) || b.text.length - a.text.length)
    .slice(0, 4)
    .map((p) => p.text);
}

/** Two addresses of one page: the same once a trailing slash and a #fragment are ignored. */
export function sameAddress(a: string, b: string): boolean {
  const norm = (u: string) => {
    try {
      const url = new URL(u);
      url.hash = "";
      return url.href.replace(/\/$/, "");
    } catch {
      return u.replace(/#.*$/, "").replace(/\/$/, "");
    }
  };
  return norm(a) === norm(b);
}
