/**
 * One URL key for "is this the same source?" — shared by Moe's evidence
 * store (apps/api moe-next/evidence.ts) and simple.docs' Sources merge
 * (packages/simpledoc sources.ts), so a source cited in chat and the
 * same source already listed in a document get the same number.
 *
 * The query string is kept (report?id=1 and report?id=2 are different
 * pages, sorted so parameter order does not matter); only the fragment
 * and tracking parameters are dropped. Scheme and a leading "www." are
 * dropped; the path is lower-cased; a trailing "/" is dropped.
 */
const TRACKING_PARAM = /^(utm_[a-z]+|fbclid|gclid|mc_cid|mc_eid|ref)$/i;

export const normUrl = (u: string): string => {
  const [base = "", query = ""] = u.replace(/#.*$/, "").split("?", 2);
  const kept = query
    .split("&")
    .filter((p) => p && !TRACKING_PARAM.test(p.split("=")[0] ?? ""))
    .sort()
    .join("&");
  const path = base
    .replace(/^https?:\/\/(www\.)?/, "")
    .replace(/\/$/, "")
    .toLowerCase();
  return kept ? `${path}?${kept}` : path;
};
