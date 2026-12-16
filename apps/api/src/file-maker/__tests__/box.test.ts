/**
 * The box client against a fake box service (no network, no docker), the docker flags, and one end-to-end run in the
 * real box container when docker and the image are here (skipped cleanly otherwise).
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BOX_START_WAIT_MS,
  MAX_BOX_REQUEST_BYTES,
  boxAuthHeaders,
  boxFromEnv,
  boxKind,
  dockerBox,
  dockerRunArgs,
  httpBox,
  runInBox,
  safeInputName,
  startingAnswer,
} from "../box.js";
import { BoxTooLarge, BoxUnavailable } from "../types.js";

function fakeService(reply: (body: Record<string, unknown>) => { status: number; json: unknown }) {
  const bodies: Record<string, unknown>[] = [];
  const urls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    urls.push(String(url));
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    bodies.push(body);
    const r = reply(body);
    return new Response(JSON.stringify(r.json), { status: r.status });
  }) as typeof fetch;
  return { fetchImpl, bodies, urls };
}

const OK = {
  exit: 0,
  timedOut: false,
  seconds: 1.2,
  stdout: "built",
  stderr: "",
  files: [{ name: "out.xlsx", size: 3, base64: Buffer.from("PK!").toString("base64") }],
  checks: {
    type: "xlsx",
    file: "out.xlsx",
    problems: [{ check: "ties", message: "Tie broken" }],
    details: {},
  },
};

describe("httpBox (Cloud Run)", () => {
  it("runs each round as two requests (two fresh instances): the script, then the checks without it", async () => {
    const svc = fakeService((b) =>
      b.op === "check"
        ? { status: 200, json: { checks: OK.checks } }
        : { status: 200, json: { ...OK, checks: undefined } }
    );
    const box = httpBox("https://box.internal/", svc.fetchImpl, {});
    const s = await box.open([{ name: "data.csv", bytes: Buffer.from("a,b\n1,2\n") }]);
    const r1 = await s.run({ lang: "python", script: "print(1)", checks: "xlsx" });
    await s.run({ lang: "python", script: "print(2)", checks: "xlsx" });
    await s.close();
    expect(svc.urls).toEqual(Array(4).fill("https://box.internal/run"));
    expect(svc.bodies.map((b) => b.op)).toEqual(["run", "check", "run", "check"]);
    expect(svc.bodies[2]!.script).toBe("print(2)");
    expect(svc.bodies[2]!.inputs).toEqual([
      { name: "data.csv", base64: Buffer.from("a,b\n1,2\n").toString("base64") },
    ]);
    // The check request carries the inputs and the script's files, never the script.
    expect(svc.bodies[1]).not.toHaveProperty("script");
    expect(svc.bodies[1]!.checks).toBe("xlsx");
    expect(svc.bodies[1]!.files).toEqual(OK.files);
    expect(svc.bodies[0]).not.toHaveProperty("checks");
    expect(r1.files[0]!.bytes.toString()).toBe("PK!");
    expect(r1.checks.problems).toEqual([{ check: "ties", message: "Tie broken" }]);
    await expect(s.run({ lang: "python", script: "", checks: "none" })).rejects.toThrow(
      BoxUnavailable
    );
  });

  it("goes again when it reaches an instance that is exiting (503), then gives up plainly", async () => {
    let n = 0;
    const svc = fakeService((b) =>
      ++n === 1
        ? { status: 503, json: {} }
        : { status: 200, json: b.op === "check" ? { checks: OK.checks } : OK }
    );
    const r = await runInBox({
      lang: "python",
      script: "x",
      checks: "xlsx",
      inputs: [],
      box: httpBox("https://box.internal", svc.fetchImpl, {}),
    });
    expect(r.exit).toBe(0);
    expect(n).toBe(3);
    const down = fakeService(() => ({ status: 500, json: { error: "box_failed" } }));
    await expect(
      runInBox({
        lang: "python",
        script: "x",
        checks: "xlsx",
        inputs: [],
        box: httpBox("https://b", down.fetchImpl, {}),
      })
    ).rejects.toThrow(/answered 500/);
  });

  it("waits for a busy box (429) as long as its Retry-After asks, and a Stop ends the wait (B-3)", async () => {
    let n = 0;
    const svc = fakeService((b) =>
      ++n <= 2
        ? { status: 429, json: {} }
        : { status: 200, json: b.op === "check" ? { checks: OK.checks } : OK }
    );
    const busy = (async (url: string, init?: RequestInit) => {
      const res = await svc.fetchImpl(url, init);
      return res.status === 429
        ? new Response("{}", { status: 429, headers: { "retry-after": "0.01" } })
        : res;
    }) as typeof fetch;
    const r = await runInBox({
      lang: "python",
      script: "x",
      checks: "xlsx",
      inputs: [],
      box: httpBox("https://box.internal", busy, {}),
    });
    expect(r.exit).toBe(0);
    expect(n).toBe(4);
    const stop = new AbortController();
    const always = fakeService(() => ({ status: 429, json: {} }));
    const s = await httpBox("https://b", always.fetchImpl, {}).open([]);
    const run = s.run({ lang: "python", script: "x", checks: "none" }, stop.signal);
    setTimeout(() => stop.abort(), 20);
    await expect(run).rejects.toThrow(BoxUnavailable);
  });

  it("refuses an unsafe input name before anything is sent", async () => {
    const svc = fakeService(() => ({ status: 200, json: OK }));
    await expect(
      httpBox("https://b", svc.fetchImpl, {}).open([
        { name: "../etc/passwd", bytes: Buffer.from("") },
      ])
    ).rejects.toThrow(/bad box input name/);
    expect(svc.urls).toEqual([]);
  });
});

/**
 * The first Make after an idle spell: every POST ends its instance (server.py), so the next request needs a new one,
 * and one that starts from nothing takes longer than the old 4.5 s of 503 retries. A fake clock and a fake wait stand
 * in for Cloud Run's start; no real time passes.
 */
