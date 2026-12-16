/**
 * A Library publication's preview picture (1200 × 630, PNG), named by its page's Open Graph and Twitter tags and its
 * Article data. Its deck's first page (the API's cover.png, drawn by the slide renderer and cached there), letterboxed
 * as a share link's is (components/preview-cards.tsx); with no deck, or while the renderer can't draw it, a title card.
 * Unknown or unpublished: 404. Counted per visitor like a share link's picture (lib/visitor-limit.ts).
 */
import { ImageResponse } from "next/og";
import { DeckCard, PREVIEW_SIZE, TitleCard } from "@/components/preview-cards";
import { libraryCoverUrl, readPublication } from "@/lib/library";
import { sharePictureLimit, visitorAddress } from "@/lib/visitor-limit";

async function deckCover(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      next: { revalidate: 300 },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok || res.headers.get("content-type") !== "image/png") return null;
    return `data:image/png;base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
  } catch {
    return null;
  }
}

export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const visitor = visitorAddress(req.headers);
  if (!sharePictureLimit.take(visitor))
    return new Response(null, {
      status: 429,
      headers: {
        "cache-control": "no-store",
        "retry-after": String(sharePictureLimit.retryAfterSec(visitor)),
      },
    });
  const p = await readPublication(slug);
  if (!p) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  const deck = p.items.find((i) => i.role === "deck");
  const cover = deck ? await deckCover(libraryCoverUrl(p.slug, deck.id)) : null;
  return new ImageResponse(
    cover ? <DeckCard src={cover} /> : <TitleCard title={p.title} kind="Library" />,
    { ...PREVIEW_SIZE, headers: { "cache-control": "public, max-age=300" } }
  );
}
