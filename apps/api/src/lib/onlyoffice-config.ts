/**
 * OnlyOffice Document Server config builder + JWT signer.
 *
 * OnlyOffice requires the backend to:
 *   1. Return a config object that the browser-side DocsAPI.DocEditor
 *      constructor uses to instantiate the editor.
 *   2. Sign the config payload with HMAC-SHA256 using a shared secret
 *      so the Document Server can verify the request came from Simplesurface.
 *
 * Enabled when ONLYOFFICE_ENABLED=1. The Document Server URL and
 * shared secret come from env vars. When disabled, the frontend falls
 * back to the "Download to view in PowerPoint" UI.
 *
 * Docs: https://api.onlyoffice.com/docs/docs-api/usage-api/config/
 */

import crypto from "node:crypto";
import { timingSafeEqualStr } from "./timing-safe-compare.js";

export const ONLYOFFICE_ENABLED = process.env.ONLYOFFICE_ENABLED === "1";
const ONLYOFFICE_URL = process.env.ONLYOFFICE_URL || "";
const ONLYOFFICE_JWT_SECRET = process.env.ONLYOFFICE_JWT_SECRET || "";
/**
 * Base URL where the OnlyOffice Document Server can reach the
 * Simplesurface API to fetch the file body and post save callbacks. In local dev
 * (docker-compose) this is typically host.docker.internal:8080.
 *
 * Sprint 12.6 (D2.8): in production we REFUSE to silently fall
 * through to the host.docker.internal default. A misconfigured
 * Cloud Run revision would happily serve an editor config whose
 * download URL targets a Docker-only hostname → DS would fail
 * fetch → editor would never load, and the cause would be
 * invisible until someone read the DS logs. The throw at module
 * import surfaces it in the container start logs immediately.
 */
const NODE_ENV = process.env.NODE_ENV;
const ONLYOFFICE_CALLBACK_URL_ENV = process.env.ONLYOFFICE_CALLBACK_URL;
const ONLYOFFICE_PLUGIN_BASE_URL_ENV = process.env.ONLYOFFICE_PLUGIN_BASE_URL;
const PUBLIC_API_URL_ENV = process.env.PUBLIC_API_URL;
const PUBLIC_WEB_URL_ENV = process.env.PUBLIC_WEB_URL;

if (NODE_ENV === "production") {
  if (!ONLYOFFICE_CALLBACK_URL_ENV && !PUBLIC_API_URL_ENV) {
    throw new Error(
      "onlyoffice_misconfigured: in production either ONLYOFFICE_CALLBACK_URL or PUBLIC_API_URL must be set; refusing to fall back to host.docker.internal"
    );
  }
  if (!ONLYOFFICE_PLUGIN_BASE_URL_ENV && !PUBLIC_WEB_URL_ENV) {
    throw new Error(
      "onlyoffice_misconfigured: in production either ONLYOFFICE_PLUGIN_BASE_URL or PUBLIC_WEB_URL must be set; refusing to fall back to host.docker.internal"
    );
  }
  // Sprint 17.x — JWT secret is the entire access-control story for
  // the /onlyoffice-save callback (route runs outside the Clerk auth
  // hook because DS posts to it server-to-server). Refusing to boot
  // when OnlyOffice is enabled but the secret is unset closes the
  // "silent-skip in dev got deployed into prod" failure mode where
  // verifyOnlyOfficeJwt returns null on an unset secret. Defence-in-
  // depth — the route handler also requires a token unconditionally;
  // this guard makes a misconfigured deploy fail loudly at boot
  // instead of serving an unauthenticated callback.
  if (process.env.ONLYOFFICE_ENABLED === "1" && !ONLYOFFICE_JWT_SECRET) {
    throw new Error(
      "onlyoffice_misconfigured: in production ONLYOFFICE_JWT_SECRET must be set when ONLYOFFICE_ENABLED=1; refusing to start with an unauthenticated save callback"
    );
  }
}

