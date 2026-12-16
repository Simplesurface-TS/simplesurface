/**
 * Connector route helpers — pure serialization + cross-field validation.
 */

import { describe, it, expect } from "vitest";
import { serializeConnector, validateConnectorShape } from "../helpers.js";
import type { ConnectorRow } from "../../../db/schema.js";

function makeRow(overrides: Partial<ConnectorRow> = {}): ConnectorRow {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    ownerUserId: "u1",
    orgId: null,
    name: "Weather",
    description: "Gets weather",
    method: "GET",
    urlTemplate: "https://api.example.com/w?city={{city}}",
    headersTemplate: { Accept: "application/json" },
    bodyTemplate: null,
    authType: "bearer",
    authConfig: null,
    authSecretRef: { v: 1, iv: "x", tag: "y", ciphertext: "z" },
    inputSchema: [{ name: "city", label: "City", description: "", required: true }],
    outputMapping: { kind: "raw" },
    sendsDataExternallyAck: true,
    enabled: true,
    createdAt: new Date("2026-06-07T00:00:00.000Z"),
    updatedAt: new Date("2026-06-07T00:00:00.000Z"),
    deletedAt: null,
    ...overrides,
  } as ConnectorRow;
}

describe("serializeConnector", () => {
  it("NEVER leaks the secret — only a hasSecret boolean", () => {
    const out = serializeConnector(makeRow());
    expect(out.hasSecret).toBe(true);
    expect(out).not.toHaveProperty("authSecretRef");
    expect(out).not.toHaveProperty("auth_secret_ref");
    // No ciphertext anywhere in the serialized JSON.
    expect(JSON.stringify(out)).not.toContain("ciphertext");
  });

  it("reports hasSecret=false when no secret is stored", () => {
    const out = serializeConnector(makeRow({ authType: "none", authSecretRef: null }));
    expect(out.hasSecret).toBe(false);
  });

  it("serializes dates to ISO strings + carries the wire fields", () => {
    const out = serializeConnector(makeRow());
    expect(out.createdAt).toBe("2026-06-07T00:00:00.000Z");
    expect(out.method).toBe("GET");
    expect(out.inputSchema[0].name).toBe("city");
  });
});

describe("validateConnectorShape", () => {
  const base = {
    method: "GET" as const,
    bodyTemplate: null,
    authType: "none" as const,
    authConfig: null,
    sendsDataExternallyAck: true,
  };

  it("requires the external-data acknowledgment", () => {
    expect(
      validateConnectorShape({ ...base, sendsDataExternallyAck: false }, { secretPresent: false })
    ).toMatchObject({ error: expect.stringContaining("acknowledge") });
  });

  it("rejects a body on a GET connector", () => {
    expect(
      validateConnectorShape({ ...base, bodyTemplate: '{"a":1}' }, { secretPresent: false })
    ).toMatchObject({ error: expect.stringContaining("GET") });
  });

  it("passes for auth=none with no secret", () => {
    expect(validateConnectorShape(base, { secretPresent: false })).toBeNull();
  });

  it("bearer requires a secret", () => {
    expect(
      validateConnectorShape({ ...base, authType: "bearer" }, { secretPresent: false })
    ).toMatchObject({ error: expect.stringContaining("secret") });
    expect(
      validateConnectorShape({ ...base, authType: "bearer" }, { secretPresent: true })
    ).toBeNull();
  });

  it("header_key/query_key require a paramName + secret", () => {
    expect(
      validateConnectorShape({ ...base, authType: "header_key" }, { secretPresent: true })
    ).toMatchObject({ error: expect.stringContaining("parameter name") });
    expect(
      validateConnectorShape(
        { ...base, authType: "query_key", authConfig: { paramName: "api_key" } },
        { secretPresent: false }
      )
    ).toMatchObject({ error: expect.stringContaining("secret") });
    expect(
      validateConnectorShape(
        { ...base, authType: "header_key", authConfig: { paramName: "X-Key" } },
        { secretPresent: true }
      )
    ).toBeNull();
  });
});
