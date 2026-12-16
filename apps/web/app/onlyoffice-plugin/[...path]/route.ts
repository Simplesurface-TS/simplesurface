/**
 * Dynamic route that serves the OnlyOffice Bridge plugin bundle with
 * explicit CORS headers.
 *
 * Background: the plugin files (config.json, index.html, pluginCode.js)
 * originally lived in `apps/web/public/onlyoffice-plugin/blitz/` and
 * were served as static assets. But the OnlyOffice Document Server's
 * editor iframe fetches them cross-origin (from the DS origin to ours),
 * and Next.js in standalone mode (our Cloud Run image) serves public/
 * files through a built-in static handler that doesn't respect either
 * the `headers()` config in next.config.ts OR top-level middleware.ts
 * for the Allow-Origin header. Verified both via post-deploy curl.
 *
 * Serving the files through an API route puts them under a handler we
 * fully control, so we can emit Access-Control-Allow-Origin reliably.
 * The plugin bundle is still source-controlled at its original path;
 * the route just reads from disk on each request (tiny files, 200–500
 * bytes each, and cached at process scope after first read).
 */

import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// Source files live at apps/web/plugin-src/onlyoffice-plugin/. They
// deliberately sit OUTSIDE apps/web/public/ because Next.js serves
// public/ assets ahead of any app route with the same URL, which
// would short-circuit our CORS-bearing handler here. The Dockerfile
// copies this directory into the standalone build output so the route
// can read from it at runtime.
const SOURCE_CANDIDATES = [
  path.resolve(process.cwd(), "plugin-src/onlyoffice-plugin"),
  path.resolve(process.cwd(), "apps/web/plugin-src/onlyoffice-plugin"),
  path.resolve(process.cwd(), "../web/plugin-src/onlyoffice-plugin"),
];

const MIME_BY_EXT: Record<string, string> = {
  ".json": "application/json; charset=UTF-8",
  ".html": "text/html; charset=UTF-8",
  ".js": "application/javascript; charset=UTF-8",
  ".css": "text/css; charset=UTF-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

const fileCache = new Map<string, Buffer>();

async function resolveFile(rel: string): Promise<Buffer | null> {
  if (fileCache.has(rel)) return fileCache.get(rel) ?? null;
  // Defense in depth against path traversal — reject any `..` segments
  // before touching the filesystem.
  if (rel.split(/[/\\]/).some((s) => s === "..")) return null;
  for (const base of SOURCE_CANDIDATES) {
    const abs = path.join(base, rel);
    try {
      const buf = await fs.readFile(abs);
      fileCache.set(rel, buf);
      return buf;
    } catch {
      /* try next candidate */
    }
  }
  return null;
}

function corsHeaders(extra: Record<string, string> = {}): HeadersInit {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "*",
    ...extra,
  };
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
): Promise<NextResponse> {
  const { path: segments } = await params;
  const rel = segments.join("/");
  const buf = await resolveFile(rel);
  if (!buf) {
    return new NextResponse("not_found", { status: 404, headers: corsHeaders() });
  }
  const ext = path.extname(rel).toLowerCase();
  const contentType = MIME_BY_EXT[ext] ?? "application/octet-stream";
  return new NextResponse(new Uint8Array(buf), {
    status: 200,
    headers: corsHeaders({
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=300",
    }),
  });
}

export function OPTIONS(): NextResponse {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}
