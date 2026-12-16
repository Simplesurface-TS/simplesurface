/**
 * Decks S4b: before Moe changes a deck, an open editor's unsaved work is force-saved and waited for (bounded). The
 * Document Server's command service is faked: 0 a save is on its way, 4 nothing to save, 1 no such session.
 */
import { describe, expect, it } from "vitest";
import { flushEditor } from "../force-save.js";

/** A fake command service: what it answers for each key, and every call it got. */
function ds(answer: (key: string) => number) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ url, body });
    return new Response(JSON.stringify({ error: answer(String(body.key)) }), { status: 200 });
  }) as typeof fetch;
  return { fetchFn, calls };
}

const noWait = async () => undefined;

describe("saving an open editor's work before a change", () => {
  it("asks the session of the version now and the ones before, signed; nothing unsaved: none", async () => {
    const d = ds(() => 4);
    const r = await flushEditor("file1", {
      url: "https://docs.example.com",
      secret: "s3cret",
      fetch: d.fetchFn,
      readVersion: async () => 3,
      sleep: noWait,
    });
    expect(r).toBe("none");
    expect(d.calls.map((c) => c.body.key)).toEqual(["file1_v3", "file1_v2", "file1_v1"]);
    expect(d.calls[0]!.url).toBe("https://docs.example.com/coauthoring/CommandService.ashx");
    expect(d.calls[0]!.body.c).toBe("forcesave");
    expect(typeof d.calls[0]!.body.token).toBe("string");
  });

  it("unsaved work in a session opened before the last save: saved once the version moves", async () => {
    // The editor opened at v2; a save since made the file v3, so only the v2 key has a session with changes.
    const d = ds((k) => (k === "file1_v2" ? 0 : 1));
    let version = 3;
    let polls = 0;
    const r = await flushEditor("file1", {
      url: "https://docs.example.com",
      secret: "",
      fetch: d.fetchFn,
      readVersion: async () => version,
      sleep: async () => {
        if (++polls === 2) version = 4; // the save callback lands
      },
    });
    expect(r).toBe("saved");
    expect(polls).toBe(2);
  });

  it("walk 5 Nov b: a session opened before Moe's last change is not asked (its save is kept aside, never waited for)", async () => {
    // Moe's change left the file at v5; an editor still open on v3 holds the copy from before it. Asked, it would save
    // (kept aside, the version unmoved) and the change would wait out its bound and refuse to start.
    const d = ds((k) => (k === "file1_v3" ? 0 : 4));
    const r = await flushEditor("file1", {
      url: "https://docs.example.com",
      secret: "",
      fetch: d.fetchFn,
      readVersion: async () => 6,
      floor: 5,
      sleep: noWait,
    });
    expect(r).toBe("none");
    expect(d.calls.map((c) => c.body.key)).toEqual(["file1_v6", "file1_v5"]);
  });

  it("the save does not come in time: pending, after about 10 s of waiting", async () => {
    const d = ds(() => 0);
    let polls = 0;
    const r = await flushEditor("file1", {
      url: "https://docs.example.com",
      secret: "",
      fetch: d.fetchFn,
      readVersion: async () => 5,
      sleep: async () => {
        polls++;
      },
    });
    expect(r).toBe("pending");
    expect(polls).toBe(20); // 10 s at 500 ms
  });

  it("no Document Server configured, or one that doesn't answer: none", async () => {
    expect(await flushEditor("f", { url: "", secret: "", readVersion: async () => 1 })).toBe(
      "none"
    );
    const down = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    expect(
      await flushEditor("f", {
        url: "https://docs.example.com",
        secret: "",
        fetch: down,
        readVersion: async () => 1,
        sleep: noWait,
      })
    ).toBe("none");
  });
});
