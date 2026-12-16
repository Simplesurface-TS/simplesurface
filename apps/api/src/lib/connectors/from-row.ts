/**
 * Map a persisted `connectors` row to the executor's {@link ConnectorDefinition}.
 *
 * Lives in `lib/connectors/` (next to the executor) rather than in any one
 * route so every caller shares one mapping:
 *   - the Experts tool-step dispatcher (`routes/experts/tool-dispatch.ts`),
 *   - the chat connector dispatcher (`routes/moe/connector-chat.ts`),
 *   - the connector Test route (`routes/connectors/index.ts`).
 *
 * Keeping it neutral also means the Experts pipeline can be retired (PR-D)
 * without orphaning the chat path that reuses the same mapping.
 *
 * The jsonb columns are cast to their typed shapes here; the encrypted secret
 * stays encrypted (it's decrypted just-in-time inside the executor).
 */

import type { ConnectorRow } from "../../db/schema.js";
import type { EncryptedKeyBlob } from "../byok-crypto.js";
import type {
  ConnectorDefinition,
  ConnectorMethodValue,
  ConnectorAuthTypeValue,
  ConnectorOutputMapping,
} from "./execute.js";

export function connectorRowToDefinition(row: ConnectorRow): ConnectorDefinition {
  return {
    id: row.id,
    name: row.name,
    method: row.method as ConnectorMethodValue,
    urlTemplate: row.urlTemplate,
    headersTemplate: (row.headersTemplate as Record<string, string> | null) ?? {},
    bodyTemplate: row.bodyTemplate ?? null,
    authType: row.authType as ConnectorAuthTypeValue,
    authConfig: (row.authConfig as { paramName: string } | null) ?? null,
    authSecretRef: (row.authSecretRef as EncryptedKeyBlob | null) ?? null,
    outputMapping: (row.outputMapping as ConnectorOutputMapping | null) ?? { kind: "raw" },
  };
}
