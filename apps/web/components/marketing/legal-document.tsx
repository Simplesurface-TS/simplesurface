import type { LegalDocument } from "@/lib/legal";

/**
 * Renders one legal document from its single source file (lib/legal/*).
 * Used by the /legal/<slug> pages AND the apex home's Terms / Privacy
 * panels, so both always show the same words. No hooks: works in a
 * Server Component and inside the client canvas alike.
 */
export function LegalDocumentBody({ doc }: { doc: LegalDocument }) {
  return (
    <div className="space-y-10" data-testid={`legal-document-${doc.slug}`}>
      <div className="space-y-3">
        <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-ink-light">
          Last updated {doc.lastUpdated}
        </div>
      </div>
      <div className="max-w-[760px] text-[16px] leading-[1.75] text-ink-dark [&_h2]:mb-3 [&_h2]:mt-10 [&_h2]:font-display [&_h2]:text-[26px] [&_h2]:font-semibold [&_h2]:tracking-[-0.01em] [&_h2]:text-ink-black [&_p]:mb-4">
        {doc.sections.map((section) => (
          <section key={section.heading}>
            <h2>{section.heading}</h2>
            {section.paragraphs.map((p) => (
              <p key={p}>{p}</p>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
