"use client";

/**
 * Display-only cleanup for web source snapshots.
 *
 * The stored body_text remains the canonical raw provenance for LEGACY
 * rows (stored before Issue #30 moved cleaning to at-storage for new
 * Firecrawl snapshots — see workspace-sources.ts's scrapeAndPersistSnapshot).
 * This wraps the shared structural cleaner so the SourcePane gets a
 * reader-friendly projection regardless of whether the stored row is
 * already clean (new snapshots) or raw (legacy, no migration performed —
 * cleaning here is idempotent on already-clean input).
 */
import { cleanScrapedSourceMarkdown } from "@simplesurface/shared";

export function cleanWebSourceMarkdown(input: string): string {
  // A scraper that escaped the page's own "&amp;" leaves "&amp;amp;", which the reader would print as "&amp;". One level
  // comes off, outside code, so a heading reads "Growth & Trends".
  return cleanScrapedSourceMarkdown(input)
    .split(/(```[\s\S]*?```)/g)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/&amp;(?=#?\w+;)/g, "&")))
    .join("");
}
