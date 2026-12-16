/**
 * S6, the Bench's Looks studio: /admin/moe/looks/import and /admin/moe/looks/preview. Real Fastify, real route
 * registration, the shared adminDb stub (_stub.ts) for the admin check and the audit rows; the content store's save is
 * stubbed (its own route tests cover it against Postgres), so what is pinned here is the route's own work: the schema
 * check per record, the caps refused up front, the per-record results, and a preview drawn with no model call.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { LooksImportResponse, LooksPreviewResponse } from "@simplesurface/shared";
import { makeAdminDbStub, type UserRow } from "./_stub.js";

const h = vi.hoisted(() => ({
  saves: [] as { key: string; value: unknown }[],
  refuse: new Map<string, { error: string; tests?: { id: string; ok: boolean; why?: string }[] }>(),
  drafts: new Map<string, unknown>(),
  llm: 0,
}));

vi.mock("../../../moe-content/service.js", async (orig) => ({
  ...(await orig<typeof import("../../../moe-content/service.js")>()),
  saveDraft: vi.fn(async (_db: unknown, _user: string, key: string, body: { value: unknown }) => {
    const no = h.refuse.get(key);
    if (no) return { ok: false, status: 422, ...no };
    h.saves.push({ key, value: body.value });
    return { ok: true, row: { key } };
  }),
}));

vi.mock("../../../moe-content/scope.js", async (orig) => {
  const real = await orig<typeof import("../../../moe-content/scope.js")>();
  return {
    ...real,
    loadDrafts: vi.fn(async () => new Map(h.drafts)),
    draftScope: vi.fn(async (_db: unknown, userId: string) => ({
      snap: real.currentScope()?.snap ?? real.liveScope().snap,
      drafts: new Map(h.drafts),
      draftOf: userId,
      fallbacks: [],
      read: new Set<string>(),
    })),
  };
});

// No model may be reached: every LLM client counts a call and fails.
vi.mock("../../../providers/anthropic.js", async (orig) => ({
  ...(await orig<typeof import("../../../providers/anthropic.js")>()),
  AnthropicProvider: vi.fn(() => {
    h.llm += 1;
    throw new Error("no model in the Looks studio");
  }),
}));
vi.mock("../../../providers/openai.js", async (orig) => ({
  ...(await orig<typeof import("../../../providers/openai.js")>()),
  OpenAIProvider: vi.fn(() => {
    h.llm += 1;
    throw new Error("no model in the Looks studio");
  }),
}));
vi.mock("@anthropic-ai/sdk", () => {
  const Anthropic = vi.fn(() => {
    h.llm += 1;
    throw new Error("no model in the Looks studio");
  });
  return { default: Anthropic, Anthropic };
});

import adminMoeLooksRoutes from "../moe-looks.js";

const ADMIN = "00000000-0000-0000-cccc-000000000601";
const MEMBER = "00000000-0000-0000-cccc-000000000602";
const USERS: UserRow[] = [
  { id: ADMIN, role: "admin", isAdmin: true },
  { id: MEMBER, role: "member", isAdmin: false },
];

async function app(userId: string | null) {
  const { db, audits } = makeAdminDbStub(USERS, userId);
  const f = Fastify({ logger: false });
  f.decorate("adminDb", db);
  f.decorate(
    "authenticate",
    async (
      request: { authUser?: unknown },
      reply: { code: (n: number) => { send: (b: unknown) => void } }
    ) => {
      if (!userId) return reply.code(401).send({ error: "unauthorized" });
      request.authUser = { id: userId, clerkUserId: `clerk_${userId}`, email: "a@b.test" };
    }
  );
  await f.register(adminMoeLooksRoutes);
  return { f, audits };
}

const look = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  when: "Maritime and logistics decks.",
  tags: ["cool", "blue"],
  palette: { slides: { ground: "#FFFFFF", title: "#0B2545", accent: "#13315C", body: "#2B3547" } },
  kit: { font: "Inter" },
  ...extra,
});

const post = (f: FastifyInstance, url: string, payload: unknown) =>
  f.inject({ method: "POST", url: `/admin/moe/looks${url}`, payload: payload as object });

let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  h.saves.length = 0;
  h.refuse.clear();
  h.drafts.clear();
  h.llm = 0;
  vi.stubEnv("SLIDE_RENDER_URL", "");
  fetchSpy = vi.fn(globalThis.fetch);
  vi.stubGlobal("fetch", fetchSpy);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("POST /admin/moe/looks/import", () => {
  it("is platform-admin only, and audited as admin.moe_looks.import", async () => {
    const member = await app(MEMBER);
    const res = await post(member.f, "/import", {
      records: [{ id: "harbour", record: look("Harbour") }],
    });
    expect(res.statusCode).toBe(403);
    expect(h.saves).toEqual([]);

    const admin = await app(ADMIN);
    const ok = await post(admin.f, "/import", {
      records: [{ id: "harbour", record: look("Harbour") }],
    });
    expect(ok.statusCode).toBe(200);
    expect(admin.audits.map((a) => a.action)).toContain("admin.moe_looks.import");
  });

  it("saves every valid look as a draft and rejects the rest with the contract's reasons, in the batch's order", async () => {
    h.refuse.set("slides:look/loud", {
      error: "slides_kit",
      tests: [
        { id: "slides_schema", ok: true },
        { id: "slides_kit", ok: false, why: "The kit's CSS may not load anything" },
      ],
    });
    const { f } = await app(ADMIN);
    const res = await post(f, "/import", {
      records: [
        { id: "harbour", record: look("Harbour") },
        { id: "Bad Id", record: look("Bad") },
        { id: "no-name", record: { ...look("x"), name: "" } },
        { id: "pink", record: look("Pink", { palette: { slides: { ground: "pink" } } }) },
        { id: "loud", record: look("Loud") },
        { id: "harbour", record: look("Harbour again") },
        { id: "slate", record: look("Slate", { draft: true }) },
      ],
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<LooksImportResponse>();
    expect(body.saved).toBe(2);
    expect(body.rejected).toBe(5);
    expect(body.results.map((r) => [r.id, r.status])).toEqual([
      ["harbour", "saved"],
      ["Bad Id", "rejected"],
      ["no-name", "rejected"],
      ["pink", "rejected"],
      ["loud", "rejected"],
      ["harbour", "rejected"],
      ["slate", "saved"],
    ]);
    const why = (id: string, n = 0) =>
      body.results.filter((r) => r.id === id)[n] as { reasons?: string[] };
    expect(why("Bad Id").reasons?.[0]).toMatch(/not an id/);
    expect(why("no-name").reasons?.join()).toMatch(/^name: /);
    expect(why("pink").reasons?.join()).toMatch(/palette\.slides\.ground: a colour as #RRGGBB/);
    expect(why("loud").reasons).toEqual(["slides_kit: The kit's CSS may not load anything"]);
    expect(why("harbour", 1).reasons?.[0]).toMatch(/twice/);
    expect(h.saves.map((s) => s.key)).toEqual(["slides:look/harbour", "slides:look/slate"]);
    expect((h.saves[1]!.value as { draft?: boolean }).draft).toBe(true);
  });

  it("refuses a record whose JSON is over the lean size, naming its CSS", async () => {
    const { f } = await app(ADMIN);
    const fat = look("Fat", { kit: { css: `.ss-x{color:red}`.repeat(1200) } });
    const res = await post(f, "/import", { records: [{ id: "fat", record: fat }] });
    const body = res.json<LooksImportResponse>();
    expect(body.results[0]).toMatchObject({ status: "rejected" });
    expect((body.results[0] as { reasons: string[] }).reasons[0]).toMatch(/keep its CSS lean/);
    expect(h.saves).toEqual([]);
  });

  it("refuses the whole batch up front when it would go over the 200 drafts, and saves nothing", async () => {
    for (let i = 0; i < 195; i++) h.drafts.set(`prompt:x.${i}`, "x");
    h.drafts.set("slides:look/look-0", look("Already a draft"));
    const { f } = await app(ADMIN);
    const records = Array.from({ length: 7 }, (_, i) => ({
      id: `look-${i}`,
      record: look(`Look ${i}`),
    }));
    const res = await post(f, "/import", { records });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ error: "too_many_drafts" });
    expect(res.json().message).toMatch(
      /You have 196 drafts; these 6 new looks would make 202, over the 200/
    );
    expect(h.saves).toEqual([]);
    // Five new ones fit exactly.
    const fits = await post(f, "/import", { records: records.slice(0, 5) });
    expect(fits.statusCode).toBe(200);
  });

  it("refuses the whole batch when, published with what is live, it would go over a version's 2 MB", async () => {
    const { f } = await app(ADMIN);
    const css = `.ss-band{color:var(--accent)}`.repeat(450);
    const records = Array.from({ length: 160 }, (_, i) => ({
      id: `big-${i}`,
      record: look(`Big ${i}`, { kit: { css } }),
    }));
    const res = await post(f, "/import", { records });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ error: "too_large" });
    expect(res.json().message).toMatch(/over 2\.00 MB.*Nothing was saved/);
    expect(h.saves).toEqual([]);
  });

  it("rejects a body that is not a list of records", async () => {
    const { f } = await app(ADMIN);
    expect((await post(f, "/import", { records: [] })).statusCode).toBe(400);
    expect((await post(f, "/import", [{ id: "a" }])).statusCode).toBe(400);
  });
});

describe("POST /admin/moe/looks/preview", () => {
  it("redraws the sample decks and the examples in a look with code's checks per page, and calls no model", async () => {
    const { f, audits } = await app(ADMIN);
    const res = await post(f, "/preview", { ids: ["classic", "nowhere"] });
    expect(res.statusCode).toBe(200);
    const body = res.json<LooksPreviewResponse>();
    expect(body.draft).toBe(false);
    const [classic, nowhere] = body.looks;
    expect(nowhere).toMatchObject({ id: "nowhere", found: false, slides: [] });
    expect(classic!.found).toBe(true);
    expect(classic!.css).toContain(".ss-slide");
    const samples = new Set(classic!.slides.map((s) => s.sample));
    expect([...samples]).toEqual(["battery", "heat-pumps", "examples"]);
    expect(classic!.slides.map((s) => s.key)).toEqual(
      expect.arrayContaining(["battery/cover", "heat-pumps/cover", "battery/sources-1"])
    );
    expect(classic!.slides.length).toBeGreaterThan(12);
    for (const s of classic!.slides) {
      expect(s.html).toMatch(/^<section class="ss-slide/);
      expect(s.checks.map((c) => c.id)).toEqual(["fit", "type", "contrast"]);
    }
    // Today's theme passes its own contrast.
    expect(classic!.contrast.every((c) => c.ok)).toBe(true);
    expect(classic!.errors).toBeUndefined();
    expect(h.llm).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(audits.map((a) => a.action)).toContain("admin.moe_looks.preview");
  });

  it("draws a draft look from the caller's drafts, and its contrast from its own palette", async () => {
    h.drafts.set(
      "slides:look/fog",
      look("Fog", {
        draft: true,
        palette: { slides: { ground: "#FFFFFF", body: "#BBBBBB", title: "#999999" } },
      })
    );
    const { f } = await app(ADMIN);
    const live = (await post(f, "/preview", { ids: ["fog"] })).json<LooksPreviewResponse>();
    expect(live.looks[0]!.found).toBe(false);
    const draft = (
      await post(f, "/preview", { ids: ["fog"], draft: true })
    ).json<LooksPreviewResponse>();
    const fog = draft.looks[0]!;
    expect(fog).toMatchObject({ found: true, name: "Fog", draft: true });
    const body = fog.contrast.find((c) => c.pair === "Body text on the page")!;
    expect(body).toMatchObject({ fg: "#BBBBBB", bg: "#FFFFFF", ok: false });
    const page = fog.slides.find((s) => s.key === "battery/s_00000010")!;
    expect(page.checks.find((c) => c.id === "contrast")).toMatchObject({ ok: false });
    expect(page.checks.find((c) => c.id === "contrast")!.why).toMatch(
      /Body text on the page: 1\.\d+:1, under 4\.5:1/
    );
    expect(h.llm).toBe(0);
  });

  it("says when PNGs were asked and no renderer is on this server, and still returns the pages", async () => {
    const { f } = await app(ADMIN);
    const res = (
      await post(f, "/preview", { ids: ["classic"], png: true })
    ).json<LooksPreviewResponse>();
    expect(res.looks[0]!.pngError).toMatch(/renderer is not available/);
    expect(res.looks[0]!.slides.length).toBeGreaterThan(0);
    expect(res.looks[0]!.slides.every((s) => s.png === undefined)).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("caps a call at 12 looks", async () => {
    const { f } = await app(ADMIN);
    const ids = Array.from({ length: 13 }, (_, i) => `l-${i}`);
    expect((await post(f, "/preview", { ids })).statusCode).toBe(400);
  });
});

describe("POST /admin/moe/looks/from-template (3.5.5: more shared looks by import, not code)", () => {
  it("reads each template into a draft look and saves it; a file that is not a template is rejected", async () => {
    const { themedTemplate } =
      await import("../../../template-reader/__tests__/fixtures/synthetic-template.js");
    const admin = await app(ADMIN);
    const res = await post(admin.f, "/from-template", {
      templates: [
        {
          id: "harbour",
          fileName: "acme-board.potx",
          data: Buffer.from(themedTemplate()).toString("base64"),
          name: "Harbour",
          when: "Board packs for a maritime client.",
          tags: ["light"],
        },
        { id: "notes", fileName: "notes.txt", data: Buffer.from("hello").toString("base64") },
        {
          id: "broken",
          fileName: "broken.pptx",
          data: Buffer.from("not a zip").toString("base64"),
        },
      ],
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as LooksImportResponse;
    expect(body.saved).toBe(1);
    expect(body.results.map((r) => [r.id, r.status])).toEqual([
      ["harbour", "saved"],
      ["notes", "rejected"],
      ["broken", "rejected"],
    ]);
    expect(h.saves).toHaveLength(1);
    expect(h.saves[0]!.key).toBe("slides:look/harbour");
    expect(h.saves[0]!.value).toMatchObject({ name: "Harbour", draft: true, tags: ["light"] });
    expect(admin.audits.map((a) => a.action)).toContain("admin.moe_looks.from_template");
    expect(h.llm).toBe(0);
  });

  it("is platform-admin only", async () => {
    const member = await app(MEMBER);
    const res = await post(member.f, "/from-template", {
      templates: [{ id: "x", fileName: "x.potx", data: "AA==" }],
    });
    expect(res.statusCode).toBe(403);
    expect(h.saves).toEqual([]);
  });
});
