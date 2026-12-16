/**
 * byok-crypto.test.ts — Moe Studio B4.
 *
 * Covers the round-trip + the failure modes the route depends on:
 *
 *   - encrypt → decrypt yields back the original plaintext
 *   - missing master key → throws (route surfaces 500)
 *   - wrong-length master key → throws
 *   - tampered tag / ciphertext / iv → throws on decrypt
 *   - wrong `v` discriminator → throws
 *   - hex vs base64 master-key encoding both work
 *
 * The module reads MOE_STUDIO_DEK_MASTER_KEY at every call (not at
 * import time), so we toggle it per-test by mutating process.env and
 * restoring it in afterEach. No vi.resetModules() needed.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";

import {
  encryptKey,
  decryptKey,
  validateMasterKey,
  type EncryptedKeyBlob,
} from "../byok-crypto.js";

const ORIGINAL_ENV = process.env.MOE_STUDIO_DEK_MASTER_KEY;
const TEST_KEY_HEX = randomBytes(32).toString("hex");

describe("byok-crypto round-trip", () => {
  beforeEach(() => {
    process.env.MOE_STUDIO_DEK_MASTER_KEY = TEST_KEY_HEX;
  });

  afterEach(() => {
    if (ORIGINAL_ENV !== undefined) {
      process.env.MOE_STUDIO_DEK_MASTER_KEY = ORIGINAL_ENV;
    } else {
      delete process.env.MOE_STUDIO_DEK_MASTER_KEY;
    }
  });

  it("encrypts a string and decrypts back to the original", () => {
    const plaintext = JSON.stringify({ apiKey: "sk-ant-test-1234567890" });
    const blob = encryptKey(plaintext);
    expect(blob.v).toBe(1);
    expect(typeof blob.iv).toBe("string");
    expect(typeof blob.tag).toBe("string");
    expect(typeof blob.ciphertext).toBe("string");
    const decrypted = decryptKey(blob);
    expect(decrypted).toBe(plaintext);
  });

  it("produces different ciphertext for the same plaintext (random IV)", () => {
    const plaintext = "the-same-input-twice";
    const a = encryptKey(plaintext);
    const b = encryptKey(plaintext);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(a.iv).not.toBe(b.iv);
    // Both still decrypt cleanly.
    expect(decryptKey(a)).toBe(plaintext);
    expect(decryptKey(b)).toBe(plaintext);
  });

  it("round-trips a Gemini-shaped service-account JSON payload", () => {
    const payload = JSON.stringify({
      serviceAccount: {
        type: "service_account",
        project_id: "my-proj",
        private_key: "-----BEGIN PRIVATE KEY-----\nMIIEvQ...REDACTED...\n-----END PRIVATE KEY-----",
        client_email: "vertex@my-proj.iam.gserviceaccount.com",
      },
    });
    const blob = encryptKey(payload);
    expect(decryptKey(blob)).toBe(payload);
  });

  it("accepts a base64-encoded master key as well as hex", () => {
    // Switch the env var to a base64 encoding of the same key bytes.
    process.env.MOE_STUDIO_DEK_MASTER_KEY = Buffer.from(TEST_KEY_HEX, "hex").toString("base64");
    const plaintext = "via-base64-mk";
    const blob = encryptKey(plaintext);
    expect(decryptKey(blob)).toBe(plaintext);
  });
});

describe("byok-crypto error paths", () => {
  afterEach(() => {
    if (ORIGINAL_ENV !== undefined) {
      process.env.MOE_STUDIO_DEK_MASTER_KEY = ORIGINAL_ENV;
    } else {
      delete process.env.MOE_STUDIO_DEK_MASTER_KEY;
    }
  });

  it("throws when MOE_STUDIO_DEK_MASTER_KEY is unset", () => {
    delete process.env.MOE_STUDIO_DEK_MASTER_KEY;
    expect(() => encryptKey("hello")).toThrow(/MOE_STUDIO_DEK_MASTER_KEY/);
  });

  it("throws when master key is the wrong length", () => {
    // 16 bytes of hex (32 chars) → wrong length for AES-256.
    process.env.MOE_STUDIO_DEK_MASTER_KEY = randomBytes(16).toString("hex");
    expect(() => encryptKey("hello")).toThrow(/32 bytes/);
  });

  it("throws on decrypt when the auth tag is tampered with", () => {
    process.env.MOE_STUDIO_DEK_MASTER_KEY = TEST_KEY_HEX;
    const plaintext = "secret-payload";
    const blob = encryptKey(plaintext);
    // Flip a byte of the tag.
    const tagBuf = Buffer.from(blob.tag, "base64");
    tagBuf[0] = tagBuf[0]! ^ 0xff;
    const tampered: EncryptedKeyBlob = { ...blob, tag: tagBuf.toString("base64") };
    expect(() => decryptKey(tampered)).toThrow();
  });

  it("throws on decrypt when the ciphertext is tampered with", () => {
    process.env.MOE_STUDIO_DEK_MASTER_KEY = TEST_KEY_HEX;
    const blob = encryptKey("secret-payload");
    const ctBuf = Buffer.from(blob.ciphertext, "base64");
    ctBuf[0] = ctBuf[0]! ^ 0xff;
    const tampered: EncryptedKeyBlob = { ...blob, ciphertext: ctBuf.toString("base64") };
    expect(() => decryptKey(tampered)).toThrow();
  });

  it("throws on decrypt when the blob version is unsupported", () => {
    process.env.MOE_STUDIO_DEK_MASTER_KEY = TEST_KEY_HEX;
    const blob = encryptKey("secret");
    // Cast through unknown — `v` is typed as the literal 1; we're
    // testing the runtime guard against a future bad write.
    const wrongV = { ...blob, v: 2 } as unknown as EncryptedKeyBlob;
    expect(() => decryptKey(wrongV)).toThrow(/version/i);
  });

  it("throws when the master key changes between encrypt and decrypt", () => {
    process.env.MOE_STUDIO_DEK_MASTER_KEY = TEST_KEY_HEX;
    const blob = encryptKey("important");
    // Rotate the MK and try to decrypt with the new one — should fail
    // GCM auth instead of returning the original bytes.
    process.env.MOE_STUDIO_DEK_MASTER_KEY = randomBytes(32).toString("hex");
    expect(() => decryptKey(blob)).toThrow();
  });
});

/* ── validateMasterKey (Sprint 39 Issue #7 follow-up) ─────────── */

