/**
 * What search engines are told (23 Nov 2026): robots.txt per host, the sitemap's list, one canonical address per
 * public page, and the home page's structured data.
 */
import { resolveRobots } from "next/dist/build/webpack/loaders/metadata/resolve-route-data";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { connectionMock } = vi.hoisted(() => ({ connectionMock: vi.fn(async () => undefined) }));
vi.mock("next/server", async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  connection: connectionMock,
}));

import sitemap from "@/sitemap";
import * as sitemapModule from "@/sitemap";
import { LEGAL_DOCUMENTS } from "../legal";
import { publicDocs } from "../public-docs";
import {
  LINK_PREVIEW_BOTS,
  ROBOTS_DISALLOW,
  canonicalUrl,
  legalDate,
  publicPageMetadata,
  robotsFor,
  wwwRedirectTarget,
} from "../seo";
import {
  homeJsonLd,
  jsonLdScript,
  organizationJsonLd,
  softwareApplicationJsonLd,
} from "../structured-data";
import { PRE_SIGNIN_DESCRIPTION } from "../pre-signin-metadata";

describe("robots.txt", () => {
  it("on the apex: public pages open, the app, API, share links and sign-in pages closed, sitemap named", () => {
    const robots = robotsFor("simplesurface.ai");
    expect(robots.sitemap).toBe("https://simplesurface.ai/sitemap.xml");
    const rules = Array.isArray(robots.rules) ? robots.rules : [robots.rules];
    expect(rules).toHaveLength(1 + LINK_PREVIEW_BOTS.length);
    expect(rules[0]!.userAgent).toBe("*");
    expect(rules[0]!.allow).toBe("/");
    const closed = rules[0]!.disallow as string[];
    for (const path of [
      "/dashboard",
      "/workspace",
      "/admin",
      "/api/",
      "/r/",
      "/sign-in",
      "/sign-up",
    ])
      expect(closed, path).toContain(path);
    // Nothing public is closed.
    for (const open of [
      "/",
      "/pricing",
      "/docs",
      "/docs/asking-moe",
      "/legal/privacy",
      "/legal/terms",
      "/library",
      "/library/uk-housing-rents",
    ])
      expect(
        closed.some((d) => open === d || open.startsWith(d.endsWith("/") ? d : `${d}/`)),
        open
      ).toBe(false);
    expect(closed).toEqual([...ROBOTS_DISALLOW]);
  });

  it.each([
    "app.simplesurface.ai",
    "www.simplesurface.ai",
    "blitz-v3-web-staging-123456789012.asia-south1.run.app",
    "local.simplesurface.ai",
    "localhost",
    null,
  ])("on %s: everything closed but share links for link-preview bots, no sitemap", (host) => {
    const robots = robotsFor(host);
    expect(robots.rules).toEqual([
      { userAgent: "*", disallow: "/" },
      ...LINK_PREVIEW_BOTS.map((userAgent) => ({ userAgent, allow: "/r/", disallow: "/" })),
    ]);
    expect(robots.sitemap).toBeUndefined();
  });

  it("names every link-preview bot LinkedIn, X, Facebook, WhatsApp, Slack, Discord, Telegram and iMessage use", () => {
    expect([...LINK_PREVIEW_BOTS]).toEqual([
      "LinkedInBot",
      "Twitterbot",
      "facebookexternalhit",
      "Facebot",
      "WhatsApp",
      "Slackbot-LinkExpanding",
      "Slackbot",
      "Discordbot",
      "TelegramBot",
      "Applebot",
      "redditbot",
    ]);
  });

  it("on the apex: link-preview bots keep the public rules, with share links open", () => {
    const all = robotsFor("simplesurface.ai").rules;
    const rules = Array.isArray(all) ? all : [all];
    for (const bot of LINK_PREVIEW_BOTS) {
      const group = rules.filter((r) => r.userAgent === bot);
      expect(group, bot).toHaveLength(1);
      expect(group[0]!.allow).toEqual(["/", "/r/"]);
      expect(group[0]!.disallow).toEqual(ROBOTS_DISALLOW.filter((p) => p !== "/r/"));
      expect(group[0]!.disallow, bot).not.toContain("/r/");
      expect(group[0]!.disallow, bot).toContain("/dashboard");
    }
  });

  // What a bot actually reads: the text Next writes for /robots.txt. Every bot gets a group of its own (one
  // User-Agent line, then its Allow and Disallow), because a bot obeys only the most specific group that names it.
  it.each(["app.simplesurface.ai", "staging.simplesurface.ai", "simplesurface.ai"])(
    "the robots.txt written for %s gives each link-preview bot its own group with share links allowed",
    (host) => {
      const text = resolveRobots(robotsFor(host));
      const groups = text
        .trim()
        .split(/\n\s*\n/)
        .map((g) => g.split("\n"));
      const star = groups.find((g) => g[0] === "User-Agent: *")!;
      expect(star).toContain("Disallow: /" + (host === "simplesurface.ai" ? "r/" : ""));
      expect(star).not.toContain("Allow: /r/");
      for (const bot of LINK_PREVIEW_BOTS) {
        const mine = groups.filter((g) => g.includes(`User-Agent: ${bot}`));
        expect(mine, bot).toHaveLength(1);
        const [group] = mine;
        expect(
          group!.filter((l) => l.startsWith("User-Agent:")),
          bot
        ).toEqual([`User-Agent: ${bot}`]);
        expect(group, bot).toContain("Allow: /r/");
        expect(group, bot).not.toContain("Disallow: /r/");
        if (host === "simplesurface.ai") {
          expect(group, bot).toContain("Allow: /");
          expect(group, bot).toContain("Disallow: /dashboard");
        } else {
          expect(group, bot).toContain("Disallow: /");
        }
      }
    }
  );
});

