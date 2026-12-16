/**
 * The registry client: GET /admin/moe/bench/registry gives the API's table and environment; a 404 (the route is not
 * there yet), any other failure and a body that is not a registry all fall back to the page's own copy of the same
 * table, with no environment. It never throws.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { MOE_EDGES, MOE_LANES, MOE_NODES, MOE_STAGES } from "@simplesurface/shared";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  ApiUnreachableError: class extends Error {},
}));

import { getBenchRegistry, staticRegistry } from "@/lib/moe-bench/bench-api";

const ENVIRONMENT = {
  tools: { xlsx: true },
  flags: { trace: true, bench: true },
  tiers: {
    // What the API serves: a role's pick is { model, label, host }, and host is null when no host is live.
    casual: { research: { model: "kimi-k2", label: "Kimi K2", host: null } },
    serious: { research: { model: "claude-sonnet", label: "Claude Sonnet", host: "anthropic" } },
  },
};

const BODY = {
  stages: MOE_STAGES,
  lanes: MOE_LANES,
  nodes: MOE_NODES,
  edges: MOE_EDGES,
  environment: ENVIRONMENT,
};

beforeEach(() => {
  apiFetchImpl.mockReset();
});

describe("getBenchRegistry", () => {
  it("fills a node an older server serves without a type or slots from this page's own table", async () => {
    const old = MOE_NODES.map(({ type: _type, slots: _slots, ...rest }) => rest);
    apiFetchImpl.mockResolvedValue({
      ...BODY,
      nodes: [
        ...old,
        {
          id: "turn.unknown",
          stage: 1,
          lane: "code",
          label: "New",
          path: "x",
          what: "y",
          records: false,
        },
      ],
    });
    const r = await getBenchRegistry();
    expect(r.source).toBe("api");
    const research = r.nodes.find((n) => n.id === "turn.research")!;
    expect(research.type).toBe("model");
    expect(research.slots).toBe(MOE_NODES.find((n) => n.id === "turn.research")!.slots);
    expect(r.nodes.find((n) => n.id === "turn.unknown")).toMatchObject({
      type: "other",
      slots: [],
    });
  });

  it("reads the route and returns the API's table with its environment", async () => {
    apiFetchImpl.mockResolvedValue(BODY);
    const r = await getBenchRegistry();
    expect(apiFetchImpl).toHaveBeenCalledWith("/admin/moe/bench/registry", undefined);
    expect(r.source).toBe("api");
    expect(r.nodes).toHaveLength(MOE_NODES.length);
    expect(r.edges).toHaveLength(MOE_EDGES.length);
    expect(r.environment?.tools.xlsx).toBe(true);
    expect(r.environment?.tiers.serious.research).toEqual({
      model: "claude-sonnet",
      label: "Claude Sonnet",
      host: "anthropic",
    });
    // A role with no live host reads as null, not as a malformed environment.
    expect(r.environment?.tiers.casual.research).toEqual({
      model: "kimi-k2",
      label: "Kimi K2",
      host: null,
    });
  });

  it("reads a role without a label by its model key and without a host as no host", async () => {
    apiFetchImpl.mockResolvedValue({
      ...BODY,
      environment: {
        ...ENVIRONMENT,
        tiers: {
          casual: { research: { model: "kimi-k2" } },
          serious: {
            research: { model: "claude-sonnet", label: "Claude Sonnet", host: "anthropic" },
          },
        },
      },
    });
    const r = await getBenchRegistry();
    expect(r.environment?.tiers.casual.research).toEqual({
      model: "kimi-k2",
      label: "kimi-k2",
      host: null,
    });
  });

  it("reads a role pick that is not a pick (a number for the host, a number for the label) as an unknown environment", async () => {
    for (const research of [
      { model: "m", label: "M", host: 5 },
      { model: "m", label: 5, host: "h" },
      { label: "M", host: "h" },
    ]) {
      apiFetchImpl.mockResolvedValue({
        ...BODY,
        environment: { ...ENVIRONMENT, tiers: { casual: { research }, serious: { research } } },
      });
      const r = await getBenchRegistry();
      expect(r.source).toBe("api");
      expect(r.environment).toBeNull();
    }
  });

  it("falls back to the page's own table on a 404, with the environment unknown", async () => {
    apiFetchImpl.mockImplementation(() =>
      Promise.reject(Object.assign(new Error("HTTP 404"), { status: 404 }))
    );
    const r = await getBenchRegistry();
    expect(r.source).toBe("static");
    expect(r.environment).toBeNull();
    expect(r.nodes).toBe(MOE_NODES);
    expect(r.edges).toBe(MOE_EDGES);
    expect(r.stages).toBe(MOE_STAGES);
    expect(r.lanes).toBe(MOE_LANES);
  });

  it("falls back on any other failure too, and never throws", async () => {
    apiFetchImpl.mockImplementation(() =>
      Promise.reject(Object.assign(new Error("admin_required"), { status: 403 }))
    );
    await expect(getBenchRegistry()).resolves.toMatchObject({
      source: "static",
      environment: null,
    });
    apiFetchImpl.mockImplementation(() => Promise.reject(new TypeError("Failed to fetch")));
    await expect(getBenchRegistry()).resolves.toMatchObject({ source: "static" });
  });

  it("falls back when the body is not a registry", async () => {
    for (const body of [
      {},
      null,
      "ok",
      { ...BODY, nodes: [] },
      { ...BODY, nodes: [{ id: "x" }] },
      { ...BODY, edges: [{ from: "a", to: "b", kind: "sideways" }] },
      { ...BODY, stages: [] },
    ]) {
      apiFetchImpl.mockResolvedValue(body);
      const r = await getBenchRegistry();
      expect(r.source).toBe("static");
    }
  });

  it("keeps the API's table but reads a malformed environment as unknown", async () => {
    apiFetchImpl.mockResolvedValue({ ...BODY, environment: { tools: {} } });
    const r = await getBenchRegistry();
    expect(r.source).toBe("api");
    expect(r.environment).toBeNull();
  });

  it("the static registry is the shared table", () => {
    const r = staticRegistry();
    expect(r.nodes).toBe(MOE_NODES);
    expect(r.source).toBe("static");
  });
});