describe("validateMasterKey", () => {
  afterEach(() => {
    if (ORIGINAL_ENV !== undefined) {
      process.env.MOE_STUDIO_DEK_MASTER_KEY = ORIGINAL_ENV;
    } else {
      delete process.env.MOE_STUDIO_DEK_MASTER_KEY;
    }
  });

  it("returns ok=true when env is a 32-byte hex string", () => {
    process.env.MOE_STUDIO_DEK_MASTER_KEY = randomBytes(32).toString("hex");
    expect(validateMasterKey()).toEqual({ ok: true });
  });

  it("returns ok=true when env is a base64-encoded 32-byte key", () => {
    process.env.MOE_STUDIO_DEK_MASTER_KEY = randomBytes(32).toString("base64");
    expect(validateMasterKey()).toEqual({ ok: true });
  });

  it('returns reason="missing" when env is unset', () => {
    delete process.env.MOE_STUDIO_DEK_MASTER_KEY;
    expect(validateMasterKey()).toEqual({ ok: false, reason: "missing" });
  });

  it('returns reason="missing" when env is empty string', () => {
    process.env.MOE_STUDIO_DEK_MASTER_KEY = "";
    expect(validateMasterKey()).toEqual({ ok: false, reason: "missing" });
  });

  it('returns reason="invalid_length" when env is too short', () => {
    // 16 bytes (32 hex chars) → wrong length for AES-256.
    process.env.MOE_STUDIO_DEK_MASTER_KEY = randomBytes(16).toString("hex");
    const result = validateMasterKey();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("invalid_length");
    }
  });

  it("never throws even when env is garbage", () => {
    process.env.MOE_STUDIO_DEK_MASTER_KEY = "@@@not-valid-anything@@@";
    // Buffer.from(garbage, 'base64') silently drops invalid chars; the
    // contract is just "doesn't throw" — exact discriminant depends on
    // how much survives the decode.
    expect(() => validateMasterKey()).not.toThrow();
    const result = validateMasterKey();
    expect(result.ok).toBe(false);
  });
});