const CALLBACK_BASE =
  ONLYOFFICE_CALLBACK_URL_ENV || PUBLIC_API_URL_ENV || "http://host.docker.internal:8080";

/**
 * Public base URL where the Simplesurface web app serves the OnlyOffice
 * plugin bundle from (apps/web/public/onlyoffice-plugin). The Document
 * Server fetches `${PLUGIN_BASE}/onlyoffice-plugin/blitz/config.json`
 * and then `index.html` + `pluginCode.js` relative to the manifest.
 * (The `blitz/` segment in the path is the plugin's folder name; it
 * stays load-bearing alongside the BLITZ_PLUGIN_GUID literal so existing
 * editor sessions don't orphan.)
 *
 * In prod this is the web domain (https://app.simplesurface.ai).
 * In local dev it's http://host.docker.internal:3000 so the DS container
 * can reach the Next.js dev server on the host.
 */
const PLUGIN_BASE =
  ONLYOFFICE_PLUGIN_BASE_URL_ENV || PUBLIC_WEB_URL_ENV || "http://host.docker.internal:3000";

/**
 * GUID of the Blitz bridge plugin. Must match the `guid` field in
 * apps/web/public/onlyoffice-plugin/blitz/config.json. Stored as a
 * constant (not env) because renaming it would orphan existing editor
 * sessions — the server expects this exact string.
 */
const BLITZ_PLUGIN_GUID = "asc.blitz-bridge-v1-0000-0000-000000000001";

export type OODocumentType = "word" | "cell" | "slide";

const FILE_TYPE_MAP: Record<string, OODocumentType> = {
  docx: "word",
  xlsx: "cell",
  pptx: "slide",
};

export interface EditorConfigParams {
  /** GCS object identifier (`documents.file_id`). The Document
   * Server caches by `key`, which is derived from this; changing
   * the value would invalidate every live editor session. */
  fileId: string;
  /**
   * Sprint 12.5h: documents row id. The save callback URL targets
   * the unified `/documents/:docId/onlyoffice-save` route so the
   * handler can resolve the row directly without an extra
   * file_id → documents lookup. Optional for back-compat with any
   * caller that hasn't been updated yet — when omitted the
   * callback URL falls back to the legacy /files/:fileId/onlyoffice-save
   * shape (which the documents route still serves as a compat
   * shim).
   */
  docId?: string;
  /**
   * Sprint 12.6 (D1.1) — `documents.version`. Folded into the
   * Document Server cache key so DS reuses its converted output
   * across re-opens of an UNCHANGED doc. The save-callback handler
   * bumps documents.version atomically on every successful save
   * (statuses 2 + 6); the rename handler bumps it too because the
   * cached title would otherwise go stale. The result: the same
   * (fileId, version) pair gets the same key → DS cache hit →
   * sub-second re-open of an unchanged doc instead of the 10–30s
   * full-conversion cycle the random-suffix key forced.
   *
   * Optional only because some test paths bypass the route handler.
   * When omitted, falls back to the pre-12.6 random-suffix behavior
   * so undeclared call sites keep working (just without the cache
   * benefit).
   */
  version?: number;
  workspaceId: string;
  fileName: string;
  /** Extension only, e.g. "pptx" */
  fileType: string;
  /** Absolute URL the Document Server uses to fetch the file body. */
  downloadUrl: string;
  userId?: string;
  userName?: string;
  mode?: "edit" | "view";
}

export interface EditorConfigResponse {
  documentServerUrl: string;
  config: Record<string, unknown>;
}

/**
 * HMAC-SHA256 sign a config object with the shared secret. OnlyOffice
 * attaches the resulting JWT to the config under `token`; the Document
 * Server verifies it on receipt. Standards-compliant `alg: HS256`.
 *
 * Sprint 16 §3.9: exported (was private) so the preview helper at
 * apps/api/src/lib/onlyoffice/preview.ts can sign converter requests
 * with the same secret + algorithm.
 */
