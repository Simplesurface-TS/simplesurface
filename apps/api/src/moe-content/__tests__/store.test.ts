// The content store's read side (store.ts): pure, no DB, no Redis.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_SNAPSHOT,
  __clearDeriveMemoForTests,
  __unregisterForTests,
  content,
  currentScope,
  defineList,
  defineModel,
  defineNumber,
  defineSetting,
  defineTable,
  defineText,
  derive,
  defineDynamic,
  dynamicKeys,
  dynamicValue,
  fill,
  keysReadHere,
  liveScope,
  __unregisterDynamicForTests,
  registeredDefaults,
  setSnapshot,
  withContentScope,
  type ContentScope,
} from "../store.js";
import { snapshotOf } from "../cache.js";

const defined: string[] = [];
function key(k: string): string {
  defined.push(k);
  return k;
}

afterEach(() => {
  for (const k of defined.splice(0)) __unregisterForTests(k);
  setSnapshot(EMPTY_SNAPSHOT);
  __clearDeriveMemoForTests();
  vi.unstubAllEnvs();
});

describe("an empty store", () => {
  it("returns every default byte for byte, the same object", () => {
    const text =
      "The briefing below describes the analyst's workspace right now; use it.\n\t✓ ünïcode";
    const list = ["a", "b"] as const;
    const table = { search: "Search the web", "search.query": "What to search for" };
    const t = defineText(key("prompt:test.TEXT"), text);
    const l = defineList(key("prompt:test.LIST"), list);
    const tb = defineTable(key("prompt:test.TABLE"), table);
    const m = defineModel(key("model:test.casual"), "deepseek-v4-pro");
    const n = defineNumber(key("setting:test.n"), 60_000);
    expect(t()).toBe(text);
    expect(l()).toBe(list);
    expect(tb()).toBe(table);
    expect(m()).toBe("deepseek-v4-pro");
    expect(n()).toBe(60_000);
    expect(content.get("prompt:test.TEXT")).toBe(text);
    expect(registeredDefaults().get("prompt:test.TEXT")).toBe(text);
    expect(content.version()).toBe(0);
  });

  it("defineSetting is defineNumber", () => {
    expect(defineSetting).toBe(defineNumber);
  });

  it("a key defined twice throws at load", () => {
    defineText(key("prompt:test.TWICE"), "x");
    expect(() => defineText("prompt:test.TWICE", "y")).toThrow(/defined twice/);
  });

  it("an unknown key throws on get", () => {
    expect(() => content.get("prompt:test.NOPE")).toThrow(/unknown key/);
  });
});

// Review of PR #915, finding 6: a stored table without a row the code reads gave `undefined` for that row.
describe("a stored table", () => {
  it("resolves to the default with the stored rows on top", () => {
    const def = { a: "A", b: "B" };
    const tb = defineTable(key("prompt:test.MERGED"), def);
    setSnapshot(snapshotOf(2, { "prompt:test.MERGED": { v: { a: "X", c: "C" }, base: null } }));
    expect(tb()).toEqual({ a: "X", b: "B", c: "C" });
    expect(tb()).toBe(tb()); // merged once per stored table

    // Only text rows override; a stored value that is not a table gives the default.
    setSnapshot(snapshotOf(3, { "prompt:test.MERGED": { v: { a: 5, b: null }, base: null } }));
    expect(tb()).toEqual(def);
    for (const v of ["text", ["a"], null, 7]) {
      setSnapshot(snapshotOf(4, { "prompt:test.MERGED": { v, base: null } }));
      expect(tb()).toBe(def);
    }
  });
});

