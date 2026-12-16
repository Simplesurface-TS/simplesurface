/**
 * Shared SSRF guard for Document Server URLs.
 *
 * The save callback's version of these checks was a Sprint 17.x
 * hardening deliverable; the Save-Copy-as relay now reuses the same
 * function, so this suite is the contract for both. The reason strings
 * are wire messages the save-callback route tests assert on — renaming
 * one silently changes an API response.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { validateDocumentServerUrl } from "../ds-url.js";

const ALLOWED = "https://docs.example.com";

let priorUrl: string | undefined;
let priorEnv: string | undefined;

beforeEach(() => {
  priorUrl = process.env.ONLYOFFICE_URL;
  priorEnv = process.env.NODE_ENV;
  process.env.ONLYOFFICE_URL = ALLOWED;
  process.env.NODE_ENV = "test";
});

afterEach(() => {
  if (priorUrl === undefined) delete process.env.ONLYOFFICE_URL;
  else process.env.ONLYOFFICE_URL = priorUrl;
  if (priorEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = priorEnv;
});

describe("validateDocumentServerUrl", () => {
  it("accepts a URL on the configured Document Server host", () => {
    const result = validateDocumentServerUrl(`${ALLOWED}/cache/files/out.pptx`);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.url.host).toBe("docs.example.com");
  });

  it("rejects an unparseable URL", () => {
    const result = validateDocumentServerUrl("not a url");
    expect(result).toMatchObject({ ok: false, reason: "malformed_download_url" });
  });

  it("rejects a different host and reports both sides for the log", () => {
    const result = validateDocumentServerUrl("https://evil.example.net/x.pptx");
    expect(result).toMatchObject({
      ok: false,
      reason: "disallowed_download_host",
      host: "evil.example.net",
      allowedHost: "docs.example.com",
    });
  });

  it("rejects a host that merely SUFFIXES the allowed one", () => {
    // `docs.example.com.evil.net` must not pass a naive endsWith check.
    const result = validateDocumentServerUrl("https://docs.example.com.evil.net/x.pptx");
    expect(result).toMatchObject({ ok: false, reason: "disallowed_download_host" });
  });

  it("treats a different port as a different host", () => {
    const result = validateDocumentServerUrl("https://docs.example.com:8443/x.pptx");
    expect(result).toMatchObject({ ok: false, reason: "disallowed_download_host" });
  });

  it("denies everything when ONLYOFFICE_URL is unset (fails closed)", () => {
    delete process.env.ONLYOFFICE_URL;
    const result = validateDocumentServerUrl(`${ALLOWED}/x.pptx`);
    expect(result).toMatchObject({ ok: false, reason: "disallowed_download_host" });
  });

  it("denies everything when ONLYOFFICE_URL is unparseable (fails closed)", () => {
    process.env.ONLYOFFICE_URL = "not-a-url";
    const result = validateDocumentServerUrl(`${ALLOWED}/x.pptx`);
    expect(result).toMatchObject({ ok: false, reason: "disallowed_download_host" });
  });

  it("allows http outside production so local dev against a plain-HTTP DS works", () => {
    process.env.ONLYOFFICE_URL = "http://docs.example.com";
    const result = validateDocumentServerUrl("http://docs.example.com/x.pptx");
    expect(result.ok).toBe(true);
  });

  it("rejects http in production even on the allowed host", () => {
    process.env.ONLYOFFICE_URL = "http://docs.example.com";
    process.env.NODE_ENV = "production";
    const result = validateDocumentServerUrl("http://docs.example.com/x.pptx");
    expect(result).toMatchObject({
      ok: false,
      reason: "insecure_download_url",
      protocol: "http:",
    });
  });

  it("rejects a non-http scheme pointed at the allowed host", () => {
    // `file:` and friends parse fine; the host check is what stops them.
    const result = validateDocumentServerUrl("file:///etc/passwd");
    expect(result.ok).toBe(false);
  });
});