export function signJwt(payload: Record<string, unknown>, secret: string): string {
  const b64 = (s: string) => Buffer.from(s).toString("base64url");
  const header = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64(JSON.stringify(payload));
  const data = `${header}.${body}`;
  const sig = crypto.createHmac("sha256", secret).update(data).digest("base64url");
  return `${data}.${sig}`;
}

export function buildEditorConfig(params: EditorConfigParams): EditorConfigResponse {
  if (!ONLYOFFICE_ENABLED) {
    throw new Error("onlyoffice_disabled");
  }
  if (!ONLYOFFICE_URL) {
    throw new Error("onlyoffice_url_not_configured");
  }

  const {
    fileId,
    docId,
    version,
    workspaceId,
    fileName,
    fileType,
    downloadUrl,
    userId = "blitz-user",
    userName = "User",
    mode = "edit",
  } = params;

  // Sprint 12.6 (D1.1) — versioned cache key. OnlyOffice caches
  // its converted output keyed by `key`. Pre-12.6 we appended
  // random bytes per request, which guaranteed DS treated every
  // re-open as a fresh document and re-ran the full DOCX→HTML
  // conversion (10–30s perceived load). Now the key is
  // `${fileId}_v${version}`, stable across re-opens of an
  // unchanged doc, so DS's cache hits and the editor mounts in
  // sub-second. Save-callback / rename bump version → fresh key
  // → cache invalidates exactly when content/title changes.
  //
  // Falls back to the pre-12.6 random-suffix behavior when the
  // caller didn't supply a version — kept so unit tests and any
  // legacy spawner that hasn't been updated still get a unique
  // (if cacheless) key.
  const key =
    typeof version === "number"
      ? `${fileId}_v${version}`
      : `${fileId}_${crypto.randomBytes(8).toString("hex")}`;
  const documentType = FILE_TYPE_MAP[fileType.toLowerCase()] || "word";
  // The Document Server fetches this URL server-to-server with no
  // user auth. We attach a short-lived HMAC-signed token scoped to
  // exactly this (workspace, file) so the public download endpoint
  // can verify intent. Also cache-bust so OnlyOffice doesn't reuse
  // a stale copy after a save round-trip.
  const downloadToken = generateDownloadToken(workspaceId, fileId);
  const separator = downloadUrl.includes("?") ? "&" : "?";
  const signedUrl = `${downloadUrl}${separator}token=${downloadToken}&t=${Date.now()}`;

  const config: Record<string, unknown> = {
    document: {
      fileType,
      key,
      title: fileName,
      url: signedUrl,
      permissions: {
        download: true,
        print: true,
        edit: mode === "edit",
      },
    },
    documentType,
    editorConfig: {
      // Sprint 12.5h: prefer the documents-shaped callback URL
      // when the route handler supplied a docId. Falls back to the
      // legacy /files/:fileId/onlyoffice-save path when not — the
      // documents route still serves both shapes during the cutover.
      callbackUrl: docId
        ? `${CALLBACK_BASE}/workspaces/${workspaceId}/documents/${docId}/onlyoffice-save`
        : `${CALLBACK_BASE}/workspaces/${workspaceId}/files/${fileId}/onlyoffice-save`,
      mode,
      user: {
        id: userId,
        name: userName,
      },
      customization: {
        forcesave: true,
        autosave: true,
        compactHeader: true,
        about: false,
        feedback: false,
        goback: false,
        // TR-7: presentations open fitted to the panel (-1 = fit to page); Word and Excel open at 100%. Applied once at
        // open, so a zoom the analyst sets holds while the document stays open. Set here, not in the browser, because
        // this object is what the JWT signs.
        zoom: documentType === "slide" ? -1 : 100,
        // Plugins UI must be enabled for the Blitz bridge to autostart.
        // With buttons:[] + size:[0,0] in the plugin manifest the plugin
        // is invisible; the panel only hosts the hidden iframe.
        plugins: true,
      },
      plugins: {
        // Autostart the Blitz bridge plugin on editor open so Moe
        // can immediately send commands without the user having to
        // activate anything. isVisual=false in the plugin manifest
        // keeps it invisible; it just opens a postMessage channel
        // back to the Blitz page window.
        autostart: [BLITZ_PLUGIN_GUID],
        // Moe is our assistant: hide OnlyOffice's built-in AI plugin (Chatbot / Summarization / Translation), DS 9.4.0.1.
        disable: ["asc.{9DC93CDB-B576-4F0C-B55E-FCC9C48DD007}"],
        pluginsData: [`${PLUGIN_BASE}/onlyoffice-plugin/blitz/config.json`],
      },
    },
    // width / height managed by the iframe container on the client
  };

  // Sign the entire config object if a secret is configured (required
  // in production; optional in local dev without JWT enforcement).
  if (ONLYOFFICE_JWT_SECRET) {
    config.token = signJwt(config, ONLYOFFICE_JWT_SECRET);
  }

  return {
    documentServerUrl: ONLYOFFICE_URL,
    config,
  };
}

