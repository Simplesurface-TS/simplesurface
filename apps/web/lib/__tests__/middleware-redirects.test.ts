/**
 * The middleware's redirects, run for real (Clerk stubbed): www → apex with path and query (308); a retired path is a
 * permanent redirect for a signed-out visitor, never a second copy of the home page; the public docs, robots.txt and
 * the sitemap are served without a sign-in.
 */
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const session: { userId: string | null } = { userId: null };
const protect = vi.fn(async () => {
  throw new Error("PROTECTED");
});

vi.mock("@clerk/nextjs/server", () => ({
  clerkMiddleware: (handler: (auth: unknown, req: NextRequest) => unknown) => (req: NextRequest) =>
    handler(
      Object.assign(async () => ({ userId: session.userId }), { protect }),
      req
    ),
  createRouteMatcher: (patterns: string[]) => {
    const tests = patterns.map((p) => new RegExp(`^${p.replace(/\(\.\*\)/g, ".*")}$`));
    return (req: NextRequest) => tests.some((t) => t.test(req.nextUrl.pathname));
  },
}));

import middleware from "@/../middleware";

type Handler = (req: NextRequest) => Promise<Response | undefined>;

async function visit(host: string, path: string, userId: string | null = null) {
  session.userId = userId;
  const req = new NextRequest(`http://internal.run.app${path}`, {
    headers: { "x-forwarded-host": host },
  });
  const res = await (middleware as unknown as Handler)(req);
  return { status: res?.status ?? 200, location: res?.headers.get("location") ?? null };
}

describe("middleware redirects", () => {
  it("sends www to the apex, keeping path and query, permanently", async () => {
    expect(await visit("www.simplesurface.ai", "/")).toEqual({
      status: 308,
      location: "https://simplesurface.ai/",
    });
    expect(
      await visit("www.simplesurface.ai", "/docs/asking-moe?utm_source=ad&utm_campaign=launch")
    ).toEqual({
      status: 308,
      location: "https://simplesurface.ai/docs/asking-moe?utm_source=ad&utm_campaign=launch",
    });
    expect(await visit("www.simplesurface.ai", "/robots.txt")).toMatchObject({ status: 308 });
    // Signed in or not: the www host never serves a page.
    expect(await visit("www.simplesurface.ai", "/pricing", "user_1")).toEqual({
      status: 308,
      location: "https://simplesurface.ai/pricing",
    });
  });

  it("serves the apex's public pages, robots.txt and the sitemap without a redirect or a sign-in", async () => {
    for (const path of [
      "/",
      "/pricing",
      "/docs",
      "/docs/asking-moe",
      "/legal/privacy",
      "/robots.txt",
      "/sitemap.xml",
    ]) {
      expect(await visit("simplesurface.ai", path), path).toEqual({ status: 200, location: null });
    }
    expect(protect).not.toHaveBeenCalled();
  });

  it("redirects the retired blog permanently to the home page (signed out)", async () => {
    for (const path of ["/blog", "/blog/some-post", "/blog/rss.xml", "/request-access"]) {
      expect(await visit("simplesurface.ai", path), path).toEqual({
        status: 308,
        location: "https://simplesurface.ai/",
      });
    }
  });

  it("keeps the redirects that depend on who is asking temporary", async () => {
    expect(await visit("simplesurface.ai", "/", "user_1")).toEqual({
      status: 307,
      location: "https://app.simplesurface.ai/dashboard",
    });
    expect(await visit("app.simplesurface.ai", "/")).toEqual({
      status: 307,
      location: "https://simplesurface.ai/",
    });
  });

  it("still asks for a sign-in on the app's pages", async () => {
    await expect(visit("simplesurface.ai", "/dashboard")).rejects.toThrow("PROTECTED");
  });
});