/* ── Sprint 17.x — env var whitespace tolerance ───────────────── */
//
// Failure mode we're closing: `openssl rand -hex 32` on Windows/Git
// Bash emits the 64 hex chars plus CRLF. A naive `tr -d '\n'` strip
// (Linux line-ending instinct) leaves a trailing `\r`. The 65-byte
// env var falls out of the `raw.length === 64` hex-detect gate, gets
// base64-decoded into a wrong-length buffer, and trips KEY_LEN.
// Under the boot-throw promotion that ships in this same sprint, the
// API refuses to start in production. These tests pin down that
// trimming whitespace at the read site closes that wire — both
// validateMasterKey and the encrypt/decrypt path (which uses
// getMasterKey under the hood) must tolerate it.

describe("byok-crypto — env var whitespace tolerance (Sprint 17.x)", () => {
  afterEach(() => {
    if (ORIGINAL_ENV !== undefined) {
      process.env.MOE_STUDIO_DEK_MASTER_KEY = ORIGINAL_ENV;
    } else {
      delete process.env.MOE_STUDIO_DEK_MASTER_KEY;
    }
  });

  it("validateMasterKey tolerates trailing LF", () => {
    process.env.MOE_STUDIO_DEK_MASTER_KEY = randomBytes(32).toString("hex") + "\n";
    expect(validateMasterKey()).toEqual({ ok: true });
  });

  it("validateMasterKey tolerates trailing CRLF (Windows line ending)", () => {
    process.env.MOE_STUDIO_DEK_MASTER_KEY = randomBytes(32).toString("hex") + "\r\n";
    expect(validateMasterKey()).toEqual({ ok: true });
  });

  it("validateMasterKey tolerates trailing CR alone (the actual production failure)", () => {
    // This is exactly the byte shape that broke the first staging
    // deploy of PR #267: `tr -d '\n'` on CRLF leaves the \r.
    process.env.MOE_STUDIO_DEK_MASTER_KEY = randomBytes(32).toString("hex") + "\r";
    expect(validateMasterKey()).toEqual({ ok: true });
  });

  it("validateMasterKey tolerates leading + trailing whitespace", () => {
    process.env.MOE_STUDIO_DEK_MASTER_KEY = "  \t" + randomBytes(32).toString("hex") + " \r\n";
    expect(validateMasterKey()).toEqual({ ok: true });
  });

  it('validateMasterKey reports "missing" for whitespace-only env', () => {
    process.env.MOE_STUDIO_DEK_MASTER_KEY = "   \r\n\t  ";
    // Trim collapses to empty; treated identically to unset/empty.
    expect(validateMasterKey()).toEqual({ ok: false, reason: "missing" });
  });

  it("encrypt → decrypt round-trips cleanly when env has trailing CRLF", () => {
    const keyHex = randomBytes(32).toString("hex");
    process.env.MOE_STUDIO_DEK_MASTER_KEY = keyHex + "\r\n";
    const plaintext = JSON.stringify({ apiKey: "sk-ant-test-windows-line-ending" });
    const blob = encryptKey(plaintext);
    expect(decryptKey(blob)).toBe(plaintext);
  });
});