/**
 * Verify a JWT attached to an incoming OnlyOffice save callback.
 * Returns the parsed payload on success, throws on any failure.
 * When ONLYOFFICE_JWT_SECRET is unset, returns null (skip verification
 * — only acceptable in local dev).
 */
export function verifyOnlyOfficeJwt(token: string): Record<string, unknown> | null {
  if (!ONLYOFFICE_JWT_SECRET) return null;
  const [headerB64, bodyB64, sig] = token.split(".");
  if (!headerB64 || !bodyB64 || !sig) {
    throw new Error("onlyoffice_jwt_malformed");
  }
  const expected = crypto
    .createHmac("sha256", ONLYOFFICE_JWT_SECRET)
    .update(`${headerB64}.${bodyB64}`)
    .digest("base64url");
  if (!timingSafeEqualStr(expected, sig)) {
    throw new Error("onlyoffice_jwt_signature_mismatch");
  }
  return JSON.parse(Buffer.from(bodyB64, "base64url").toString("utf8")) as Record<string, unknown>;
}

/**
 * Pull the OnlyOffice document key out of a VERIFIED save-callback
 * payload, so the caller can check the token was minted for the
 * document it is being presented against.
 *
 * Two payload shapes reach `/onlyoffice-save`, and both must be
 * covered or the check is bypassable:
 *
 *   1. The Document Server's own callback payload, which DS signs with
 *      the shared secret and puts `key` at the TOP level.
 *   2. A REPLAYED editor-config token. `buildEditorConfig` signs the
 *      entire config object with that same secret and the API hands it
 *      to the BROWSER, so every user who can open any document holds a
 *      validly-signed token. There the key lives at `document.key`.
 *
 * Returns null when neither shape carries a usable key — callers must
 * treat that as a mismatch, not as "skip the check".
 */
export function extractOnlyOfficeDocumentKey(payload: Record<string, unknown>): string | null {
  const topLevel = payload.key;
  if (typeof topLevel === "string" && topLevel.length > 0) return topLevel;

  const document = payload.document;
  if (document !== null && typeof document === "object") {
    const nested = (document as Record<string, unknown>).key;
    if (typeof nested === "string" && nested.length > 0) return nested;
  }
  return null;
}

/**
 * True when `key` was minted for `fileId`. `buildEditorConfig` builds
 * keys as `${fileId}_v${version}` (version supplied) or
 * `${fileId}_${random}` (legacy fallback), so the fileId is always the
 * prefix up to the first underscore-separated suffix.
 *
 * Deliberately a prefix test on `${fileId}_` and not `startsWith(fileId)`:
 * a bare `startsWith` would let a key for file `abc123` satisfy a check
 * against file `abc` if ids were ever non-uniform in length.
 */
export function onlyOfficeKeyMatchesFile(key: string, fileId: string): boolean {
  if (fileId.length === 0) return false;
  return key === fileId || key.startsWith(`${fileId}_`);
}

