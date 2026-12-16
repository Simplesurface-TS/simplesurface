/**
 * 2026-09-04 — `revalidateMarketingContent` was the app's only Server
 * Action, and it had no auth check of its own. A Server Action id is a
 * global build-time hash, not scoped to the route that imports it, so
 * middleware gating `(admin)` pages cannot gate an action reachable via
 * a `Next-Action` POST to ANY route the app serves — including public
 * ones. These tests pin that the action now checks identity itself.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const authMock = vi.fn();
vi.mock("@clerk/nextjs/server", () => ({
  auth: () => authMock(),
}));

const revalidateTagMock = vi.fn();
vi.mock("next/cache", () => ({
  revalidateTag: (tag: string) => revalidateTagMock(tag),
}));

async function importAction() {
  const mod = await import("../revalidate-content-action.js");
  return mod.revalidateMarketingContent;
}

describe("revalidateMarketingContent", () => {
  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    authMock.mockReset();
    revalidateTagMock.mockReset();
  });

  it("does nothing for a signed-out caller (no userId)", async () => {
    authMock.mockResolvedValue({ userId: null, getToken: vi.fn() });
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const revalidateMarketingContent = await importAction();
    await revalidateMarketingContent();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(revalidateTagMock).not.toHaveBeenCalled();
  });

  it("does nothing when Clerk cannot mint a token", async () => {
    authMock.mockResolvedValue({ userId: "user_1", getToken: vi.fn().mockResolvedValue(null) });
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const revalidateMarketingContent = await importAction();
    await revalidateMarketingContent();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(revalidateTagMock).not.toHaveBeenCalled();
  });

  it("does nothing when /admin/me rejects the token (401/403)", async () => {
    authMock.mockResolvedValue({
      userId: "user_1",
      getToken: vi.fn().mockResolvedValue("tok"),
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 })
    );

    const revalidateMarketingContent = await importAction();
    await revalidateMarketingContent();

    expect(revalidateTagMock).not.toHaveBeenCalled();
  });

  it("does nothing for a signed-in NON-admin (isAdmin: false) — the exploit path", async () => {
    authMock.mockResolvedValue({
      userId: "user_1",
      getToken: vi.fn().mockResolvedValue("tok"),
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ isAdmin: false, userId: "user_1" }), { status: 200 })
    );

    const revalidateMarketingContent = await importAction();
    await revalidateMarketingContent();

    expect(revalidateTagMock).not.toHaveBeenCalled();
  });

  it("revalidates for a verified platform admin", async () => {
    authMock.mockResolvedValue({
      userId: "user_admin",
      getToken: vi.fn().mockResolvedValue("tok"),
    });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ isAdmin: true, userId: "user_admin" }), { status: 200 })
      );

    const revalidateMarketingContent = await importAction();
    await revalidateMarketingContent();

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining("/admin/me"),
      expect.objectContaining({ headers: { Authorization: "Bearer tok" } })
    );
    expect(revalidateTagMock).toHaveBeenCalledWith("marketing-content");
  });
});
