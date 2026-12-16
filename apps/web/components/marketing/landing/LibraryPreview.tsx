"use client";

/**
 * The landing's live preview of the Library's featured publication (Library pilot): its finding, its deck to move
 * through, a figure's source to open, its companion workbook named, and Open in Simplesurface; with a link to its
 * /library page.
 *
 * Kept light so the landing stays fast: nothing is fetched or loaded until the section nears the screen, and then the
 * reader (components/library/publication-reader.tsx, with the deck's frame) loads as its own chunk. With no featured
 * publication, or the API unreachable, the section is not shown at all.
 */
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { fetchFeaturedPublication, itemsLine, type LibraryPublication } from "@/lib/library";

const PublicationReader = dynamic(
  () => import("@/components/library/publication-reader").then((m) => m.PublicationReader),
  { ssr: false }
);

export function LibraryPreview() {
  const box = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  const [pub, setPub] = useState<LibraryPublication | null | undefined>(undefined);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true);
          io.disconnect();
        }
      },
      { rootMargin: "600px 0px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!near) return;
    let cancelled = false;
    void fetchFeaturedPublication().then((p) => {
      if (!cancelled) setPub(p);
    });
    return () => {
      cancelled = true;
    };
  }, [near]);

  if (pub === null) return null;
  return (
    <section
      ref={box}
      aria-label="From the Library"
      data-testid="landing-library"
      className="mx-auto my-16 max-w-[980px] px-5"
    >
      {pub ? (
        <>
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-ink-medium">
            From the Library{pub.topic ? ` · ${pub.topic}` : ""} · {itemsLine(pub.items)}
          </p>
          <h2 className="mt-2 font-display text-[24px] leading-[1.15] tracking-[-0.015em] text-ink-black md:text-[32px]">
            <Link
              href={`/library/${pub.slug}`}
              className="no-underline hover:text-accent-amber-dark"
            >
              {pub.title}
            </Link>
          </h2>
          <p className="mt-2 max-w-[680px] text-[16px] leading-[1.55] text-ink-dark">
            {pub.finding}
          </p>
          <div className="mt-6">
            <PublicationReader publication={pub} compact />
          </div>
          <p className="mt-4 text-[14px]">
            <Link
              href={`/library/${pub.slug}`}
              className="text-ink-black underline decoration-accent-amber underline-offset-4"
            >
              Read it in full in the Library →
            </Link>
          </p>
        </>
      ) : (
        <div className="h-px" aria-hidden />
      )}
    </section>
  );
}
