import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SharedDocumentClient } from "./shared-document-client";
import { appOrigin, previewTitle, readSharePreview, shareDescription } from "./share-preview";

/**
 * Shared-document reader (PR D, doc-reader-share) — the anonymous
 * entry point to the reader described in the sprinter brief §2. A
 * server component so it can export `robots`, matching the
 * API's `X-Robots-Tag: noindex, nofollow` header on every
 * `/public/shares/*` response — a leaked link must never get
 * indexed by either surface.
 *
 * Link previews (LinkedIn, WhatsApp, X, Slack): Open Graph and Twitter card tags from the shared document's title, one
 * fixed line, and a picture (`./preview-image`: a deck's first page, else a title card). A revoked or unknown link is a
 * 404 here, before anything renders; an expired one renders the reader's own "expired" screen.
 */
type Props = { params: Promise<{ token: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { token } = await params;
  const robots = { index: false, follow: false };
  const preview = await readSharePreview(token);
  if (preview.status !== "live") return { robots };
  const origin = await appOrigin();
  const path = `/r/${encodeURIComponent(token)}`;
  const title = previewTitle(preview.title);
  const description = shareDescription(preview.title, preview.format);
  const image = { url: `${origin}${path}/preview-image`, width: 1200, height: 630, alt: title };
  return {
    robots,
    title,
    description,
    openGraph: {
      type: "website",
      siteName: "Simplesurface",
      title,
      description,
      url: `${origin}${path}`,
      images: [image],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [image],
    },
  };
}

export default async function SharedDocumentPage({ params }: Props) {
  const { token } = await params;
  if ((await readSharePreview(token)).status === "gone") notFound();
  return <SharedDocumentClient token={token} />;
}
