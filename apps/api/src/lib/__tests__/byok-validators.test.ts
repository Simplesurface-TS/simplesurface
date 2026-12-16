/**
 * byok-validators.test.ts — Moe Studio B4.
 *
 * Exercises the per-provider validators with a stubbed global
 * `fetch`. We assert:
 *
 *   - happy path → { ok: true, validatedAt: ISO }
 *   - 401/403 → { ok: false, error: "...rejected..." }
 *   - network failure (fetch throws) → { ok: false, error: "Could
 *     not reach..." }
 *   - missing payload field → bail with a generic message (no fetch
 *     call made)
 *
 * The Gemini validator does structural validation + a real Vertex
 * `generateContent` ping. The `google-auth-library` JWT.authorize()
 * call is mocked at module level so unit tests never mint a real
 * Google token; the Vertex fetch is mocked via the same
 * `mockFetchOnce` helper as the other providers.
 *
 * We never assert on the fetch URL more strictly than "the provider
 * domain appears in it" — pinning the exact endpoint path makes the
 * test brittle when a provider tweaks their REST surface, and the
 * unit-level value of these tests is the dispatch logic + error
 * mapping, not endpoint accuracy. The latter is a CI-against-staging
 * concern.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { validateProviderKey } from "../byok-validators.js";

// Mock google-auth-library so unit tests never hit Google's OAuth2
// token endpoint. Each test resets the implementation via
// `mockJwtAuthorize` below to simulate success / failure.
const mockJwtAuthorize = vi.fn();
vi.mock("google-auth-library", () => ({
  JWT: vi.fn().mockImplementation(() => ({
    authorize: mockJwtAuthorize,
  })),
}));

function mockFetchOnce(response: Partial<Response> | "throw") {
  const fetchMock =
    response === "throw"
      ? vi.fn().mockRejectedValue(new TypeError("network down"))
      : vi.fn().mockResolvedValue({
          ok: response.ok ?? true,
          status: response.status ?? 200,
          text: async () => "",
          ...response,
        });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  // Default: JWT auth succeeds. Per-test overrides simulate failure.
  mockJwtAuthorize.mockReset();
  mockJwtAuthorize.mockResolvedValue({ access_token: "ya29.test-token" });
});

const VALID_SA = {
  type: "service_account",
  project_id: "test-project",
  private_key_id: "kid-1",
  private_key: "-----BEGIN PRIVATE KEY-----\nMIIEvQ\n-----END PRIVATE KEY-----",
  client_email: "x@test-project.iam.gserviceaccount.com",
  token_uri: "https://oauth2.googleapis.com/token",
};

describe("validateProviderKey — Anthropic", () => {
  it("returns ok on 200", async () => {
    const fetchMock = mockFetchOnce({ ok: true, status: 200 });
    const r = await validateProviderKey("anthropic", { apiKey: "sk-ant-xxx" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.validatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(fetchMock.mock.calls[0]![0]).toContain("api.anthropic.com");
  });

  it("maps 401 to a 'rejected' error message", async () => {
    mockFetchOnce({ ok: false, status: 401 });
    const r = await validateProviderKey("anthropic", { apiKey: "sk-ant-xxx" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/rejected/i);
  });

  it("maps a network error to a 'could not reach' message", async () => {
    mockFetchOnce("throw");
    const r = await validateProviderKey("anthropic", { apiKey: "sk-ant-xxx" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/could not reach/i);
  });

  it("bails (no fetch) when apiKey is missing", async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    const r = await validateProviderKey("anthropic", {});
    expect(r.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("validateProviderKey — OpenAI", () => {
  it("returns ok on 200", async () => {
    const fetchMock = mockFetchOnce({ ok: true, status: 200 });
    const r = await validateProviderKey("openai", { apiKey: "sk-xxx" });
    expect(r.ok).toBe(true);
    expect(fetchMock.mock.calls[0]![0]).toContain("api.openai.com");
  });

  it("maps 401 to a 'rejected' error", async () => {
    mockFetchOnce({ ok: false, status: 401 });
    const r = await validateProviderKey("openai", { apiKey: "sk-bad" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/rejected/i);
  });

  it("maps a network error", async () => {
    mockFetchOnce("throw");
    const r = await validateProviderKey("openai", { apiKey: "sk-xxx" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/could not reach/i);
  });
});

describe("validateProviderKey — Gemini (Vertex AI)", () => {
  it("returns ok when JWT auth + Vertex generateContent both succeed", async () => {
    const fetchMock = mockFetchOnce({ ok: true, status: 200 });
    const r = await validateProviderKey("gemini", { serviceAccount: VALID_SA });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.validatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(mockJwtAuthorize).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toContain("aiplatform.googleapis.com");
    expect(fetchMock.mock.calls[0]![0]).toContain(VALID_SA.project_id);
  });

  it("returns IAM-denied error on Vertex 403", async () => {
    mockFetchOnce({ ok: false, status: 403 });
    const r = await validateProviderKey("gemini", { serviceAccount: VALID_SA });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatch(/Vertex AI/);
      expect(r.error).toMatch(/Vertex AI User|API is enabled/i);
    }
  });

  it("returns API-not-enabled error on Vertex 404", async () => {
    mockFetchOnce({ ok: false, status: 404 });
    const r = await validateProviderKey("gemini", { serviceAccount: VALID_SA });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatch(/not available|API is enabled/i);
      expect(r.error).toMatch(/404/);
    }
  });

  it("returns generic rejection on other Vertex non-2xx (e.g. 500)", async () => {
    mockFetchOnce({ ok: false, status: 500 });
    const r = await validateProviderKey("gemini", { serviceAccount: VALID_SA });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/Vertex AI rejected/i);
  });

  it("returns auth error when JWT.authorize() throws", async () => {
    mockJwtAuthorize.mockRejectedValueOnce(new Error("invalid_grant"));
    const fetchMock = mockFetchOnce({ ok: true });
    const r = await validateProviderKey("gemini", { serviceAccount: VALID_SA });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/authenticate to Google/i);
    // Should NOT have made the Vertex call when token mint failed.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns auth error when JWT.authorize() yields no access_token", async () => {
    mockJwtAuthorize.mockResolvedValueOnce({ access_token: null });
    const fetchMock = mockFetchOnce({ ok: true });
    const r = await validateProviderKey("gemini", { serviceAccount: VALID_SA });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/authenticate to Google/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps a Vertex network error to a 'could not reach' message", async () => {
    mockFetchOnce("throw");
    const r = await validateProviderKey("gemini", { serviceAccount: VALID_SA });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/could not reach vertex/i);
  });

  it("rejects (no JWT, no fetch) when required fields are missing", async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    const r = await validateProviderKey("gemini", {
      serviceAccount: { type: "service_account", project_id: "p" },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/missing required fields/i);
    expect(mockJwtAuthorize).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects when `type` is wrong", async () => {
    const r = await validateProviderKey("gemini", {
      serviceAccount: { ...VALID_SA, type: "user_account" },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/service_account/);
    expect(mockJwtAuthorize).not.toHaveBeenCalled();
  });

  it("rejects when private_key doesn't look PEM-encoded", async () => {
    const r = await validateProviderKey("gemini", {
      serviceAccount: { ...VALID_SA, private_key: "not-a-pem-key" },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/private_key/i);
    expect(mockJwtAuthorize).not.toHaveBeenCalled();
  });

  it("rejects when serviceAccount is missing entirely", async () => {
    const r = await validateProviderKey("gemini", {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/service-account/i);
    expect(mockJwtAuthorize).not.toHaveBeenCalled();
  });
});

describe("validateProviderKey — Groq", () => {
  it("ok on 200", async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    const r = await validateProviderKey("groq", { apiKey: "gsk_xxx" });
    expect(r.ok).toBe(true);
    expect(fetchMock.mock.calls[0]![0]).toContain("api.groq.com");
  });

  it("401 → rejected", async () => {
    mockFetchOnce({ ok: false, status: 401 });
    const r = await validateProviderKey("groq", { apiKey: "gsk_bad" });
    expect(r.ok).toBe(false);
  });

  it("network error → could not reach", async () => {
    mockFetchOnce("throw");
    const r = await validateProviderKey("groq", { apiKey: "gsk_xxx" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/could not reach/i);
  });
});

describe("validateProviderKey — Fireworks", () => {
  it("ok on 200", async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    const r = await validateProviderKey("fireworks", { apiKey: "fw_xxx" });
    expect(r.ok).toBe(true);
    expect(fetchMock.mock.calls[0]![0]).toContain("fireworks.ai");
  });

  it("403 → rejected", async () => {
    mockFetchOnce({ ok: false, status: 403 });
    const r = await validateProviderKey("fireworks", { apiKey: "fw_bad" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/rejected/i);
  });

  it("network error → could not reach", async () => {
    mockFetchOnce("throw");
    const r = await validateProviderKey("fireworks", { apiKey: "fw_xxx" });
    expect(r.ok).toBe(false);
  });
});

describe("validateProviderKey — Perplexity", () => {
  it("ok on 200", async () => {
    const fetchMock = mockFetchOnce({ ok: true });
    const r = await validateProviderKey("perplexity", { apiKey: "pplx-xxx" });
    expect(r.ok).toBe(true);
    expect(fetchMock.mock.calls[0]![0]).toContain("perplexity.ai");
  });

  it("429 → rate-limited error message", async () => {
    mockFetchOnce({ ok: false, status: 429 });
    const r = await validateProviderKey("perplexity", { apiKey: "pplx-xxx" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/rate-limit/i);
  });

  it("network error → could not reach", async () => {
    mockFetchOnce("throw");
    const r = await validateProviderKey("perplexity", { apiKey: "pplx-xxx" });
    expect(r.ok).toBe(false);
  });
});

describe("validateProviderKey — error-leak guard", () => {
  it("never includes the api key in the error string", async () => {
    mockFetchOnce({ ok: false, status: 401 });
    const distinctiveKey = "sk-distinctive-test-value-12345";
    const r = await validateProviderKey("openai", { apiKey: distinctiveKey });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).not.toContain(distinctiveKey);
      // Also guard against leaking a prefix of the key.
      expect(r.error).not.toContain("distinctive");
    }
  });
});