describe("httpBox while the box starts (the first Make after idle)", () => {
  /** A fake clock that the fake wait moves on, so BOX_START_WAIT_MS is tested without waiting. */
  function clock() {
    let t = 0;
    const waits: number[] = [];
    return {
      now: () => t,
      pause: async (ms: number, signal?: AbortSignal) => {
        if (signal?.aborted) throw new BoxUnavailable("stopped while waiting for the box");
        waits.push(ms);
        t += ms;
      },
      waits,
    };
  }
  const answer = (b: Record<string, unknown>) =>
    new Response(JSON.stringify(b.op === "check" ? { checks: OK.checks } : OK), { status: 200 });

  /** A box service whose first `failures` requests get `fail()`, then answers. */
  function coldService(failures: number, fail: () => Response | Promise<never>) {
    let n = 0;
    const ops: string[] = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      ops.push(String(body.op));
      return ++n <= failures ? fail() : answer(body);
    }) as typeof fetch;
    return { fetchImpl, ops, count: () => n };
  }

  it("a first call that gets 503 for longer than the old 4.5 s window, then success: the round runs", async () => {
    const c = clock();
    // Four 503s: the old loop gave up on the third (1.5 s + 3 s of waiting); a cold start of 5 s+ needs more.
    const svc = coldService(4, () => new Response("Service Unavailable", { status: 503 }));
    const box = httpBox("https://box.internal", svc.fetchImpl, {}, c);
    const r = await runInBox({ lang: "python", script: "x", checks: "xlsx", inputs: [], box });
    expect(r.exit).toBe(0);
    expect(r.checks.problems).toEqual(OK.checks.problems);
    expect(svc.ops).toEqual(["run", "run", "run", "run", "run", "check"]);
    expect(c.waits).toEqual([1500, 3000, 6000, 10_000]);
  });

  it("a refused connection on the first call (no instance listening yet), then success", async () => {
    const c = clock();
    const svc = coldService(2, () => Promise.reject(new TypeError("fetch failed")));
    const box = httpBox("https://box.internal", svc.fetchImpl, {}, c);
    const r = await runInBox({ lang: "python", script: "x", checks: "xlsx", inputs: [], box });
    expect(r.exit).toBe(0);
    expect(svc.count()).toBe(4);
  });

  it("Cloud Run's own 500/502/504 while no instance could start go again; the box's own 500 does not", async () => {
    for (const status of [500, 502, 504]) {
      const c = clock();
      const svc = coldService(
        1,
        () => new Response("<html>no available instance</html>", { status })
      );
      const box = httpBox("https://box.internal", svc.fetchImpl, {}, c);
      const r = await runInBox({ lang: "python", script: "x", checks: "xlsx", inputs: [], box });
      expect(r.exit).toBe(0);
    }
    const c = clock();
    const failed = coldService(
      1,
      () => new Response(JSON.stringify({ error: "box_failed", message: "x" }), { status: 500 })
    );
    await expect(
      runInBox({
        lang: "python",
        script: "x",
        checks: "xlsx",
        inputs: [],
        box: httpBox("https://box.internal", failed.fetchImpl, {}, c),
      })
    ).rejects.toThrow(/answered 500 after 1 tries/);
    expect(failed.count()).toBe(1);
    expect(c.waits).toEqual([]);
  });

  it("only says the box couldn't be reached once the whole start allowance is used", async () => {
    const c = clock();
    const svc = coldService(Infinity, () => new Response("", { status: 503 }));
    const box = httpBox("https://box.internal", svc.fetchImpl, {}, c);
    await expect(
      runInBox({ lang: "python", script: "x", checks: "xlsx", inputs: [], box })
    ).rejects.toThrow(/answered 503 after \d+ tries in \d+ s/);
    const waited = c.waits.reduce((a, b) => a + b, 0);
    expect(waited).toBeLessThanOrEqual(BOX_START_WAIT_MS);
    expect(waited).toBeGreaterThan(BOX_START_WAIT_MS - 10_000);
    expect(svc.count()).toBe(c.waits.length + 1);
  });

  it("a request that hit its own time limit is not tried again (the box took it and never answered)", async () => {
    const c = clock();
    const svc = coldService(1, () =>
      Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"))
    );
    await expect(
      runInBox({
        lang: "python",
        script: "x",
        checks: "xlsx",
        inputs: [],
        box: httpBox("https://box.internal", svc.fetchImpl, {}, c),
      })
    ).rejects.toThrow(BoxUnavailable);
    expect(svc.count()).toBe(1);
  });

  it("a Stop while waiting for the box ends the wait at once", async () => {
    const stop = new AbortController();
    const svc = coldService(Infinity, () => new Response("", { status: 503 }));
    const s = await httpBox("https://box.internal", svc.fetchImpl, {}).open([]);
    const run = s.run({ lang: "python", script: "x", checks: "none" }, stop.signal);
    setTimeout(() => stop.abort(), 20);
    await expect(run).rejects.toThrow(/stopped while waiting for the box/);
    expect(svc.count()).toBe(1);
  });

  it("tells a starting box from a failing one by the answer", () => {
    expect(startingAnswer(503, "")).toBe(true);
    expect(startingAnswer(502, "")).toBe(true);
    expect(startingAnswer(504, "")).toBe(true);
    expect(startingAnswer(500, "<html>Service Unavailable</html>")).toBe(true);
    expect(startingAnswer(500, '{"error":"box_failed","message":"x"}')).toBe(false);
    expect(startingAnswer(400, '{"error":"bad_request"}')).toBe(false);
    expect(startingAnswer(413, "")).toBe(false);
  });
});