describe("resolution order", () => {
  it("override from the instance snapshot, then the scope's pinned snapshot, then drafts", () => {
    const t = defineText(key("prompt:test.ORDER"), "default");
    setSnapshot(snapshotOf(3, { "prompt:test.ORDER": { v: "live v3", base: null } }));
    expect(t()).toBe("live v3");
    expect(content.version()).toBe(3);

    // A turn pinned to v3 keeps reading v3 after v4 lands mid-turn.
    const pinned = liveScope();
    setSnapshot(snapshotOf(4, { "prompt:test.ORDER": { v: "live v4", base: null } }));
    expect(withContentScope(pinned, () => [t(), content.version()])).toEqual(["live v3", 3]);
    expect(t()).toBe("live v4");

    const draft: ContentScope = {
      snap: snapshotOf(4, { "prompt:test.ORDER": { v: "live v4", base: null } }),
      drafts: new Map([["prompt:test.ORDER", "draft"]]),
      draftOf: "admin",
    };
    expect(withContentScope(draft, t)).toBe("draft");
    // A draft of null is "reset to the default".
    const reset: ContentScope = { ...draft, drafts: new Map([["prompt:test.ORDER", null]]) };
    expect(withContentScope(reset, t)).toBe("default");
  });

  it("drafts are visible only inside the draft scope", async () => {
    const t = defineText(key("prompt:test.DRAFT"), "default");
    const draft: ContentScope = {
      snap: EMPTY_SNAPSHOT,
      drafts: new Map([["prompt:test.DRAFT", "draft"]]),
      draftOf: "admin",
    };
    const seen: string[] = [];
    await Promise.all([
      withContentScope(draft, async () => {
        await new Promise((r) => setTimeout(r, 5));
        seen.push(`draft:${t()}`);
      }),
      withContentScope(liveScope(), async () => {
        await new Promise((r) => setTimeout(r, 1));
        seen.push(`live:${t()}`);
      }),
      (async () => {
        await new Promise((r) => setTimeout(r, 3));
        seen.push(`none:${t()}`);
      })(),
    ]);
    expect(seen.sort()).toEqual(["draft:draft", "live:default", "none:default"]);
  });

  it("the kill switch gives defaults with overrides loaded and drafts in scope", () => {
    const t = defineText(key("prompt:test.KILL"), "default");
    setSnapshot(snapshotOf(2, { "prompt:test.KILL": { v: "live", base: null } }));
    const draft: ContentScope = {
      snap: currentSnapshotForTest(),
      drafts: new Map([["prompt:test.KILL", "draft"]]),
      draftOf: "a",
    };
    vi.stubEnv("MOE_CONTENT_STORE", "0");
    expect(t()).toBe("default");
    expect(withContentScope(draft, t)).toBe("default");
    vi.stubEnv("MOE_CONTENT_STORE", "1");
    expect(t()).toBe("live");
  });
});

function currentSnapshotForTest() {
  return liveScope().snap;
}

describe("the scope", () => {
  it("survives await, setImmediate, timers and post-turn promises, and is absent outside", async () => {
    const scope = liveScope();
    const seen: Array<ContentScope | undefined> = [];
    let postTurn: Promise<void> = Promise.resolve();
    await withContentScope(scope, async () => {
      await Promise.resolve();
      seen.push(currentScope());
      await new Promise<void>((r) =>
        setImmediate(() => {
          seen.push(currentScope());
          r();
        })
      );
      // Fire-and-forget after the turn returns (the voice's post-turn calls).
      postTurn = new Promise<void>((r) =>
        setTimeout(() => {
          seen.push(currentScope());
          r();
        }, 5)
      );
    });
    await postTurn;
    expect(seen).toEqual([scope, scope, scope]);
    expect(currentScope()).toBeUndefined();
  });
});

