/**
 * Shape of a legal document (launch blocker 3). Each document has ONE
 * source file (lib/legal/terms.ts, lib/legal/privacy.ts), rendered by
 * components/marketing/legal-document.tsx on BOTH the /legal/<slug>
 * pages and the apex home's Terms / Privacy panels, so the two can never
 * say different things.
 *
 * 22 Oct 2026 (CEO): the last placeholders are filled in, so the documents
 * are no longer shown as a working draft.
 */

export interface LegalSection {
  heading: string;
  paragraphs: readonly string[];
}

export interface LegalDocument {
  slug: "terms" | "privacy";
  title: string;
  /** Line under the title. */
  standfirst: string;
  /** One-paragraph plain summary (home page SEO text). */
  summary: string;
  /** Shown as "Last updated …"; the standfirst carries the same date as "Effective …". */
  lastUpdated: string;
  sections: readonly LegalSection[];
}

/**
 * Edition label for the documents as shown at sign-up. Must match
 * CURRENT_LEGAL_VERSION in apps/api/src/lib/legal-consent.ts, which is
 * stored with each person's consent.
 */
export const LEGAL_EDITION = "2026-10-30";
