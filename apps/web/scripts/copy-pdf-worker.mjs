// Copies the pdf.js worker that matches react-pdf's resolved pdfjs-dist
// into public/, so the PDF viewer loads it SAME-ORIGIN instead of from a
// public CDN (unpkg). Rationale:
//   - Reliability: no third-party CDN in the critical path; works
//     offline / in locked-down networks.
//   - Latency: served from our own origin alongside the app.
//   - Supply chain: we ship the exact bytes for the version we resolve.
//   - Version lock: pdf.js HARD-FAILS if the worker version != the API
//     version. We resolve the worker from the SAME pdfjs-dist react-pdf
//     uses (not a hardcoded version, not the highest in the store), so a
//     react-pdf/pdfjs upgrade can never desync the worker.
//
// Runs on `predev` and `prebuild` (pnpm lifecycle) so the artifact is
// always present + current before `next dev` / `next build`. The output
// is gitignored — it's a generated vendor copy, regenerated here.

import { createRequire } from "node:module";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));

// Resolve pdfjs-dist as react-pdf sees it, so the worker bytes match the
// API version react-pdf loads at runtime.
const reactPdfDir = dirname(require.resolve("react-pdf/package.json"));
const pdfjsPkg = require.resolve("pdfjs-dist/package.json", { paths: [reactPdfDir] });
const pdfjsDir = dirname(pdfjsPkg);

const src = join(pdfjsDir, "build", "pdf.worker.min.mjs");
const destDir = join(here, "..", "public");
const dest = join(destDir, "pdf.worker.min.mjs");

mkdirSync(destDir, { recursive: true });
copyFileSync(src, dest);

console.log(`[copy-pdf-worker] ${src} -> ${dest}`);
