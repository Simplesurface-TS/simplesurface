/**
 * Generic HTTP connector executor tests (Phase 2).
 *
 * Pure helpers (renderTemplate / mapResponse / extractJsonPath /
 * redactQuerySecret) are tested directly. The end-to-end path is tested
 * with `node:https` + `node:dns` mocked — the egress guard (correctly)
 * blocks localhost, so we cannot stand up a real local server; instead
 * we mock DNS to a public IP so the guard passes for test hosts, and
 * mock https.request to simulate upstream responses + redirects.
 */

import { EventEmitter } from "node:events";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { encryptKey } from "../../byok-crypto.js";

// Master key for the encrypt/decrypt round-trip used by auth tests.
process.env.MOE_STUDIO_DEK_MASTER_KEY = "0".repeat(64);

// ── DNS mock: every host resolves to a public IP so the egress guard
//    passes. (egress-guard.test.ts covers the blocking logic.)
const lookupMock = vi.fn(
  (
    _host: string,
    _opts: unknown,
    cb: (err: Error | null, addresses: Array<{ address: string; family: number }>) => void
  ) => cb(null, [{ address: "93.184.216.34", family: 4 }])
);
vi.mock("node:dns", () => ({
  default: { lookup: (h: string, o: unknown, c: never) => lookupMock(h, o, c as never) },
}));

// ── https mock: a scripted queue of responses, recording each request.
interface Scenario {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}
interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

let scenarios: Scenario[] = [];
let recorded: RecordedRequest[] = [];

vi.mock("node:https", () => ({
  default: {
    request: (
      url: URL,
      options: { method: string; headers: Record<string, string> },
      cb: (res: EventEmitter & { statusCode: number; headers: Record<string, string> }) => void
    ) => {
      const rec: RecordedRequest = {
        url: url.toString(),
        method: options.method,
        headers: options.headers,
      };
      recorded.push(rec);
      const req = new EventEmitter() as EventEmitter & {
        setTimeout: () => unknown;
        write: (b: string) => void;
        end: () => void;
        destroy: (e?: Error) => void;
      };
      req.setTimeout = () => req;
      req.write = (b: string) => {
        rec.body = b;
      };
      req.destroy = () => {};
      req.end = () => {
        const scenario = scenarios.shift() ?? { status: 200, body: "{}" };
        queueMicrotask(() => {
          const res = new EventEmitter() as EventEmitter & {
            statusCode: number;
            headers: Record<string, string>;
          };
          res.statusCode = scenario.status;
          res.headers = scenario.headers ?? {};
          cb(res);
          queueMicrotask(() => {
            if (scenario.body) res.emit("data", Buffer.from(scenario.body));
            res.emit("end");
          });
        });
      };
      return req;
    },
  },
}));

import {
  executeConnector,
  renderTemplate,
  mapResponse,
  extractJsonPath,
  redactQuerySecret,
  type ConnectorDefinition,
} from "../execute.js";

function makeDef(overrides: Partial<ConnectorDefinition> = {}): ConnectorDefinition {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    name: "Test API",
    method: "GET",
    urlTemplate: "https://api.example.com/search?q={{query}}",
    headersTemplate: {},
    bodyTemplate: null,
    authType: "none",
    authConfig: null,
    authSecretRef: null,
    outputMapping: { kind: "raw" },
    ...overrides,
  };
}

beforeEach(() => {
  scenarios = [];
  recorded = [];
  lookupMock.mockClear();
});

describe("renderTemplate", () => {
  it("URL-encodes values when urlEncode=true", () => {
    expect(renderTemplate("q={{q}}", { q: "a b&c" }, true)).toBe("q=a%20b%26c");
  });
  it("substitutes raw when urlEncode=false", () => {
    expect(renderTemplate("X: {{v}}", { v: "a b&c" }, false)).toBe("X: a b&c");
  });
  it("replaces a missing input with empty string", () => {
    expect(renderTemplate("q={{missing}}", {}, true)).toBe("q=");
  });
});

describe("extractJsonPath", () => {
  const obj = { data: { items: [{ title: "first" }, { title: "second" }], count: 2 } };
  it("walks dotted object paths", () => {
    expect(extractJsonPath(obj, "data.count")).toBe(2);
  });
  it("indexes into arrays", () => {
    expect(extractJsonPath(obj, "data.items.1.title")).toBe("second");
  });
  it("returns undefined for a missing path", () => {
    expect(extractJsonPath(obj, "data.nope.deep")).toBeUndefined();
  });
});

describe("mapResponse", () => {
  it("returns the raw body for kind=raw", () => {
    expect(mapResponse("hello world", { kind: "raw" })).toBe("hello world");
  });
  it("extracts + stringifies a json_field", () => {
    expect(mapResponse('{"a":{"b":"x"}}', { kind: "json_field", jsonPath: "a.b" })).toBe("x");
  });
  it("pretty-prints an extracted object", () => {
    const out = mapResponse('{"a":{"b":[1,2]}}', { kind: "json_field", jsonPath: "a.b" });
    expect(out).toContain("[\n");
  });
  it("throws response_not_json when the body is not JSON", () => {
    expect.assertions(1);
    try {
      mapResponse("not json", { kind: "json_field", jsonPath: "a" });
    } catch (err) {
      expect((err as { code: string }).code).toBe("response_not_json");
    }
  });
});

