/**
 * Moe Studio v1 — BYOK envelope encryption (Phase B4).
 *
 * AES-256-GCM round-trip for the small JSON payloads we persist into
 * `user_api_keys.encrypted_key`. The plaintext is whatever the user
 * sent in the POST body (`{ apiKey }` for string-key providers,
 * `{ serviceAccount: {...} }` for Gemini-Vertex) serialized to JSON.
 *
 * # Why GCM, why 32-byte key
 *
 * AES-256-GCM gives us authenticated encryption in a single primitive
 * — the auth tag we store alongside `iv` + `ciphertext` lets us
 * detect any tamper on the JSONB blob before we ever return decrypted
 * bytes to the caller. 32 bytes is the AES-256 key size; the master
 * key is read from `MOE_STUDIO_DEK_MASTER_KEY` either as 64-char hex
 * or as a base64-encoded blob (the resolver picks based on length).
 *
 * # v1 vs v1.5 — per-tenant DEK
 *
 * v1 uses a single server-side Master Key (MK) to encrypt EVERY
 * user's `encryptedKey` blob directly. This is the minimum-viable
 * shape: rotate MK → all rows must be re-encrypted, but there's
 * exactly one rotation drill instead of N-per-user.
 *
 * The v1.5 evolution (mentioned in the build plan §3 B4) is envelope
 * encryption with a per-tenant DEK: MK encrypts a user-scoped DEK
 * stored alongside the user's keys, and the DEK does the per-row
 * crypt. That lets us rotate MK without touching the row payloads,
 * and lets us shred a single user's keys by destroying their DEK
 * without a column-level update. We defer this to v1.5 to keep B4
 * a one-PR ship; the wire shape (`{ v: 1, iv, tag, ciphertext }`)
 * is forward-compatible since `v` is the version discriminator.
 *
 * # Wire shape
 *
 * The JSONB column stores `{ v: 1, iv, tag, ciphertext }` — all three
 * binary fields are base64. JSONB (not bytea) is intentional: the B1
 * schema accommodates both v1 single-MK and v1.5 envelope-DEK shapes
 * by keeping the column structured.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
/** AES-256 key length in bytes. */
const KEY_LEN = 32;
/** Standard 96-bit IV size for GCM. */
const IV_LEN = 12;
/** GCM auth-tag size in bytes (128-bit, matches Node's default). */
const TAG_LEN = 16;

/**
 * Wire shape stored in `user_api_keys.encrypted_key` (JSONB).
 *
 * `v` is a version discriminator so v1.5's per-tenant DEK envelope
 * can land alongside v1 single-MK rows without a destructive
 * migration. Today only `v: 1` is read/written.
 */
export interface EncryptedKeyBlob {
  v: 1;
  /** Base64-encoded 96-bit IV (random per encryption). */
  iv: string;
  /** Base64-encoded GCM auth tag (128-bit). */
  tag: string;
  /** Base64-encoded ciphertext. */
  ciphertext: string;
}

/**
 * Resolve the master key from env. Throws with a precise message at
 * the FIRST encrypt/decrypt call rather than at module load — that
 * way the rest of the API process boots even if BYOK is misconfigured,
 * and the failure surface is the BYOK route returning 500 (which the
 * Settings UI can render) instead of the whole API crash-looping.
 *
 * Accepts either:
 *   - 64-char hex string (length === 64), OR
 *   - base64 string (length !== 64) — must decode to exactly 32 bytes.
 *
 * Anything else throws.
 */
function getMasterKey(): Buffer {
  // Sprint 17.x — trim whitespace. Secret Manager preserves whatever
  // bytes were piped in; on Windows / Git Bash, `openssl rand -hex 32`
  // emits the 64 hex chars plus CRLF, and a `tr -d '\n'` strip
  // (Linux line-ending instinct) leaves the trailing CR. The
  // resulting 65-byte env var fails the length === 64 hex-detect
  // gate, falls into base64 decode, and yields a wrong-length
  // buffer that trips KEY_LEN. The boot guard then refuses to
  // start in production — exactly as designed for a misconfigured
  // deploy, but the misconfiguration is a trivial whitespace one.
  // Trimming here closes that wire entirely; secret material never
  // contains meaningful leading/trailing whitespace.
  const raw = process.env.MOE_STUDIO_DEK_MASTER_KEY?.trim();
  if (!raw) {
    throw new Error("MOE_STUDIO_DEK_MASTER_KEY env var not set — BYOK encryption is unavailable");
  }
  const buf = Buffer.from(raw, raw.length === 64 ? "hex" : "base64");
  if (buf.length !== KEY_LEN) {
    throw new Error(
      `MOE_STUDIO_DEK_MASTER_KEY must decode to ${KEY_LEN} bytes (got ${buf.length})`
    );
  }
  return buf;
}

