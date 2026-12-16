/**
 * Where a Library reader came from, as the funnel counts it: a search engine, an AI assistant, nowhere (typed, a
 * bookmark, an app that sends no referrer), or anywhere else. Worked out here from what the page saw (the referrer's
 * address and the page's own utm_source), never from the reader's address or anything that identifies them.
 *
 * AI assistants first: several sit on a search engine's domain (gemini.google.com, copilot.microsoft.com, bing's
 * chat) and ChatGPT marks its links `utm_source=chatgpt.com` even when the browser sends no referrer.
 */
import type { ReferrerClass } from "../../db/schema.js";

const AI_HOSTS = [
  "chatgpt.com",
  "chat.openai.com",
  "openai.com",
  "perplexity.ai",
  "claude.ai",
  "gemini.google.com",
  "bard.google.com",
  "copilot.microsoft.com",
  "you.com",
  "phind.com",
  "poe.com",
  "chat.deepseek.com",
  "deepseek.com",
  "grok.com",
  "meta.ai",
  "chat.mistral.ai",
];

const AI_UTM =
  /^(chatgpt(\.com)?|openai|perplexity(\.ai)?|claude(\.ai)?|gemini|copilot|you\.com|phind|deepseek|grok)$/i;

/** A search engine's host: its name as a label (google.co.in, www.bing.com, duckduckgo.com, search.brave.com …). */
const SEARCH_HOST =
  /(^|\.)(google|bing|duckduckgo|yahoo|yandex|baidu|ecosia|naver|seznam|qwant|startpage|sogou)\.[a-z.]+$|(^|\.)search\.brave\.com$|(^|\.)kagi\.com$/i;

const onHost = (host: string, list: readonly string[]) =>
  list.some((h) => host === h || host.endsWith(`.${h}`));

export function classifyReferrer(input: {
  referrer?: string | null;
  utmSource?: string | null;
  /** The site's own host: a referrer from it (moving between its pages) is "direct". */
  ownHost?: string | null;
}): ReferrerClass {
  const utm = (input.utmSource ?? "").trim();
  if (utm && (AI_UTM.test(utm) || onHost(utm.toLowerCase(), AI_HOSTS))) return "ai";
  let host = "";
  try {
    host = input.referrer ? new URL(input.referrer).hostname.toLowerCase() : "";
  } catch {
    host = "";
  }
  if (!host) return "direct";
  if (onHost(host, AI_HOSTS)) return "ai";
  if (SEARCH_HOST.test(host)) return "search";
  const own = (input.ownHost ?? "").toLowerCase().replace(/^www\./, "");
  if (own && (host === own || host.endsWith(`.${own}`))) return "direct";
  return "other";
}
