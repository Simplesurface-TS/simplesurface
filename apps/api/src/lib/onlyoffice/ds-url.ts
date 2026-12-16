/**
 * Shared SSRF guard for URLs handed to us by OnlyOffice Document Server.
 *
 * Two endpoints fetch a URL that DS supplies: the save callback
 * (`/onlyoffice-save`, server-to-server) and the Save-Copy-as relay
 * (`/onlyoffice-saveas`, browser-initiated). Both hand a URL straight to
 * `fetch()`, so both need the same three checks:
 *
 *   1. parseable URL
 *   2. host === the configured ONLYOFFICE_URL host
 *   3. https in production
 *
 * Factored out rather than copied so the two call sites cannot drift —
 * a weaker check on either one turns our API into an SSRF relay, and the
 * save callback's version was already the subject of a Sprint 17.x
 * hardening pass. Reason strings are the literal wire messages the
 * existing save-callback tests assert on; do not rename them.
 */

type DsUrlRejectionReason =
  | "malformed_download_url"
  | "disallowed_download_host"
  | "insecure_download_url";

type DsUrlCheck =
  | { ok: true; url: URL }
  | {
      ok: false;
      reason: DsUrlRejectionReason;
      /** Populated for the host mismatch, for the warn log. */
      host?: string;
      allowedHost?: string;
      /** Populated for the scheme rejection, for the warn log. */
      protocol?: string;
    };

/**
 * Validate a DS-supplied download URL.
 *
 * `ONLYOFFICE_URL` is read at call time (not module load) so tests can
 * flip it per case, matching how the save-callback suite already drives
 * the allowlist.
 */
export function validateDocumentServerUrl(raw: string): DsUrlCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "malformed_download_url" };
  }

  const allowedHost = (() => {
    try {
      return new URL(process.env.ONLYOFFICE_URL || "").host;
    } catch {
      return "";
    }
  })();

  // An unset/unparseable ONLYOFFICE_URL denies everything rather than
  // allowing everything — a missing env var must not open the relay.
  if (!allowedHost || url.host !== allowedHost) {
    return { ok: false, reason: "disallowed_download_host", host: url.host, allowedHost };
  }

  if (url.protocol !== "https:" && process.env.NODE_ENV === "production") {
    return { ok: false, reason: "insecure_download_url", protocol: url.protocol };
  }

  return { ok: true, url };
}
