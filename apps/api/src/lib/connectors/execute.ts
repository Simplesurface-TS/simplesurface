/**
 * Generic HTTP connector executor (Phase 2).
 *
 * Runs a user-registered connector: renders its URL / header / body
 * templates against the step's resolved inputs, sends the request behind
 * the SSRF/egress guard, injects the decrypted secret, maps the response
 * to text, and wraps it as untrusted content before it reaches the next
 * LLM step.
 *
 * # Security invariants (load-bearing — see also egress-guard.ts)
 *
 *   - **https only + public destination.** Every URL — the initial one
 *     and every redirect hop — is re-validated by `assertUrlAllowed`,
 *     and the socket is DNS-pinned via `createGuardedLookup` so the
 *     address we connect to is the address we validated.
 *   - **Secret hygiene.** The decrypted key lives only for the duration
 *     of the request build. It is injected per `authType`, NEVER logged,
 *     and dropped on a cross-origin redirect so a hostile redirect can't
 *     exfiltrate it. The `renderedUrl` returned for the Test UI has any
 *     query-key secret redacted.
 *   - **Untrusted output.** The mapped response is wrapped via
 *     `wrapUntrustedContent` so the downstream LLM treats it as data,
 *     not instructions — the same posture as the chat web_search tool.
 *   - **Bounded cost/abuse.** ~20s timeout + ~5MB response cap, enforced
 *     with socket timeout + a streamed byte counter.
 *
 * # Two-level templating
 *
 * The caller (tool-dispatch) has already resolved the step's input
 * mappings (`{{var}}` / `{{step_N_output}}`) into concrete values. This
 * executor only substitutes the connector's own `{{input_name}}`
 * placeholders with those concrete values — URL-encoding the ones that
 * land in the URL (so a value can't inject `?`, `#`, `/`, or a new host)
 * and substituting raw into headers / body.
 *
 * # Cost
 *
 * A connector calls the USER'S OWN API with the USER'S OWN key — we are
 * not reselling it — so `costUsd` is always 0 from our metering's point
 * of view.
 */

import https from "node:https";
import { decryptKey, type EncryptedKeyBlob } from "../byok-crypto.js";
import { wrapUntrustedContent } from "../untrusted-content.js";
import { addSpanAttributes } from "../telemetry-helpers.js";
import {
  assertUrlAllowed,
  createGuardedLookup,
  EgressGuardError,
  isEgressGuardError,
} from "./egress-guard.js";

/** Default request timeout (ms). */
const DEFAULT_TIMEOUT_MS = 20_000;
/** Default response body cap (bytes). A hostile/huge response is truncated. */
const DEFAULT_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
/** Max redirect hops followed (each re-validated by the egress guard). */
const MAX_REDIRECTS = 3;
/** Cap the mapped output before wrapping (wrapUntrustedContent caps further). */
const OUTPUT_PREWRAP_CAP = 16_000;

export type ConnectorMethodValue = "GET" | "POST";
export type ConnectorAuthTypeValue = "none" | "bearer" | "header_key" | "query_key";

export interface ConnectorOutputMapping {
  kind: "raw" | "json_field";
  jsonPath?: string;
}

/**
 * The subset of a connector row the executor needs. The dispatcher
 * builds this from the DB row; the encrypted secret stays encrypted
 * until the executor decrypts it just-in-time.
 */
export interface ConnectorDefinition {
  id: string;
  name: string;
  method: ConnectorMethodValue;
  urlTemplate: string;
  headersTemplate: Record<string, string>;
  bodyTemplate: string | null;
  authType: ConnectorAuthTypeValue;
  authConfig: { paramName: string } | null;
  authSecretRef: EncryptedKeyBlob | null;
  outputMapping: ConnectorOutputMapping;
}

export interface ConnectorExecuteInput {
  connector: ConnectorDefinition;
  /** Resolved input values (no `{{}}` left); keys match the connector's declared inputs. */
  inputs: Record<string, string>;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface ConnectorExecuteResult {
  /** Untrusted-wrapped, mapped text output threaded into `{{step_N_output}}`
   *  (Experts) or handed to the LLM as the chat `tool_result` content. */
  output: string;
  /** The CLEAN mapped text, BEFORE the `<untrusted>…</untrusted>` envelope is
   *  applied. The wrapper is a prompt-injection defense meant for the LLM only;
   *  the chat tool-result card shows this readable text to the human instead. */
  mappedText: string;
  /** HTTP status of the final (post-redirect) response. */
  status: number;
  /** Rendered URL with any query-key secret redacted (for the Test UI). */
  renderedUrl: string;
  /** Always 0 — connectors call the user's own API with their own key. */
  costUsd: number;
}

/** Typed connector-execution failure (network, mapping, etc.). */
export class ConnectorExecuteError extends Error {
  readonly code: string;
  readonly status?: number;
  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = "ConnectorExecuteError";
    this.code = code;
    this.status = status;
  }
}