describe("redactQuerySecret", () => {
  it("masks the query-key secret param", () => {
    const def = makeDef({ authType: "query_key", authConfig: { paramName: "api_key" } });
    const out = redactQuerySecret("https://api.example.com/?api_key=SECRET&x=1", def);
    expect(out).toContain("api_key=***");
    expect(out).not.toContain("SECRET");
  });
  it("is a no-op for non-query_key auth", () => {
    const def = makeDef({ authType: "bearer" });
    expect(redactQuerySecret("https://api.example.com/?x=1", def)).toBe(
      "https://api.example.com/?x=1"
    );
  });
});

describe("executeConnector (https + dns mocked)", () => {
  it("renders the URL, returns wrapped output, and reports costUsd=0", async () => {
    scenarios = [{ status: 200, body: "RESULT BODY" }];
    const res = await executeConnector({
      connector: makeDef(),
      inputs: { query: "acme corp" },
    });
    expect(recorded[0].url).toBe("https://api.example.com/search?q=acme%20corp");
    expect(res.status).toBe(200);
    expect(res.costUsd).toBe(0);
    // Output is wrapped as untrusted content.
    expect(res.output).toContain("<web_content");
    expect(res.output).toContain("RESULT BODY");
  });

  it("injects a Bearer token from the encrypted secret", async () => {
    scenarios = [{ status: 200, body: "ok" }];
    await executeConnector({
      connector: makeDef({ authType: "bearer", authSecretRef: encryptKey("sk-test-123") }),
      inputs: { query: "x" },
    });
    expect(recorded[0].headers["Authorization"]).toBe("Bearer sk-test-123");
  });

  it("injects a custom header key", async () => {
    scenarios = [{ status: 200, body: "ok" }];
    await executeConnector({
      connector: makeDef({
        authType: "header_key",
        authConfig: { paramName: "X-API-Key" },
        authSecretRef: encryptKey("hk-987"),
      }),
      inputs: { query: "x" },
    });
    expect(recorded[0].headers["X-API-Key"]).toBe("hk-987");
  });

  it("appends + redacts a query-key secret", async () => {
    scenarios = [{ status: 200, body: "ok" }];
    const res = await executeConnector({
      connector: makeDef({
        authType: "query_key",
        authConfig: { paramName: "api_key" },
        authSecretRef: encryptKey("qk-555"),
      }),
      inputs: { query: "x" },
    });
    // The real request carries the secret…
    expect(recorded[0].url).toContain("api_key=qk-555");
    // …but the returned/displayed URL redacts it.
    expect(res.renderedUrl).toContain("api_key=***");
    expect(res.renderedUrl).not.toContain("qk-555");
  });

  it("sends a POST body with a default JSON content-type", async () => {
    scenarios = [{ status: 200, body: "{}" }];
    await executeConnector({
      connector: makeDef({
        method: "POST",
        urlTemplate: "https://api.example.com/ingest",
        bodyTemplate: '{"q":"{{query}}"}',
      }),
      inputs: { query: "hello" },
    });
    expect(recorded[0].method).toBe("POST");
    expect(recorded[0].body).toBe('{"q":"hello"}');
    expect(recorded[0].headers["Content-Type"]).toBe("application/json");
  });

  it("follows a redirect and re-validates the hop", async () => {
    scenarios = [
      { status: 302, headers: { location: "https://api2.example.com/final" } },
      { status: 200, body: "AFTER REDIRECT" },
    ];
    const res = await executeConnector({ connector: makeDef(), inputs: { query: "x" } });
    expect(recorded).toHaveLength(2);
    expect(recorded[1].url).toBe("https://api2.example.com/final");
    expect(res.output).toContain("AFTER REDIRECT");
  });

  it("drops the auth secret on a cross-origin redirect", async () => {
    scenarios = [
      { status: 302, headers: { location: "https://other.example.com/final" } },
      { status: 200, body: "ok" },
    ];
    await executeConnector({
      connector: makeDef({ authType: "bearer", authSecretRef: encryptKey("sk-secret") }),
      inputs: { query: "x" },
    });
    // First hop (same origin) carries auth; cross-origin hop must not.
    expect(recorded[0].headers["Authorization"]).toBe("Bearer sk-secret");
    expect(recorded[1].headers["Authorization"]).toBeUndefined();
  });

  it("rejects a redirect to a blocked (metadata) host", async () => {
    // DNS mock returns the metadata link-local address for the 2nd host.
    lookupMock.mockImplementationOnce((_h, _o, cb) =>
      cb(null, [{ address: "93.184.216.34", family: 4 }])
    ); // pre-flight hop 1
    scenarios = [{ status: 302, headers: { location: "https://169.254.169.254/latest" } }];
    await expect(
      executeConnector({ connector: makeDef(), inputs: { query: "x" } })
    ).rejects.toMatchObject({ code: "egress_blocked" });
  });

  it("sends a plain request through", async () => {
    scenarios = [{ status: 200, body: "ok" }];
    const res = await executeConnector({
      connector: makeDef(),
      inputs: { query: "quarterly market trends" },
    });
    expect(res.status).toBe(200);
    expect(recorded).toHaveLength(1);
  });
});
