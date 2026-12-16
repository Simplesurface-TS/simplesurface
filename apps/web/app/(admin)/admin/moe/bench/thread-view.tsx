"use client";

/**
 * The thread as Moe produced it, in the bench's own light renderer.
 *
 * Text goes through react-markdown + remark-gfm with a plain link (opens
 * in a new tab; it never routes to the source pane). A cite segment is a
 * `[S3]` link to the source's address, resolved from the session's
 * sources. Document and file job segments are one-line chips; a file offer
 * is a row with a Start button (offer-row.tsx); a picture Moe drew is its
 * thumbnail, as in the chat.
 */

import type { SessionSource } from "@/lib/sources-api";
import { splitImageSegments } from "@/lib/message-segments";
import { ChatImages } from "@/components/moe/images/chat-images";
import { OfferRow } from "@/lib/moe-bench/offer-row";
import { BenchMarkdown, chipsOf, offerIdsOf, segmentsToMarkdown } from "@/lib/moe-bench/thread";

import type { BenchMessage } from "./use-bench-run";

export function ThreadView({
  messages,
  sources,
  running,
  onFileSettled,
}: {
  messages: BenchMessage[];
  sources: SessionSource[];
  running: boolean;
  /** A file job started from an offer row has ended. */
  onFileSettled?: () => void;
}) {
  if (messages.length === 0) {
    return <p className="text-sm text-gray-500">No thread yet. Ask Moe something above.</p>;
  }
  // Only the newest offer on the thread can start.
  const newestOffer = messages.flatMap((m) => offerIdsOf(m.segments)).pop();
  return (
    <ol className="space-y-3">
      {messages.map((m) => {
        const markdown = segmentsToMarkdown(m.segments, sources);
        const chips = chipsOf(m.segments);
        const offerIds = offerIdsOf(m.segments);
        const { images } = splitImageSegments(m.segments);
        // A tool-only message has nothing to show.
        if (
          m.role === "assistant" &&
          !markdown &&
          chips.length === 0 &&
          offerIds.length === 0 &&
          images.length === 0 &&
          !(m.pending && running)
        ) {
          return null;
        }
        if (m.role === "user") {
          return (
            <li key={m.id} className="ml-8 whitespace-pre-wrap rounded bg-gray-100 p-3 text-sm">
              {markdown}
            </li>
          );
        }
        return (
          <li key={m.id} className="rounded border border-gray-200 bg-white p-3 text-sm">
            {markdown ? (
              <BenchMarkdown>{markdown}</BenchMarkdown>
            ) : m.pending && running ? (
              <p className="text-gray-500">Working…</p>
            ) : null}
            <ChatImages images={images} />
            {chips.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {chips.map((c) => (
                  <span
                    key={c.key}
                    className="rounded-full border border-gray-300 bg-gray-50 px-2 py-0.5 text-xs text-gray-700"
                  >
                    {c.text}
                  </span>
                ))}
              </div>
            ) : null}
            {offerIds.map((id) => (
              <OfferRow
                key={id}
                offerId={id}
                startable={id === newestOffer}
                onSettled={onFileSettled}
              />
            ))}
          </li>
        );
      })}
    </ol>
  );
}
