/**
 * The home page's structured data (JSON-LD): what the product is and who publishes it, for search engines.
 *
 * - SoftwareApplication. The offer says what is true: pay as you go, in US dollars, with a starting balance on every
 *   new account (the words come from pricing-copy.ts, the one place pricing copy lives). It carries no `price`: the
 *   product is not free, and no single number is its price.
 * - Organization: the name, the site and the logo (the 180×180 PNG at /apple-icon).
 */
import { PRICING_META_DESCRIPTION } from "@/components/marketing/pricing-copy";
import { canonicalUrl } from "./seo";

const ORGANIZATION_ID = `${canonicalUrl("/")}/#organization`;

export function organizationJsonLd() {
  return {
    "@type": "Organization",
    "@id": ORGANIZATION_ID,
    name: "Simplesurface",
    url: canonicalUrl("/"),
    logo: canonicalUrl("/apple-icon"),
  };
}

export function softwareApplicationJsonLd(description: string) {
  return {
    "@type": "SoftwareApplication",
    name: "Simplesurface",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    url: canonicalUrl("/"),
    description,
    publisher: { "@id": ORGANIZATION_ID },
    offers: {
      "@type": "Offer",
      url: canonicalUrl("/pricing"),
      category: "Pay as you go",
      priceCurrency: "USD",
      description: PRICING_META_DESCRIPTION,
    },
  };
}

/** The home page's one JSON-LD block: the organization and the application. */
export function homeJsonLd(description: string) {
  return {
    "@context": "https://schema.org",
    "@graph": [organizationJsonLd(), softwareApplicationJsonLd(description)],
  };
}

/** JSON for a <script type="application/ld+json">: `<` is escaped so no value can close the tag. */
export function jsonLdScript(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