describe("sitemap.xml", () => {
  let entries: Awaited<ReturnType<typeof sitemap>> = [];
  let urls: string[] = [];
  beforeAll(async () => {
    // The Library's published publications, as the API lists them.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).endsWith("/public/library")
          ? new Response(
              JSON.stringify({
                publications: [
                  { slug: "uk-housing-rents", publishedAt: "2026-11-26T09:00:00.000Z", items: [] },
                ],
              }),
              { status: 200 }
            )
          : new Response("{}", { status: 404 })
      )
    );
    entries = await sitemap();
    urls = entries.map((e) => e.url);
  });
  afterAll(() => vi.unstubAllGlobals());

  it("lists home, pricing, the docs index, every docs page, the legal pages and the Library, on the apex", () => {
    expect(urls).toEqual([
      "https://simplesurface.ai/",
      "https://simplesurface.ai/pricing",
      "https://simplesurface.ai/docs",
      ...publicDocs().map((d) => `https://simplesurface.ai/docs/${d.slug}`),
      "https://simplesurface.ai/legal/terms",
      "https://simplesurface.ai/legal/privacy",
      "https://simplesurface.ai/library",
      "https://simplesurface.ai/library/uk-housing-rents",
    ]);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it("leaves out the retired blog, the app and anything on another host", () => {
    for (const url of urls) {
      expect(url.startsWith("https://simplesurface.ai/"), url).toBe(true);
      expect(url).not.toMatch(/\/(blog|help|dashboard|sign-in|sign-up|request-access|app-replica)/);
    }
  });

  it("gives every page a last-modified date", () => {
    for (const e of entries) {
      expect(e.lastModified, e.url).toBeInstanceOf(Date);
      expect(Number.isNaN((e.lastModified as Date).getTime()), e.url).toBe(false);
    }
    const privacy = entries.find((e) => e.url.endsWith("/legal/privacy"))!;
    expect((privacy.lastModified as Date).toISOString().slice(0, 10)).toBe(
      legalDate(LEGAL_DOCUMENTS.privacy.lastUpdated)!.toISOString().slice(0, 10)
    );
  });

  it("leaves the Library's publications out when the API can't be reached, and still lists the rest", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      })
    );
    const offline = (await sitemap()).map((e) => e.url);
    expect(offline).toContain("https://simplesurface.ai/library");
    expect(offline.filter((u) => u.startsWith("https://simplesurface.ai/library/"))).toEqual([]);
    expect(offline).toContain("https://simplesurface.ai/pricing");
  });

  it("is drawn when asked for, never at build: it waits for the request before reading the Library", async () => {
    // As /library (27 Nov): prerendered, a piece published after the deploy stayed out until the next build.
    const order: string[] = [];
    connectionMock.mockImplementationOnce(async () => {
      order.push("request");
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        order.push("read");
        return new Response(JSON.stringify({ publications: [] }), { status: 200 });
      })
    );
    await sitemap();
    expect(order).toEqual(["request", "read"]);
    expect("revalidate" in sitemapModule).toBe(false);
  });

  it("dates home and pricing by the build's stamp, not the request", async () => {
    vi.stubEnv("SITEMAP_BUILT_AT", "2026-11-27T08:00:00.000Z");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ publications: [] }), { status: 200 }))
    );
    const out = await sitemap();
    vi.unstubAllEnvs();
    for (const page of ["https://simplesurface.ai/", "https://simplesurface.ai/pricing"])
      expect((out.find((e) => e.url === page)!.lastModified as Date).toISOString(), page).toBe(
        "2026-11-27T08:00:00.000Z"
      );
  });

  it("reads a legal page's written date", () => {
    expect(legalDate("12 November 2026")!.toISOString()).toBe("2026-11-12T00:00:00.000Z");
    expect(legalDate("soon")).toBeUndefined();
  });
});

