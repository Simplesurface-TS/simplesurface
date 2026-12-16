/**
 * Connector route helpers (Phase 2) — pure serialization + cross-field
 * validation, kept out of the Fastify plugin so they're unit-testable
 * without a server/DB.
 */

import type {
  ConnectorSummary,
  ConnectorInputDecl,
  ConnectorOutputMapping,
  ConnectorAuthConfig,
  ConnectorMethodType,
  ConnectorAuthTypeValue,
} from "@simplesurface/shared";
import type { ConnectorRow } from "../../db/schema.js";

/**
 * Map a DB row to the redacted wire shape. CRITICAL: the secret
 * (`authSecretRef`) is NEVER serialized — only a `hasSecret` boolean so
 * the UI can render "key stored" without round-tripping the plaintext.
 */
export function serializeConnector(row: ConnectorRow): ConnectorSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    method: row.method as ConnectorMethodType,
    urlTemplate: row.urlTemplate,
    headersTemplate: (row.headersTemplate as Record<string, string> | null) ?? {},
    bodyTemplate: row.bodyTemplate ?? null,
    authType: row.authType as ConnectorAuthTypeValue,
    authConfig: (row.authConfig as ConnectorAuthConfig | null) ?? null,
    hasSecret: row.authSecretRef != null,
    inputSchema: (row.inputSchema as ConnectorInputDecl[] | null) ?? [],
    outputMapping: (row.outputMapping as ConnectorOutputMapping | null) ?? { kind: "raw" },
    sendsDataExternallyAck: row.sendsDataExternallyAck,
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Cross-field rules a flat Zod schema can't express. Operates on the
 * MERGED connector shape (so it serves both create and the
 * load-merge-validate update path). `secretPresent` is true when an
 * encrypted secret will exist after the write (a new one supplied, or an
 * existing one retained).
 */
export function validateConnectorShape(
  c: {
    method: ConnectorMethodType;
    bodyTemplate: string | null;
    authType: ConnectorAuthTypeValue;
    authConfig: ConnectorAuthConfig | null;
    sendsDataExternallyAck: boolean;
  },
  opts: { secretPresent: boolean }
): { error: string } | null {
  if (!c.sendsDataExternallyAck) {
    return {
      error: "You must acknowledge that this connector sends data to an external service.",
    };
  }
  if (c.method === "GET" && c.bodyTemplate != null && c.bodyTemplate.trim().length > 0) {
    return { error: "GET connectors cannot define a request body." };
  }
  switch (c.authType) {
    case "none":
      return null;
    case "bearer":
      if (!opts.secretPresent) return { error: "Bearer auth requires a secret key." };
      return null;
    case "header_key":
    case "query_key":
      if (!c.authConfig?.paramName) {
        return { error: `${c.authType} auth requires a parameter name.` };
      }
      if (!opts.secretPresent) return { error: `${c.authType} auth requires a secret key.` };
      return null;
    default:
      return { error: `Unknown auth type: ${String(c.authType)}` };
  }
}