/**
 * Non-throwing health check for the BYOK master key env var.
 *
 * Used by:
 *   - server.ts boot — log a loud warning if the var is misconfigured
 *     without crashing the process. Other routes still work; the BYOK
 *     POST route's try/catch surfaces a structured 503 instead of a 500.
 *   - any future readiness probe that wants to gate on BYOK availability.
 *
 * Returns a structured result so callers can pick their own log
 * shape and (optionally) the user-facing copy. Never throws.
 *
 * `reason` discriminants:
 *   - "missing"         — env var is unset or empty
 *   - "invalid_encoding" — Buffer.from() returned an empty buffer for
 *                          a non-empty input (e.g. raw value is the
 *                          literal string "undefined" or whitespace)
 *   - "invalid_length"   — decoded to a buffer of the wrong size
 */
export function validateMasterKey():
  | { ok: true }
  | { ok: false; reason: "missing" | "invalid_length" | "invalid_encoding" } {
  // Sprint 17.x — same .trim() defence-in-depth as getMasterKey().
  // The boot guard reads validateMasterKey()'s result, so a stray
  // \r or \n in the env var must not flip ok:true → ok:false here
  // either; otherwise the prod boot-throw promoted in this same
  // sprint would refuse to start despite the operator having
  // provisioned a valid-shaped key.
  const raw = process.env.MOE_STUDIO_DEK_MASTER_KEY?.trim();
  if (!raw) return { ok: false, reason: "missing" };
  let buf: Buffer;
  try {
    buf = Buffer.from(raw, raw.length === 64 ? "hex" : "base64");
  } catch {
    return { ok: false, reason: "invalid_encoding" };
  }
  // Buffer.from() with an undecodable input silently yields an empty
  // buffer — treat that as an encoding fault rather than a length one.
  if (buf.length === 0) return { ok: false, reason: "invalid_encoding" };
  if (buf.length !== KEY_LEN) return { ok: false, reason: "invalid_length" };
  return { ok: true };
}

/**
 * Encrypt a plaintext string into the v1 envelope shape.
 *
 * Callers should JSON-stringify the structured key payload before
 * calling — i.e. for an Anthropic key the plaintext is
 * `JSON.stringify({ apiKey: "sk-..." })`, and for Gemini it's
 * `JSON.stringify({ serviceAccount: { project_id, ... } })`.
 *
 * A fresh random IV is generated every call (mandatory for GCM —
 * IV reuse with the same key destroys confidentiality).
 */
export function encryptKey(plaintext: string): EncryptedKeyBlob {
  const key = getMasterKey();
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: enc.toString("base64"),
  };
}

/**
 * Decrypt a v1 envelope back to the original plaintext string.
 *
 * Throws if:
 *   - the master key is wrong (different MK than encryption used) —
 *     surfaces as Node's "Unsupported state or unable to authenticate
 *     data" GCM error
 *   - the ciphertext / tag was tampered with — same error path
 *   - the blob has the wrong `v` — explicit error
 *   - the iv / tag / ciphertext fields are missing or non-string
 */
export function decryptKey(blob: EncryptedKeyBlob): string {
  if (blob.v !== 1) {
    throw new Error(`Unsupported encrypted-key version: ${blob.v}`);
  }
  if (
    typeof blob.iv !== "string" ||
    typeof blob.tag !== "string" ||
    typeof blob.ciphertext !== "string"
  ) {
    throw new Error("Malformed encrypted-key blob");
  }
  const key = getMasterKey();
  const iv = Buffer.from(blob.iv, "base64");
  const tag = Buffer.from(blob.tag, "base64");
  const ciphertext = Buffer.from(blob.ciphertext, "base64");
  if (iv.length !== IV_LEN) {
    throw new Error(`Encrypted-key IV must be ${IV_LEN} bytes (got ${iv.length})`);
  }
  if (tag.length !== TAG_LEN) {
    throw new Error(`Encrypted-key auth tag must be ${TAG_LEN} bytes (got ${tag.length})`);
  }
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
