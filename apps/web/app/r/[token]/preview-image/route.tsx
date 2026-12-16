/**
 * A share link's preview picture (1200 × 630, PNG), named by the page's Open Graph and Twitter card tags.
 *
 * A deck: its first page as the slide renderer draws it (the API's `GET /public/shares/:token/cover.png`, cached
 * there), letterboxed onto the card. Anything else, or a deck while the renderer can't draw it: a clean title card
 * (the same look as app/opengraph-image.tsx). A revoked, unknown or expired link: 404.
 *
 * Public, but short-lived in caches (one minute), never `immutable`: a revoked link must stop showing its picture.
 * Counted per visitor (lib/visitor-limit.ts): over budget, a 429 before any work.
 */
import { ImageResponse } from "next/og";
import { API_URL } from "@/lib/api";
import { sharePictureLimit, visitorAddress } from "@/lib/visitor-limit";
import { previewTitle, readSharePreview } from "../share-preview";
import { DeckCard, PREVIEW_SIZE as SIZE, TitleCard } from "@/components/preview-cards";

/** What a title card says the shared thing is. */
const KIND: Record<string, string> = {
  simpleslides: "Deck",
  simpledoc: "simpledoc",
  docx: "DOCX file",
  pptx: "PPTX file",
  xlsx: "XLSX file",
  pdf: "PDF",
};

/** The deck's first page as a data URL, or null when the API can't give it now. */
async function deckCover(token: string): Promise<string | null> {
  try {
    const res = await fetch(`${API_URL}/public/shares/${encodeURIComponent(token)}/cover.png`, {
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok || res.headers.get("content-type") !== "image/png") return null;
    return `data:image/png;base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
  } catch {
    return null;
  }
}

/** Never indexed, whatever answers (the API marks its own responses the same way). */
const NOINDEX = { "x-robots-tag": "noindex, nofollow" } as const;

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // Per visitor, before any work (lib/visitor-limit.ts): every picture is drawn here, and asks the API on our address.
  const visitor = visitorAddress(req.headers);
  if (!sharePictureLimit.take(visitor))
    return new Response(null, {
      status: 429,
      headers: {
        ...NOINDEX,
        "cache-control": "no-store",
        "retry-after": String(sharePictureLimit.retryAfterSec(visitor)),
      },
    });
  const preview = await readSharePreview(token);
  if (preview.status === "gone" || preview.status === "expired")
    return new Response(null, {
      status: 404,
      headers: { ...NOINDEX, "cache-control": "no-store" },
    });
  if (preview.status === "unknown") {
    return new ImageResponse(<TitleCard title="Shared on Simplesurface" kind={null} />, {
      ...SIZE,
      headers: { ...NOINDEX, "cache-control": "no-store" },
    });
  }
  const cover = preview.format === "simpleslides" ? await deckCover(token) : null;
  return new ImageResponse(
    cover ? (
      <DeckCard src={cover} />
    ) : (
      <TitleCard title={previewTitle(preview.title)} kind={KIND[preview.format] ?? null} />
    ),
    {
      ...SIZE,
      // A minute at most in any shared cache, so a revoked link stops showing its picture soon. (A site that already
      // unfurled the link keeps its own copy of the picture: LinkedIn, Slack and WhatsApp hold it for days.)
      headers: { ...NOINDEX, "cache-control": "public, max-age=60" },
    }
  );
}