describe("one address per page", () => {
  it("redirects www to the same path and query on the apex, and nothing else", () => {
    expect(wwwRedirectTarget("www.simplesurface.ai", "/", "")).toBe("https://simplesurface.ai/");
    expect(
      wwwRedirectTarget("www.simplesurface.ai", "/docs/asking-moe", "?utm_source=ad&x=1")
    ).toBe("https://simplesurface.ai/docs/asking-moe?utm_source=ad&x=1");
    expect(wwwRedirectTarget("simplesurface.ai", "/pricing", "")).toBeNull();
    expect(wwwRedirectTarget("app.simplesurface.ai", "/pricing", "")).toBeNull();
    expect(wwwRedirectTarget(null, "/", "")).toBeNull();
  });

  it("names the apex as canonical and og:url, with the page's own title and description", () => {
    expect(canonicalUrl("/")).toBe("https://simplesurface.ai");
    const meta = publicPageMetadata({ title: "T", description: "D", path: "/pricing" });
    expect(meta.title).toBe("T");
    expect(meta.description).toBe("D");
    expect(meta.alternates?.canonical).toBe("https://simplesurface.ai/pricing");
    expect(meta.openGraph).toMatchObject({
      url: "https://simplesurface.ai/pricing",
      title: "T",
      description: "D",
    });
  });
});

describe("the home page's structured data", () => {
  const data = homeJsonLd(PRE_SIGNIN_DESCRIPTION);
  const organization = organizationJsonLd();
  const application = softwareApplicationJsonLd(PRE_SIGNIN_DESCRIPTION);

  it("is one schema.org graph: the organization and the application", () => {
    expect(data["@context"]).toBe("https://schema.org");
    expect(data["@graph"]).toEqual([organization, application]);
    expect(organization).toMatchObject({
      "@type": "Organization",
      name: "Simplesurface",
      url: "https://simplesurface.ai",
      logo: "https://simplesurface.ai/apple-icon",
    });
    expect(application).toMatchObject({
      "@type": "SoftwareApplication",
      name: "Simplesurface",
      url: "https://simplesurface.ai",
      description: PRE_SIGNIN_DESCRIPTION,
      publisher: { "@id": organization["@id"] },
    });
  });

  it("describes the offer as pay as you go with a starting balance, never as a price of 0", () => {
    const offer: Record<string, unknown> = application.offers;
    expect(offer).not.toHaveProperty("price");
    expect(offer.priceCurrency).toBe("USD");
    expect(offer.url).toBe("https://simplesurface.ai/pricing");
    expect(String(offer.description)).toMatch(/Pay as you go/);
    expect(String(offer.description)).toMatch(/Every new account starts with \$\d/);
    expect(JSON.stringify(data)).not.toMatch(/\b(free|credits?|verified|AI-powered|Moe)\b/i);
  });

  it("is safe inside a script tag", () => {
    const html = jsonLdScript({ a: "</script><script>" });
    expect(html).not.toContain("<");
    expect(JSON.parse(html)).toEqual({ a: "</script><script>" });
  });
});
