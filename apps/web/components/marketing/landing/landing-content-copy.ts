import { PRICING_SEO_TEXT } from "@/components/marketing/pricing-copy";
import { PRIVACY, TERMS } from "@/lib/legal";

export const landingFooterContentText = {
  pricing: PRICING_SEO_TEXT,
  docs: "Docs. Getting started. Simplesurface is an AI-native workspace for analyst work in real DOCX, XLSX, and PPTX files, in your browser. Nothing is converted, and the formatting survives.",
  privacy: PRIVACY.summary,
  terms: TERMS.summary,
} as const;
