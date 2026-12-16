import type { Metadata } from "next";
import { AppReplicaSandbox } from "@/app-replica/replica-client";
import { landingFooterContentText } from "@/components/marketing/landing/landing-content-copy";
import { PRE_SIGNIN_DESCRIPTION, PRE_SIGNIN_TITLE } from "@/lib/pre-signin-metadata";

const title = PRE_SIGNIN_TITLE;
const description = PRE_SIGNIN_DESCRIPTION;
const canonicalUrl = "https://simplesurface.ai";

export const appReplicaMetadata: Metadata = {
  title,
  description,
  alternates: {
    canonical: canonicalUrl,
  },
  openGraph: {
    type: "website",
    siteName: "Simplesurface",
    title,
    description,
    url: canonicalUrl,
    images: [
      {
        url: "https://simplesurface.ai/share/landing-2026-11-25.png",
        width: 1200,
        height: 630,
        alt: "Simplesurface landing page: AI workspace for Market Researchers and Consultants.",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    images: ["https://simplesurface.ai/share/landing-2026-11-25.png"],
  },
};

export function AppReplicaPageContent() {
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "Simplesurface",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    url: canonicalUrl,
    description,
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
    },
  };

  return (
    <>
      <div className="sr-only">
        <h1>{title}</h1>
        <p>AI-native workspace for business analysts and teams.</p>
        <p>Research any topic and create any report in DOCX, PPTX and XLSX.</p>
        <p>
          Ask a question and get research help for market sizing, competitive analysis, sourcing,
          citations, canvas artifacts, and analyst-ready reports.
        </p>
        <p>
          Simplesurface keeps research, sources, canvas artifacts, PDF extraction, and native DOCX,
          PPTX and XLSX documents together in one workspace.
        </p>
        <p>{landingFooterContentText.pricing}</p>
        <p>{landingFooterContentText.docs}</p>
        <p>{landingFooterContentText.privacy}</p>
        <p>{landingFooterContentText.terms}</p>
      </div>
      <script
        type="application/ld+json"
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <AppReplicaSandbox />
    </>
  );
}
