/**
 * Constant-time comparison for secrets — HMAC digests, bearer tokens,
 * shared internal tokens.
 *
 * A plain `!==` on a secret returns as soon as it hits the first
 * differing byte, so response time leaks how long a correct prefix an
 * attacker has guessed. That turns an offline brute force into an
 * online one against a live endpoint.
 *
 * `crypto.timingSafeEqual` THROWS when the two buffers differ in
 * length, so the length guard has to come first. That guard is itself a
 * length oracle, which is why callers must treat a length mismatch as a
 * plain "not equal" — never surface it as its own error.
 *
 * Same equal-length buffer pattern already used by
 * `lib/payments/razorpay.ts` for Razorpay webhook signatures; extracted
 * here so the other secret compares in the API stop hand-rolling it.
 */
import crypto from "node:crypto";

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