/**
 * The version an editing session opened the file at: `n` of a `${fileId}_v${n}` key (buildEditorConfig). A session
 * keeps its key while its own saves move `documents.version` on, so this is the copy it started from. Null for any other
 * shape (the legacy random suffix, another file's key).
 */
export function onlyOfficeKeyVersion(key: string, fileId: string): number | null {
  if (!fileId || !key.startsWith(`${fileId}_v`)) return null;
  const rest = key.slice(fileId.length + 2);
  return /^\d{1,9}$/.test(rest) ? Number(rest) : null;
}

/**
 * True when an editing session opened the file before Moe's last change to it landed (walk 5 Nov b): its key's version
 * is below `replacedVersion` (documents.replaced_version), or its key carries no version to tell. Such a session holds
 * the copy from before the change, so its saves must never become the file. A file Moe never changed: never.
 */
export function staleAfterReplace(
  doc: { fileId: string | null; replacedVersion?: number | null },
  key: string | null
): boolean {
  if (doc.replacedVersion === null || doc.replacedVersion === undefined) return false;
  const opened = key && doc.fileId ? onlyOfficeKeyVersion(key, doc.fileId) : null;
  return opened === null || opened < doc.replacedVersion;
}

/**
 * Short-lived signed token the backend attaches to the downloadUrl it
 * hands OnlyOffice. The Document Server fetches the file body server-
 * to-server and can't carry our user auth token, so we hand it this
 * narrowly-scoped JWT instead. The matching `/onlyoffice-download`
 * route verifies signature + expiry + scope before streaming bytes.
 *
 * Scope is intentionally tiny: only the given (workspaceId, fileId)
 * can be fetched, and only for the TTL window (default 1h, which
 * matches OnlyOffice's editing-session expectation).
 */
export interface DownloadTokenPayload {
  workspaceId: string;
  fileId: string;
  /** "oo-dl" to namespace and prevent confusion with save-callback JWTs. */
  purpose: "oo-dl";
  /** Unix seconds. */
  exp: number;
}

export function generateDownloadToken(
  workspaceId: string,
  fileId: string,
  ttlSeconds = 3600
): string {
  if (!ONLYOFFICE_JWT_SECRET) {
    throw new Error("onlyoffice_jwt_secret_missing");
  }
  const payload: DownloadTokenPayload = {
    workspaceId,
    fileId,
    purpose: "oo-dl",
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  return signJwt(payload as unknown as Record<string, unknown>, ONLYOFFICE_JWT_SECRET);
}

/**
 * Verify a download token produced by generateDownloadToken. Returns
 * the parsed payload if everything checks out (signature, expiry,
 * scope matches the requested path). Throws otherwise.
 */
export function verifyDownloadToken(
  token: string,
  expectedWorkspaceId: string,
  expectedFileId: string
): DownloadTokenPayload {
  if (!ONLYOFFICE_JWT_SECRET) {
    throw new Error("onlyoffice_jwt_secret_missing");
  }
  const [headerB64, bodyB64, sig] = token.split(".");
  if (!headerB64 || !bodyB64 || !sig) {
    throw new Error("download_token_malformed");
  }
  const expected = crypto
    .createHmac("sha256", ONLYOFFICE_JWT_SECRET)
    .update(`${headerB64}.${bodyB64}`)
    .digest("base64url");
  if (!timingSafeEqualStr(expected, sig)) {
    throw new Error("download_token_signature_mismatch");
  }
  const payload = JSON.parse(
    Buffer.from(bodyB64, "base64url").toString("utf8")
  ) as Partial<DownloadTokenPayload>;
  if (payload.purpose !== "oo-dl") {
    throw new Error("download_token_wrong_purpose");
  }
  if (payload.workspaceId !== expectedWorkspaceId || payload.fileId !== expectedFileId) {
    throw new Error("download_token_scope_mismatch");
  }
  if (typeof payload.exp !== "number" || payload.exp < Math.floor(Date.now() / 1000)) {
    throw new Error("download_token_expired");
  }
  return payload as DownloadTokenPayload;
}