/** Substitute `{{name}}` placeholders. URL-encodes values when `urlEncode`. */
export function renderTemplate(
  template: string,
  inputs: Record<string, string>,
  urlEncode: boolean
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, name: string) => {
    const value = inputs[name] ?? "";
    return urlEncode ? encodeURIComponent(value) : value;
  });
}

/** Lower-case the keys of a header record so we can dedupe case-insensitively. */
function hasHeader(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((k) => k.toLowerCase() === lower);
}

/** Dot-path extractor for `json_field` mapping (supports numeric array indices). */
export function extractJsonPath(root: unknown, path: string): unknown {
  const parts = path.split(".").filter((p) => p.length > 0);
  let cur: unknown = root;
  for (const part of parts) {
    if (cur == null) return undefined;
    if (Array.isArray(cur) && /^\d+$/.test(part)) {
      cur = cur[Number(part)];
    } else if (typeof cur === "object") {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

/** Turn an extracted value into a string for the step output. */
function stringifyExtracted(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** Map a response body to the step's text output per the output mapping. */
export function mapResponse(bodyText: string, mapping: ConnectorOutputMapping): string {
  if (mapping.kind === "json_field") {
    if (!mapping.jsonPath) {
      throw new ConnectorExecuteError("invalid_output_mapping", "json_field requires a jsonPath");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      throw new ConnectorExecuteError(
        "response_not_json",
        "Response was not valid JSON but the connector maps a json_field"
      );
    }
    return stringifyExtracted(extractJsonPath(parsed, mapping.jsonPath));
  }
  // raw: return the body as-is (pre-capped; wrapUntrustedContent caps further).
  return bodyText;
}

interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  bodyText: string;
}

/**
 * One HTTPS request (no redirect following). DNS-pinned via the egress
 * guard's lookup; bounded by timeout + response-size cap.
 */
function httpsRequestOnce(
  url: URL,
  opts: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    timeoutMs: number;
    maxResponseBytes: number;
  }
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: opts.method,
        headers: opts.headers,
        // DNS-pin + connect-time re-validation (defeats rebinding).
        lookup: createGuardedLookup(),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let aborted = false;
        res.on("data", (chunk: Buffer) => {
          if (aborted) return;
          total += chunk.length;
          if (total > opts.maxResponseBytes) {
            aborted = true;
            req.destroy();
            reject(
              new ConnectorExecuteError(
                "response_too_large",
                `Response exceeded the ${opts.maxResponseBytes}-byte cap`
              )
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          if (aborted) return;
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            bodyText: Buffer.concat(chunks).toString("utf8"),
          });
        });
        res.on("error", (err) => {
          if (aborted) return;
          reject(new ConnectorExecuteError("response_error", err.message));
        });
      }
    );

    req.setTimeout(opts.timeoutMs, () => {
      req.destroy(
        new ConnectorExecuteError("timeout", `Request timed out after ${opts.timeoutMs}ms`)
      );
    });

    req.on("error", (err) => {
      // An egress-guard rejection surfaces here (the pinned lookup
      // called back with an EgressGuardError) — preserve its code.
      if (isEgressGuardError(err)) {
        reject(err);
      } else if (err instanceof ConnectorExecuteError) {
        reject(err);
      } else {
        reject(new ConnectorExecuteError("network_error", err.message));
      }
    });

    if (opts.body !== undefined && opts.method !== "GET") {
      req.write(opts.body);
    }
    req.end();
  });
}

/** Build the request headers for a hop, injecting auth only when allowed. */
function buildHeaders(
  base: Record<string, string>,
  def: ConnectorDefinition,
  secret: string | null,
  injectAuth: boolean,
  hasBody: boolean
): Record<string, string> {
  const headers: Record<string, string> = { ...base };
  // Polite default UA so the upstream doesn't reject anonymous clients.
  if (!hasHeader(headers, "user-agent")) {
    headers["User-Agent"] = "Simplesurface-Connector/1.0";
  }
  if (hasBody && !hasHeader(headers, "content-type")) {
    headers["Content-Type"] = "application/json";
  }
  if (injectAuth && secret) {
    if (def.authType === "bearer") {
      headers["Authorization"] = `Bearer ${secret}`;
    } else if (def.authType === "header_key" && def.authConfig?.paramName) {
      headers[def.authConfig.paramName] = secret;
    }
  }
  return headers;
}