describe("derive", () => {
  it("memoises on the keys' values: once per version, again for a draft", () => {
    const t = defineText(key("skill:test/A.md"), "a");
    const fn = vi.fn(() => t().toUpperCase());
    expect(derive("up", ["skill:test/A.md"], fn)).toBe("A");
    expect(derive("up", ["skill:test/A.md"], fn)).toBe("A");
    expect(fn).toHaveBeenCalledTimes(1);
    setSnapshot(snapshotOf(1, { "skill:test/A.md": { v: "b", base: null } }));
    expect(derive("up", ["skill:test/A.md"], fn)).toBe("B");
    const draft: ContentScope = {
      snap: EMPTY_SNAPSHOT,
      drafts: new Map([["skill:test/A.md", "c"]]),
      draftOf: "x",
    };
    expect(withContentScope(draft, () => derive("up", ["skill:test/A.md"], fn))).toBe("C");
    expect(derive("up", ["skill:test/A.md"], fn)).toBe("B");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("falls back to the defaults when an override breaks the derivation", () => {
    const t = defineText(key("skill:test/B.md"), "## ok");
    const parse = () => {
      if (!t().startsWith("## ")) throw new Error("no heading");
      return t();
    };
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    setSnapshot(snapshotOf(1, { "skill:test/B.md": { v: "broken", base: null } }));
    const scope = liveScope();
    expect(withContentScope(scope, () => derive("parse", ["skill:test/B.md"], parse))).toBe(
      "## ok"
    );
    expect(err).toHaveBeenCalled();
    // The request records the fallback (for its trace), on a memo hit too.
    expect(scope.fallbacks).toEqual(["parse"]);
    const again = liveScope();
    withContentScope(again, () => derive("parse", ["skill:test/B.md"], parse));
    expect(again.fallbacks).toEqual(["parse"]);
    err.mockRestore();
    // A default that throws still throws: that is a repo bug, not content.
    setSnapshot(EMPTY_SNAPSHOT);
    expect(() =>
      derive("boom", ["skill:test/B.md"], () => {
        throw new Error("x");
      })
    ).toThrow("x");
  });
});

describe("fill", () => {
  it("substitutes {{name}} only and leaves unknown names", () => {
    expect(
      fill("Today {{today}}; {{format}} {{missing}} {today}", { today: "1 Oct", format: "F" })
    ).toBe("Today 1 Oct; F {{missing}} {today}");
  });
});

describe("number settings are clamped to their range at read (review of quickwins, finding 2)", () => {
  const draft = (k: string, v: unknown): ContentScope => ({
    snap: EMPTY_SNAPSHOT,
    drafts: new Map([[k, v]]),
    draftOf: "00000000-0000-4000-8000-000000000001",
  });

  it("a draft or a published value outside min–max reads as the nearest bound; a non-number reads as the default", () => {
    // setting:jobs.heartbeat_ms: 5000–15000 (shared quickwins metadata), default 15000.
    const k = key("setting:jobs.heartbeat_ms");
    const beat = defineNumber(k, 15_000);
    expect(beat()).toBe(15_000);
    for (const [v, want] of [
      [0, 5_000],
      [-1, 5_000],
      [1e12, 15_000],
      [2 ** 31, 15_000],
      [7_777.6, 7_778],
      [Number.NaN, 15_000],
      ["9000", 15_000],
      [null, 15_000],
    ] as const)
      withContentScope(draft(k, v), () => expect(beat(), String(v)).toBe(want));
    // A published (or rolled-back) value is clamped the same way.
    setSnapshot(snapshotOf(4, { [k]: { v: 999, base: "x" } }));
    expect(beat()).toBe(5_000);
  });

  it("a key with no range is not clamped", () => {
    const k = key("setting:test.unranged");
    const n = defineNumber(k, 3);
    withContentScope(draft(k, 1e9), () => expect(n()).toBe(1e9));
  });
});

describe("the keys a request read (B4: the Bench's 'Keys that shaped it')", () => {
  it("every getter notes its key in the request's scope, once, and nothing is noted outside a scope", () => {
    const t = defineText(key("prompt:test.READ_T"), "t");
    const n = defineNumber(key("setting:test.read_n"), 3);
    const tb = defineTable(key("prompt:test.READ_TB"), { a: "A" });
    defineText(key("prompt:test.NEVER"), "never");
    const scope = liveScope();
    withContentScope(scope, () => {
      t();
      t();
      n();
      tb();
      content.get("prompt:test.READ_T");
      expect(keysReadHere()).toEqual([
        "prompt:test.READ_T",
        "prompt:test.READ_TB",
        "setting:test.read_n",
      ]);
    });
    expect([...scope.read!].sort()).toEqual([
      "prompt:test.READ_T",
      "prompt:test.READ_TB",
      "setting:test.read_n",
    ]);
    // Outside a scope: nothing to note into, and nothing to say.
    t();
    expect(keysReadHere()).toBeNull();
  });

  it("a derivation's keys are read on a memo hit too, when its function does not run", () => {
    const t = defineText(key("skill:test/READ.md"), "a");
    const fn = vi.fn(() => t().toUpperCase());
    withContentScope(liveScope(), () => derive("read-up", ["skill:test/READ.md"], fn));
    const warm = liveScope();
    withContentScope(warm, () => derive("read-up", ["skill:test/READ.md"], fn));
    expect(fn).toHaveBeenCalledTimes(1);
    expect([...warm.read!]).toEqual(["skill:test/READ.md"]);
  });

  it("a fallback derivation runs in a scope of its own that keeps nothing, and the request still has the keys", () => {
    const t = defineText(key("skill:test/READ_B.md"), "## ok");
    const parse = () => {
      if (!t().startsWith("## ")) throw new Error("no heading");
      return t();
    };
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    setSnapshot(snapshotOf(1, { "skill:test/READ_B.md": { v: "broken", base: null } }));
    const scope = liveScope();
    withContentScope(scope, () => derive("read-parse", ["skill:test/READ_B.md"], parse));
    expect([...scope.read!]).toEqual(["skill:test/READ_B.md"]);
    // Another request's scope starts empty: nothing leaked through the shared fallback scope.
    const next = liveScope();
    expect(next.read!.size).toBe(0);
    err.mockRestore();
  });

  it("listing the dynamic keys reads none of them; opening one does", () => {
    defineDynamic("workflow:test-read-a", { steps: [] });
    defineDynamic("workflow:test-read-b", { steps: [] });
    const scope = liveScope();
    withContentScope(scope, () => {
      expect(dynamicKeys("workflow:")).toEqual(
        expect.arrayContaining(["workflow:test-read-a", "workflow:test-read-b"])
      );
      expect(scope.read!.size).toBe(0);
      dynamicValue("workflow:test-read-a");
    });
    expect([...scope.read!]).toEqual(["workflow:test-read-a"]);
    __unregisterDynamicForTests("workflow:test-read-a");
    __unregisterDynamicForTests("workflow:test-read-b");
  });

  it("perf guard: a hot getter costs one Set add, and the Set never grows past the keys that exist", () => {
    const t = defineText(key("prompt:test.HOT"), "hot");
    const scope = liveScope();
    const reads = 200_000;
    const started = performance.now();
    withContentScope(scope, () => {
      for (let i = 0; i < reads; i += 1) t();
    });
    const ms = performance.now() - started;
    expect(scope.read!.size).toBe(1);
    // Generous for a loaded machine: 2.5 µs a read, the scope lookup included (it measures ~0.1 µs).
    expect(ms).toBeLessThan(reads * 0.0025);
  });
});
