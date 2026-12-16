/**
 * Help (Comms): the index of the help pages, grouped under their headings. Static: the pages are read from
 * packages/shared/help at build time (lib/help-content.ts).
 */

import type { Metadata } from "next";
import Link from "next/link";
import { CollabOnly } from "@/components/help/help-body";
import { helpGroups } from "@/lib/help-content";

export const dynamic = "force-static";

export const metadata: Metadata = { title: "Help · Simplesurface" };

export default function HelpIndexPage() {
  return (
    <div className="min-h-full bg-paper-cream">
      <main className="mx-auto max-w-[720px] px-5 py-8 md:px-8">
        <h1 className="mb-1 font-display text-2xl text-ink-black">Help</h1>
        <p className="mb-8 text-[14px] text-ink-medium">
          Short guides to what you can do here, each about one screen.
        </p>
        {helpGroups().map((g) => (
          <section key={g.name} className="mb-7" data-testid="help-group">
            <h2 className="mb-2 font-mono text-[11px] uppercase tracking-[0.14em] text-ink-medium">
              {g.name}
            </h2>
            <ul className="divide-y divide-paper-parchment rounded-lg border border-paper-parchment bg-paper-white">
              {g.pages.map((p) => (
                <CollabOnly key={p.slug} needs={p.needs}>
                  <li>
                    <Link
                      href={`/help/${p.slug}`}
                      className="block px-4 py-3 transition-colors duration-fast hover:bg-paper-sand"
                    >
                      <span className="block text-[14px] font-medium text-ink-black">
                        {p.title}
                      </span>
                      {p.summary ? (
                        <span className="block text-[13px] text-ink-medium">{p.summary}</span>
                      ) : null}
                    </Link>
                  </li>
                </CollabOnly>
              ))}
            </ul>
          </section>
        ))}
      </main>
    </div>
  );
}