/**
 * Execute a connector end-to-end. Throws {@link ConnectorExecuteError}
 * or {@link EgressGuardError} on failure (the dispatcher classifies the
 * throw as a step failure).
 */
export async function executeConnector(
  input: ConnectorExecuteInput
): Promise<ConnectorExecuteResult> {
  const { connector: def, inputs } = input;
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxResponseBytes = input.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;

  // 1) Render the URL (URL-encoding substituted values).
  let renderedUrl = renderTemplate(def.urlTemplate, inputs, true);

  // 2) query_key auth: append the secret as a query param. The connector
  //    secret is stored as the raw plaintext key (NOT JSON-wrapped like
  //    the BYOK provider keys), so decryptKey returns it directly.
  const secret = def.authSecretRef ? decryptKey(def.authSecretRef) : null;
  if (def.authType === "query_key" && def.authConfig?.paramName && secret) {
    const sep = renderedUrl.includes("?") ? "&" : "?";
    renderedUrl += `${sep}${encodeURIComponent(def.authConfig.paramName)}=${encodeURIComponent(secret)}`;
  }

  // 3) Validate the first hop BEFORE any connection (fast, clear errors).
  let validated = await assertUrlAllowed(renderedUrl);
  const originalOrigin = validated.url.origin;

  // 4) Render headers + body once (re-used across same-origin hops).
  const baseHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(def.headersTemplate ?? {})) {
    baseHeaders[k] = renderTemplate(v, inputs, false);
  }
  const renderedBody =
    def.method === "POST" && def.bodyTemplate != null
      ? renderTemplate(def.bodyTemplate, inputs, false)
      : undefined;

  // 5) Request loop with manual, re-validated redirect following.
  let method: string = def.method;
  let body = renderedBody;
  let response: RawResponse | null = null;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const sameOrigin = validated.url.origin === originalOrigin;
    const headers = buildHeaders(
      baseHeaders,
      def,
      secret,
      sameOrigin,
      body !== undefined && method !== "GET"
    );

    response = await httpsRequestOnce(validated.url, {
      method,
      headers,
      body,
      timeoutMs,
      maxResponseBytes,
    });

    // Not a redirect → done.
    if (response.status < 300 || response.status >= 400) break;

    const location = headerValue(response.headers, "location");
    if (!location) break; // 3xx without Location — treat as final.

    if (hop === MAX_REDIRECTS) {
      throw new ConnectorExecuteError("too_many_redirects", "Exceeded redirect limit");
    }

    // Resolve relative Location against the current URL, re-validate.
    const nextUrl = new URL(location, validated.url).toString();
    validated = await assertUrlAllowed(nextUrl);

    // 303 (and the common 301/302 browser behavior) → GET, drop body.
    // 307/308 preserve method + body.
    if (response.status === 303 || response.status === 301 || response.status === 302) {
      method = "GET";
      body = undefined;
    }
  }

  if (!response) {
    throw new ConnectorExecuteError("no_response", "No response from connector");
  }

  // 6) Map response → text, then wrap as untrusted before the LLM sees it.
  const mapped = mapResponse(response.bodyText, def.outputMapping).slice(0, OUTPUT_PREWRAP_CAP);
  const output = wrapUntrustedContent(
    `connector:${def.id}`,
    redactQuerySecret(renderedUrl, def),
    mapped
  );

  addSpanAttributes({
    "connector.id": def.id,
    "connector.method": def.method,
    "connector.host": validated.url.host,
    "connector.status": response.status,
    "connector.response_bytes": Buffer.byteLength(response.bodyText),
    "connector.output_mapping": def.outputMapping.kind,
  });

  return {
    output,
    mappedText: mapped,
    status: response.status,
    renderedUrl: redactQuerySecret(renderedUrl, def),
    costUsd: 0,
  };
}

/** Case-insensitive single header lookup. */
function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
}

/** Redact a query-key secret from a URL before it's shown/logged. */
export function redactQuerySecret(url: string, def: ConnectorDefinition): string {
  if (def.authType !== "query_key" || !def.authConfig?.paramName) return url;
  try {
    const u = new URL(url);
    if (u.searchParams.has(def.authConfig.paramName)) {
      u.searchParams.set(def.authConfig.paramName, "***");
    }
    return u.toString();
  } catch {
    return url;
  }
}

export { EgressGuardError };
