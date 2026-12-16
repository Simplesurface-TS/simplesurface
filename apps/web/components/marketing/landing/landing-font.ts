import localFont from "next/font/local";

/**
 * Geist for the v9 landing, with the light (300) weight its big headlines are set in. The root layout's Geist
 * stops at 400, and adding 300 there would preload it on every app page; this instance loads only on `/`.
 * 400 and 500 are the same files the root layout ships, so the browser does not fetch them twice.
 */
export const landingGeist = localFont({
  src: [
    {
      path: "../../../node_modules/@fontsource/geist/files/geist-latin-300-normal.woff2",
      weight: "300",
      style: "normal",
    },
    {
      path: "../../../node_modules/@fontsource/geist/files/geist-latin-400-normal.woff2",
      weight: "400",
      style: "normal",
    },
    {
      path: "../../../node_modules/@fontsource/geist/files/geist-latin-500-normal.woff2",
      weight: "500",
      style: "normal",
    },
  ],
  variable: "--ff-landing",
  display: "swap",
  adjustFontFallback: "Arial",
});
