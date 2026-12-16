/**
 * Phase 1 — the `TRUST_LABELING` feature flag for the Moe trust substrate.
 *
 * Gates the trust-substrate behaviours that change what reaches the user
 * (cite-only-retrieved enforcement; grounded/inferred labeling; url-liveness)
 * so the whole substrate ships DARK and is flipped on once — after the
 * provenance eval passes and a live-verify confirms it doesn't over-reject.
 *
 * Read at CALL time (not module load) so tests + a runtime flip take effect
 * without a re-import. Default OFF: an unset/any-other value means today's
 * behaviour is byte-for-byte unchanged.
 */
export function isTrustLabelingEnabled(): boolean {
  return process.env.TRUST_LABELING === "1";
}
