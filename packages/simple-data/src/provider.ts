/**
 * Centralizing these — rather than the literal strings scattered across
 * every provider-specific call site — is what makes it obvious a change to
 * one provider's write path needs revisiting for the other, instead of a
 * resync silently writing the wrong default.
 */
export const WORLD_BANK_PROVIDER_ID = "world-bank";
/** Gate 2 (2026-08-21): the second provider this seam was built for. */
export const FRED_PROVIDER_ID = "fred";
