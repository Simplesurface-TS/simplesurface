/**
 * The OnlyOffice bridge plugin is framed by the Document Server. From 2026-06-02 to 2026-09-13 every web route —
 * the plugin files included — sent `X-Frame-Options: SAMEORIGIN`, the browser refused to show the plugin page inside
 * the editor, and the bridge never started (no editor command worked). These tests pin the split: plugin files may be
 * framed by this app and the Document Server (frame-ancestors is checked against every ancestor: app → editor →
 * plugin); every other route keeps SAMEORIGIN.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { headerRoutes, ONLYOFFICE_ORIGIN, PLUGIN_ROUTE_PREFIX } from "../security-headers";

// next.config `source` patterns use path-to-regexp; a parenthesised group is a plain regex, and `:path*` is a
// named wildcard. Enough of it is reproduced here to decide which entries apply to a path.
function applies(source: string, pathname: string) {
  const pattern = source.replace(/:path\*/g, ".*");
  return new RegExp(`^${pattern}$`).test(pathname);
}

function headersFor(pathname: string) {
  const out = new Map<string, string>();
  for (const route of headerRoutes()) {
    if (applies(route.source, pathname)) for (const h of route.headers) out.set(h.key, h.value);
  }
  return out;
}

describe("security headers", () => {
  it("lets this app and the Document Server (every ancestor of the plugin frame) frame the plugin files", () => {
    for (const file of ["config.json", "index.html", "pluginCode.js"]) {
      const h = headersFor(`${PLUGIN_ROUTE_PREFIX}blitz/${file}`);
      expect(h.has("X-Frame-Options")).toBe(false);
      expect(h.get("Content-Security-Policy")).toBe(`frame-ancestors 'self' ${ONLYOFFICE_ORIGIN}`);
      expect(h.get("Strict-Transport-Security")).toMatch(/max-age=/);
    }
  });

  it("keeps SAMEORIGIN framing on every other route", () => {
    for (const p of [
      "/",
      "/dashboard",
      "/workspace/abc",
      "/onlyoffice-pluginx",
      "/api/csp-report",
    ]) {
      const h = headersFor(p);
      expect(h.get("X-Frame-Options")).toBe("SAMEORIGIN");
      expect(h.has("Content-Security-Policy")).toBe(false);
    }
  });

  it("still long-caches the pdf.js worker", () => {
    expect(headersFor("/pdf.worker.min.mjs").get("Cache-Control")).toContain("immutable");
  });
});

describe("bridge plugin manifest", () => {
  // OnlyOffice reads `EditorsSupport`; the manifest said `EditorsSupported` until 2026-09-13.
  it("declares the editors it supports under the key OnlyOffice reads", () => {
    const manifest = JSON.parse(
      fs.readFileSync(
        path.resolve(__dirname, "../../plugin-src/onlyoffice-plugin/blitz/config.json"),
        "utf8"
      )
    );
    expect(manifest.variations[0].EditorsSupport).toEqual(["word", "cell", "slide"]);
    expect(manifest.variations[0]).not.toHaveProperty("EditorsSupported");
  });

  // Review S7: the report-only CSP must allow each environment's API origin (staging calls api-staging).
  it("lets the app reach the production and staging API origins (https, the websocket, and images)", () => {
    const csp = headersFor("/dashboard").get("Content-Security-Policy-Report-Only") ?? "";
    const directive = (name: string) =>
      (csp.split(";").find((d) => d.trim().startsWith(`${name} `)) ?? "").trim().split(/\s+/);
    for (const origin of ["https://api.simplesurface.ai", "https://api-staging.simplesurface.ai"]) {
      expect(directive("connect-src")).toContain(origin);
      expect(directive("connect-src")).toContain(origin.replace("https://", "wss://"));
      expect(directive("img-src")).toContain(origin);
    }
  });
});
