/**
 * W1-E: GET /documents/simpleslides/looks/:id/pictures/:n. Signed in only; a workspace Style's pictures for its members
 * only (404 to anyone else, as for no such Style); the picture as image/png, cached by the browser only under its
 * current version; 404 `no_pictures` when none can be drawn (the web keeps the colour strip). A fake renderer and store.
 */
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import lookPicturesRoutes, { type LookPicturesRouteOptions } from "../look-pictures.js";
import { lookRecord } from "../../../simpleslides/bench/looks.js";
import type * as BenchLooks from "../../../simpleslides/bench/looks.js";
import { wsLookId, type WorkspaceLook } from "../../../simpleslides/bench/workspace-looks.js";
import { lookPictureVersion } from "../../../simpleslides/look-picture-urls.js";
import {
  lookPictureDeck,
  resetLookPictures,
  type LookPictureDeps,
} from "../../../simpleslides/look-pictures.js";

// A Bench Style still in draft (none is seeded as one today).
vi.mock("../../../simpleslides/bench/looks.js", async (orig) => {
  const real = await orig<typeof BenchLooks>();
  return {
    ...real,
    lookRecord: (id: string) =>
      id === "drafted" ? { ...real.lookRecord("classic")!, draft: true } : real.lookRecord(id),
  };
});

const USER = "00000000-0000-4000-8000-0000000000a1";
const WS = "00000000-0000-4000-8000-0000000000c1";
const WS_LOOK: WorkspaceLook = {
  id: wsLookId("00000000-0000-4000-8000-0000000000d1"),
  rec: { ...lookRecord("editorial")!, name: "Acme" },
  logo: null,
  sourceDocumentId: null,
  createdAt: new Date(0).toISOString(),
};

function deps(over: Partial<LookPictureDeps> = {}): LookPictureDeps {
  const store = new Map<string, Buffer>();
  return {
    canRender: () => true,
    render: vi.fn(async (deck: { slides: { html: string }[] }) =>
      deck.slides.map((_, i) => Buffer.from(`png-${i + 1}`))
    ),
    getFile: async (p: string) => store.get(p) ?? null,
    putFile: async (p: string, b: Buffer) => void store.set(p, b),
    deletePrefix: async () => undefined,
    ...over,
  };
}

async function app(opts: LookPicturesRouteOptions): Promise<FastifyInstance> {
  const fastify = Fastify({ logger: false });
  fastify.decorate("authenticate", async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.headers.authorization !== "Bearer ok") {
      await reply.status(401).send({ error: "unauthorized" });
      return;
    }
    (request as unknown as { authUser: { id: string; activeOrgId: null } }).authUser = {
      id: USER,
      activeOrgId: null,
    };
  });
  await fastify.register(lookPicturesRoutes, opts);
  await fastify.ready();
  return fastify;
}

const get = (f: FastifyInstance, url: string, authed = true) =>
  f.inject({ method: "GET", url, headers: authed ? { authorization: "Bearer ok" } : {} });

let f: FastifyInstance | null = null;
beforeEach(() => resetLookPictures());
afterEach(async () => {
  await f?.close();
  f = null;
});

describe("GET /documents/simpleslides/looks/:id/pictures/:n", () => {
  it("refuses a caller who is not signed in, and draws nothing", async () => {
    const d = deps();
    f = await app({ deps: d });
    const res = await get(f, "/documents/simpleslides/looks/classic/pictures/1", false);
    expect(res.statusCode).toBe(401);
    expect(d.render).not.toHaveBeenCalled();
  });

  it("a Bench Style's picture as image/png; cached by the browser under its current version only", async () => {
    f = await app({ deps: deps() });
    const v = lookPictureVersion(lookRecord("classic")!);
    const res = await get(f, `/documents/simpleslides/looks/classic/pictures/2?v=${v}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.body).toBe("png-2");
    expect(res.headers["cache-control"]).toBe("private, max-age=86400, immutable");
    const stale = await get(f, "/documents/simpleslides/looks/classic/pictures/2?v=0000");
    expect(stale.statusCode).toBe(200);
    expect(stale.headers["cache-control"]).toBe("private, no-cache");
  });

  it("404 for a Style nothing knows, and for a picture number past three", async () => {
    f = await app({ deps: deps() });
    expect((await get(f, "/documents/simpleslides/looks/nope/pictures/1")).statusCode).toBe(404);
    expect((await get(f, "/documents/simpleslides/looks/classic/pictures/4")).statusCode).toBe(404);
    expect((await get(f, "/documents/simpleslides/looks/classic/pictures/x")).statusCode).toBe(404);
  });

  it("one spelling per picture: `1.0e0`, `0x1`, `01` and the like are 404, nothing drawn", async () => {
    const d = deps();
    f = await app({ deps: d });
    for (const n of ["1.0e0", "0x1", "01", "1.0", "+1", "%201", "1%20"]) {
      const res = await get(f, `/documents/simpleslides/looks/classic/pictures/${n}`);
      expect(res.statusCode, n).toBe(404);
      expect(res.json(), n).toEqual({ error: "look_not_found" });
    }
    expect(d.render).not.toHaveBeenCalled();
  });

  it("a Bench Style in draft: 404 for everyone, nothing drawn", async () => {
    const d = deps();
    f = await app({ deps: d });
    const res = await get(f, "/documents/simpleslides/looks/drafted/pictures/1");
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "look_not_found" });
    expect(d.render).not.toHaveBeenCalled();
  });

  it("no renderer: 404 no_pictures (the web keeps the strip)", async () => {
    f = await app({ deps: deps({ canRender: () => false }) });
    const res = await get(f, "/documents/simpleslides/looks/classic/pictures/1");
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "no_pictures" });
  });

  it("a workspace Style: drawn from its own record for a member; 404 for anyone else, nothing drawn", async () => {
    const d = deps();
    const asked: string[] = [];
    let member = true;
    f = await app({
      deps: d,
      workspaceLookFor: async (request, id) => {
        asked.push(`${request.authUser!.id}:${id}`);
        return member && id === WS_LOOK.id
          ? { workspaceId: WS, look: WS_LOOK, looks: [WS_LOOK] }
          : null;
      },
    });
    const url = `/documents/simpleslides/looks/${WS_LOOK.id}/pictures/1`;
    const ok = await get(f, url);
    expect(ok.statusCode).toBe(200);
    expect(asked).toEqual([`${USER}:${WS_LOOK.id}`]);
    // Drawn from its own record.
    const drawn = vi.mocked(d.render).mock.calls[0]![0];
    expect(drawn).toEqual(lookPictureDeck(WS_LOOK.id, WS_LOOK.rec));

    member = false;
    resetLookPictures();
    const refused = await get(f, url);
    expect(refused.statusCode).toBe(404);
    expect(refused.json()).toEqual({ error: "look_not_found" });
    expect(d.render).toHaveBeenCalledTimes(1);
  });
});
