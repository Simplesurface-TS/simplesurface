/**
 * How long a 429 asks the client to wait, in ms: the Retry-After header (seconds, or an HTTP date), else the rate
 * limiter's own words in the body ("Rate limit exceeded, retry in 37 seconds"). Null when neither says.
 */
export function retryAfterMsOf(header: string | null, body: unknown): number | null {
  if (header) {
    const s = Number(header);
    if (Number.isFinite(s) && s >= 0) return Math.round(s * 1000);
    const at = Date.parse(header);
    if (Number.isFinite(at)) return Math.max(0, at - Date.now());
  }
  const message = (body as { message?: unknown } | null)?.message;
  if (typeof message === "string") {
    const m = message.match(/retry in (\d+(?:\.\d+)?)\s*(ms|millisecond|second|minute)/i);
    if (m) {
      const n = Number(m[1]);
      const unit = m[2]!.toLowerCase();
      const per = unit === "minute" ? 60_000 : unit === "second" ? 1000 : 1;
      return Math.round(n * per);
    }
  }
  return null;
}