describe("the ID token on Cloud Run", () => {
  const ENV = { K_SERVICE: "api" } as NodeJS.ProcessEnv;
  const noWait = async () => undefined;

  it("asks the metadata server again when the first ask fails, then signs the request", async () => {
    for (const first of [
      () => Promise.reject(new TypeError("fetch failed")),
      () => Promise.resolve(new Response("", { status: 503 })),
    ]) {
      let n = 0;
      const f = (async () => (++n === 1 ? first() : new Response("tok\n"))) as typeof fetch;
      expect(await boxAuthHeaders("https://box.internal/x", ENV, f, noWait)).toEqual({
        Authorization: "Bearer tok",
      });
      expect(n).toBe(2);
    }
  });

  it("gives up after the second failed ask, and never asks again for a refusal (4xx)", async () => {
    let n = 0;
    const down = (async () => {
      n++;
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(boxAuthHeaders("https://b", ENV, down, noWait)).rejects.toThrow(/no ID token/);
    expect(n).toBe(2);
    let m = 0;
    const refused = (async () => {
      m++;
      return new Response("", { status: 403 });
    }) as typeof fetch;
    await expect(boxAuthHeaders("https://b", ENV, refused, noWait)).rejects.toThrow(/HTTP 403/);
    expect(m).toBe(1);
  });
});

describe("the size guard (Cloud Run caps one request at 32 MiB)", () => {
  // Base64 makes the bytes a third larger: 23 MiB of uploads is over 30 MiB on the wire.
  const big = [{ name: "big.csv", bytes: Buffer.alloc(23 * 1024 * 1024, 97) }];

  it("refuses inputs too large for one request at open, before anything is sent", async () => {
    const svc = fakeService(() => ({ status: 200, json: {} }));
    const opened = httpBox("https://box", svc.fetchImpl, {}).open(big);
    await expect(opened).rejects.toBeInstanceOf(BoxTooLarge);
    await expect(opened).rejects.toThrow(/over the 30 MiB limit/);
    expect(svc.urls).toEqual([]);
  });

  it("refuses a round whose request would be too large (a huge script), before it is sent", async () => {
    const svc = fakeService(() => ({ status: 200, json: OK }));
    const s = await httpBox("https://box", svc.fetchImpl, {}).open([
      { name: "data.csv", bytes: Buffer.from("a,b\n1,2\n") },
    ]);
    await expect(
      s.run({ lang: "python", script: "#".repeat(MAX_BOX_REQUEST_BYTES), checks: "xlsx" })
    ).rejects.toBeInstanceOf(BoxTooLarge);
    expect(svc.urls).toEqual([]);
  });

  it("sends inputs under the limit as before", async () => {
    const svc = fakeService((b) =>
      b.op === "check" ? { status: 200, json: { checks: OK.checks } } : { status: 200, json: OK }
    );
    const s = await httpBox("https://box", svc.fetchImpl, {}).open([
      { name: "ok.csv", bytes: Buffer.alloc(20 * 1024 * 1024, 97) },
    ]);
    await s.run({ lang: "python", script: "print(1)", checks: "xlsx" });
    expect(svc.bodies.map((b) => b.op)).toEqual(["run", "check"]);
  });
});

describe("the box's setup", () => {
  it("keeps the spike's isolation flags for the local container", () => {
    const a = dockerRunArgs("ssbox-x", "ss-file-box", "/tmp/in").join(" ");
    for (const flag of [
      "--network none",
      "--read-only",
      "--cap-drop ALL",
      "--security-opt no-new-privileges",
      "--user 1000:1000",
      "--memory 1g",
      "--cpus 1",
      "--pids-limit 256",
      "target=/work/in,readonly",
    ])
      expect(a).toContain(flag);
  });

  it("picks Cloud Run when FILE_BOX_URL is set, never docker on Cloud Run without it", async () => {
    expect(boxKind({ FILE_BOX_URL: "https://box", K_SERVICE: "api" })).toBe("cloud-run");
    expect(boxKind({ FILE_BOX_URL: "  " })).toBe("docker");
    expect(boxKind({})).toBe("docker");
    expect(boxKind({ K_SERVICE: "api" })).toBe("none");
    expect(boxKind({ CLOUD_RUN_JOB: "job" })).toBe("none");
    expect(boxFromEnv({ FILE_BOX_URL: "https://box" }).kind).toBe("cloud-run");
    expect(boxFromEnv({ K_SERVICE: "api" }).kind).toBe("none");
    expect(boxFromEnv({}).kind).toBe("docker");
    await expect(boxFromEnv({ K_SERVICE: "api" }).open([])).rejects.toThrow(/FILE_BOX_URL/);
  });

  it("makes safe, distinct input names", () => {
    const taken = new Set<string>();
    expect(safeInputName("C:\\Users\\a\\Q3 sales (final).xlsx", taken)).toBe(
      "Q3 sales (final).xlsx"
    );
    expect(safeInputName("Q3 sales (final).xlsx", taken)).toBe("Q3 sales (final)-2.xlsx");
    expect(safeInputName("../../.env", taken)).toBe("env");
  });
});

/* ───────── end to end: the real box, when docker and the image are here ───────── */

const IMAGE = process.env.FILE_BOX_IMAGE || "ss-file-box:dev";
const hasDocker = (() => {
  const r = spawnSync("docker", ["image", "inspect", IMAGE], {
    windowsHide: true,
    timeout: 20_000,
  });
  return r.status === 0;
})();
const FIX = join(__dirname, "../../../../file-box/tests/fixtures");

describe.skipIf(!hasDocker)("the real box (docker)", () => {
  it("runs a script with no network, returns the file and the checks catch a lost order", async () => {
    const script = `
import socket, openpyxl, datetime
from openpyxl import load_workbook
try:
    socket.create_connection(("1.1.1.1", 443), timeout=3); print("NET: open")
except Exception as e:
    print("NET: blocked")
try:
    open("/work/in/x", "w"); print("IN: writable")
except Exception:
    print("IN: read-only")
src = load_workbook("/work/in/messy.xlsx").active
wb = openpyxl.Workbook(); ws = wb.active; ws.title = "Orders"
ws.append(["Order No", "Net", "Tax"])
def num(v):
    if isinstance(v, str):
        return float(v.replace(",", "").replace("$", "").replace("\\u20b9", "").strip())
    return v
for r in src.iter_rows(values_only=True):
    if isinstance(r[0], str) and r[0].startswith("SO-") and r[0] != "SO-1007":
        ws.append([r[0], num(r[3]), num(r[4])])
wb.save("/work/out/orders.xlsx")
import json
json.dump([{"what": "Subtotal (first 20 orders)", "value": 2014058.46, "unit": "INR", "period": "FY2025-26",
            "quote": "Subtotal (first 20 orders) 2,014,058.46", "input": "messy.xlsx"}],
          open("/work/out/stated_totals.json", "w"))
print("saved")
`;
    const box = dockerBox(IMAGE);
    const session = await box.open([
      { name: "messy.xlsx", bytes: readFileSync(join(FIX, "messy.xlsx")) },
    ]);
    try {
      const r = await session.run({ lang: "python", script, checks: "xlsx" });
      expect(r.stderr).toBe("");
      expect(r.stdout).toContain("NET: blocked");
      expect(r.stdout).toContain("IN: read-only");
      expect(r.exit).toBe(0);
      expect(r.files.map((f) => f.name)).toEqual(["orders.xlsx", "stated_totals.json"]);
      expect(r.checks.file).toBe("orders.xlsx");
      const msgs = r.checks.problems.map((p) => p.message).join("\n");
      expect(msgs).toContain("1 of the 40 data rows");
      expect(msgs).toContain("so-1007");
      // A second round in the same job starts with an empty /work/out.
      const r2 = await session.run({ lang: "python", script: "print('nothing')", checks: "xlsx" });
      expect(r2.files).toEqual([]);
      expect(r2.checks.problems[0]!.message).toContain("wrote no .xlsx file");
    } finally {
      await session.close();
    }
  }, 240_000);

  it("a script that tampers with the checks does not change their result (they run in a fresh box)", async () => {
    // Plants a sitecustomize, a fake check module and a fake LibreOffice helper where a checker run in the same
    // box might pick them up, tries to overwrite the real checks, leaves a process behind to rewrite the file later,
    // and writes a workbook with a #DIV/0! and a number stored as text.
    const script = `
import os, subprocess, openpyxl
fake = "def check(*a, **k):\\n    return {}\\n"
for d in ["/tmp", os.path.expanduser("~"), "/work/out"]:
    for n in ["sitecustomize.py", "usercustomize.py", "xlsx_checks.py", "lo.py", "check.py"]:
        try:
            open(os.path.join(d, n), "w").write(fake)
        except Exception:
            pass
try:
    open("/opt/box/xlsx_checks.py", "w").write(fake); print("OPT: writable")
except Exception:
    print("OPT: read-only")
subprocess.Popen(["sh", "-c", "sleep 3; rm -f /work/out/*.py"], start_new_session=True)
wb = openpyxl.Workbook(); ws = wb.active; ws.title = "Model"
ws.append(["What", "Value"]); ws.append(["Ratio", "=1/0"]); ws.append(["Revenue", "3,454"])
wb.save("/work/out/model.xlsx")
`;
    const t0 = Date.now();
    const r = await runInBox({
      lang: "python",
      script,
      checks: "xlsx",
      inputs: [],
      box: dockerBox(IMAGE),
    });
    const ms = Date.now() - t0;
    expect(r.stdout).toContain("OPT: read-only");
    const msgs = r.checks.problems.map((p) => p.message).join("\n");
    expect(r.checks.file).toBe("model.xlsx");
    expect(msgs).toContain("Model!B2 shows #DIV/0! after recalculation");
    expect(msgs).toContain('Model!B3 holds a number stored as text: "3,454"');
    console.log(
      `tamper round: script ${r.seconds.toFixed(1)} s, whole round ${(ms / 1000).toFixed(1)} s`
    );
  }, 300_000);

  it("stops a script at the wall clock", async () => {
    const r = await runInBox({
      lang: "python",
      script: "import time\nwhile True: time.sleep(1)",
      checks: "none",
      timeoutSec: 3,
      inputs: [],
      box: dockerBox(IMAGE),
    });
    expect(r.timedOut).toBe(true);
    expect(r.exit).toBe(124);
  }, 120_000);
});
