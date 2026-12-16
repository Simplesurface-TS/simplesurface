import type { LegalDocument } from "./document";
import { PRIVACY } from "./privacy";
import { TERMS } from "./terms";

export type { LegalDocument, LegalSection } from "./document";
export { LEGAL_EDITION } from "./document";
export { PRIVACY, TERMS };

/** Every legal document served at /legal/<slug>. */
export const LEGAL_DOCUMENTS: Readonly<Record<LegalDocument["slug"], LegalDocument>> = {
  terms: TERMS,
  privacy: PRIVACY,
};

export function getLegalDocument(slug: string): LegalDocument | null {
  return Object.hasOwn(LEGAL_DOCUMENTS, slug)
    ? LEGAL_DOCUMENTS[slug as LegalDocument["slug"]]
    : null;
}
