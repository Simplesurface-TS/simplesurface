/**
 * The box client (apps/file-box/README.md). Two drivers, one interface (types.ts BoxDriver / BoxSession):
 *
 *   docker     (local; FILE_BOX_URL unset) one fresh container per file job, with the spike's proven flags: no network,
 *              read-only root, tmpfs /tmp and /work/out, 1 GB, 1 CPU, 256 pids, no capabilities, no new privileges,
 *              uid 1000, the inputs bind-mounted read-only. Each round runs with `docker exec`; every process of the
 *              box user is killed after the script and after the checks; close() removes the container.
 *   cloud-run  (FILE_BOX_URL set) each round is one POST /run to the private service, which serves that one request
 *              and exits, so every round gets a fresh instance (README "Threat model"). Signed with a Google ID token
 *              on Cloud Run (the API's service account holds run.invoker on the box only).
 *
 * The box never fetches anything: inputs go in, files and check results come back. No key, token or env var of the
 * API's is passed to it (the docker CLI itself gets only what it needs to find the daemon).
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  BoxTooLarge,
  BoxUnavailable,
  type BoxChecks,
  type BoxDriver,
  type BoxFile,
  type BoxInput,
  type BoxProblem,
  type BoxRound,
  type BoxRun,
  type BoxSession,
} from "./types.js";

export const SCRIPT_TIMEOUT_SEC = 90;
const CHECK_TIMEOUT_SEC = 240;
/** The file names a box accepts (box/check.py and box/server.py keep the same rule): safe on every OS. */
export const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._()&,'+-]{0,150}$/;

/** A safe input file name ("Q3 sales (final).xlsx" stays; paths and odd characters go). */
export function safeInputName(name: string, taken: Set<string> = new Set()): string {
  const base =
    (name.split(/[\\/]/).pop() ?? "")
      .replace(/[^A-Za-z0-9 ._()-]+/g, "-")
      .replace(/^[^A-Za-z0-9]+/, "")
      .slice(0, 100) || "input";
  let out = base;
  for (let i = 2; taken.has(out.toLowerCase()); i++) {
    const dot = base.lastIndexOf(".");
    out = dot > 0 ? `${base.slice(0, dot)}-${i}${base.slice(dot)}` : `${base}-${i}`;
  }
  taken.add(out.toLowerCase());
  return out;
}

function checkInputs(inputs: BoxInput[]) {
  for (const f of inputs)
    if (!NAME.test(f.name)) throw new Error(`bad box input name: ${f.name.slice(0, 60)}`);
}

type Raw = {
  exit?: number | null;
  timedOut?: boolean;
  seconds?: number;
  stdout?: string;
  stderr?: string;
  files?: { name: string; base64: string }[];
  checks?: Partial<BoxChecks>;
  /** Files the script wrote that the box refused, with the exact reason (box/check.py rejected_outputs). */
  rejected?: { name: string; why: string }[];
};

/** The checks with the problems code's own finishing step found (BoxRound.finish) after them. */
function withFinish(checks: BoxChecks, finished?: { problems: BoxProblem[] }): BoxChecks {
  return finished?.problems.length
    ? { ...checks, problems: [...checks.problems, ...finished.problems] }
    : checks;
}

/** A refused output is never dropped silently: the model is told exactly why, as a problem of the round. */
export function withRejected(checks: BoxChecks, rejected: Raw["rejected"]): BoxChecks {
  if (!rejected?.length) return checks;
  return {
    ...checks,
    problems: [
      ...rejected.map((r) => ({
        check: "output",
        message: `${r.name} was not used: ${r.why}. Save it under a name of letters, digits, spaces and . _ ( ) & , ' + - only.`,
      })),
      ...checks.problems,
    ],
  };
}

function emptyChecks(type: BoxRound["checks"], message?: string): BoxChecks {
  return {
    type,
    file: null,
    problems: message ? [{ check: "checker", message }] : [],
    details: {},
  };
}

export function toBoxRun(raw: Raw, type: BoxRound["checks"]): BoxRun {
  const files: BoxFile[] = (raw.files ?? []).map((f) => ({
    name: f.name,
    bytes: Buffer.from(f.base64, "base64"),
  }));
  const c = raw.checks;
  return {
    exit: raw.exit ?? null,
    timedOut: !!raw.timedOut,
    seconds: raw.seconds ?? 0,
    stdout: raw.stdout ?? "",
    stderr: raw.stderr ?? "",
    files,
    checks: c
      ? {
          type: (c.type as BoxChecks["type"]) ?? type,
          file: c.file ?? null,
          problems: Array.isArray(c.problems) ? c.problems : [],
          details: c.details ?? {},
        }
      : emptyChecks(type, "The checks returned nothing."),
  };
}

const tail = (s: string, n = 4096) =>
  s.length <= n ? s : `[...${s.length - n} chars cut...]\n${s.slice(-n)}`;

/* ───────────────────────── docker (local) ───────────────────────── */

/** Only what the docker CLI needs to find the daemon: never the API's keys. */
function dockerEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of [
    "PATH",
    "Path",
    "SystemRoot",
    "USERPROFILE",
    "HOME",
    "APPDATA",
    "LOCALAPPDATA",
    "ProgramData",
    "TEMP",
    "TMP",
    "DOCKER_HOST",
    "DOCKER_CONFIG",
    "DOCKER_CONTEXT",
  ])
    if (process.env[k]) env[k] = process.env[k];
  return env;
}

type Exec = { code: number | null; stdout: string; stderr: string; seconds: number };

function docker(
  args: string[],
  opts: { stdin?: string; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<Exec> {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn("docker", args, {
        env: dockerEnv(),
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (e) {
      reject(new BoxUnavailable(`docker could not start: ${(e as Error).message}`));
      return;
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => err.push(d));
    const kill = () => child.kill("SIGKILL");
    const timer = opts.timeoutMs ? setTimeout(kill, opts.timeoutMs) : null;
    opts.signal?.addEventListener("abort", kill, { once: true });
    child.on("error", (e: NodeJS.ErrnoException) => {
      if (timer) clearTimeout(timer);
      reject(
        e.code === "ENOENT"
          ? new BoxUnavailable("docker is not installed here")
          : new BoxUnavailable(`docker failed: ${e.message}`)
      );
    });
    child.on("close", (code: number | null) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", kill);
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        seconds: (Date.now() - t0) / 1000,
      });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(opts.stdin ?? "");
  });
}

/** The spike's proven flags (spikes/file-sandbox/harness/box.mjs), plus tmpfs out so nothing lands on the host. */
export function dockerRunArgs(name: string, image: string, inDir: string): string[] {
  return [
    "run",
    "-d",
    "--rm",
    "--name",
    name,
    "--network",
    "none",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,exec,size=256m,mode=1777",
    "--tmpfs",
    "/work/out:rw,size=256m,uid=1000,gid=1000,mode=0755",
    "--memory",
    "1g",
    "--memory-swap",
    "1g",
    "--cpus",
    "1",
    "--pids-limit",
    "256",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--user",
    "1000:1000",
    "--mount",
    `type=bind,source=${inDir},target=/work/in,readonly`,
    image,
    "sleep",
    "infinity",
  ];
}

/** The check box's flags: the same isolation, the inputs and the files to check both read-only, no script. */
export function dockerCheckArgs(
  name: string,
  image: string,
  inDir: string,
  outDir: string
): string[] {
  return [
    "run",
    "--rm",
    "--name",
    name,
    "--network",
    "none",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,exec,size=256m,mode=1777",
    "--memory",
    "1g",
    "--memory-swap",
    "1g",
    "--cpus",
    "1",
    "--pids-limit",
    "256",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--user",
    "1000:1000",
    "--mount",
    `type=bind,source=${inDir},target=/work/in,readonly`,
    "--mount",
    `type=bind,source=${outDir},target=/work/out,readonly`,
  ];
}

/**
 * Runs the checks in a fresh container that only ever holds the inputs and the files to check (never the script), then
 * removes it. The files are written by the API to a new host folder under their (checked) names.
 */
async function dockerChecks(
  image: string,
  inDir: string,
  jobDir: string,
  kind: BoxRound["checks"],
  files: { name: string; base64: string }[],
  signal?: AbortSignal
): Promise<BoxChecks> {
  const outDir = await mkdtemp(join(jobDir, "check-"));
  const name = `ssbox-check-${randomBytes(6).toString("hex")}`;
  try {
    for (const f of files)
      if (NAME.test(f.name)) await writeFile(join(outDir, f.name), Buffer.from(f.base64, "base64"));
    const r = await docker(
      [
        ...dockerCheckArgs(name, image, inDir, outDir),
        image,
        "timeout",
        "-s",
        "KILL",
        String(CHECK_TIMEOUT_SEC),
        "python",
        "-I",
        "/opt/box/check.py",
        "check",
        kind,
      ],
      { timeoutMs: (CHECK_TIMEOUT_SEC + 60) * 1000, signal }
    );
    try {
      const parsed = JSON.parse(r.stdout) as { checks?: Partial<BoxChecks> };
      return toBoxRun({ checks: parsed.checks }, kind).checks;
    } catch {
      return emptyChecks(kind, `The checks failed: ${tail(r.stderr, 600)}`);
    }
  } finally {
    await docker(["rm", "-f", name], { timeoutMs: 30_000 }).catch(() => undefined);
    await rm(outDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

const KILL_ALL = ["sh", "-c", "kill -9 -1 2>/dev/null; true"];
const CLEAR = [
  "sh",
  "-c",
  "rm -rf /work/out/* /work/out/.[!.]* /tmp/* /tmp/.[!.]* 2>/dev/null; true",
];

export function dockerBox(image = process.env.FILE_BOX_IMAGE?.trim() || "ss-file-box"): BoxDriver {
  return {
    kind: "docker",
    async open(inputs, signal) {
      checkInputs(inputs);
      const dir = await mkdtemp(join(tmpdir(), "ssbox-"));
      const inDir = join(dir, "in");
      const name = `ssbox-${randomBytes(6).toString("hex")}`;
      let started = false;
      const close = async () => {
        if (started) {
          started = false;
          await docker(["rm", "-f", name], { timeoutMs: 30_000 }).catch(() => undefined);
        }
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      };
      try {
        await mkdir(inDir);
        for (const f of inputs) await writeFile(join(inDir, f.name), f.bytes);
        const up = await docker(dockerRunArgs(name, image, inDir), { timeoutMs: 60_000, signal });
        if (up.code !== 0)
          throw new BoxUnavailable(`the box did not start: ${tail(up.stderr, 600)}`);
        started = true;
      } catch (e) {
        await close();
        throw e;
      }
      const exec = (cmd: string[], o: { stdin?: string; timeoutMs?: number } = {}) =>
        docker(["exec", ...(o.stdin !== undefined ? ["-i"] : []), "-w", "/tmp", name, ...cmd], {
          ...o,
          signal,
        });
      let rounds = 0;
      const session: BoxSession = {
        async describeInputs() {
          if (!inputs.some((f) => /\.(xlsx|xlsm|pptx|pdf)$/i.test(f.name))) return {};
          const r = await exec(["python", "-I", "/opt/box/check.py", "describe"], {
            timeoutMs: (CHECK_TIMEOUT_SEC + 30) * 1000,
          });
          try {
            return JSON.parse(r.stdout) as Record<string, string>;
          } catch {
            return {};
          }
        },
        async run(round, roundSignal) {
          if (!started) throw new BoxUnavailable("the box is closed");
          if (rounds++ > 0) await exec(CLEAR, { timeoutMs: 30_000 });
          const t = Math.min(round.timeoutSec ?? SCRIPT_TIMEOUT_SEC, SCRIPT_TIMEOUT_SEC);
          const cmd =
            round.lang === "python"
              ? ["python", "-"]
              : /^\s*(import\s|export\s)/m.test(round.script)
                ? ["node", "--input-type=module", "-"]
                : ["node", "-"];
          const abort = () => void docker(["exec", name, ...KILL_ALL]).catch(() => undefined);
          roundSignal?.addEventListener("abort", abort, { once: true });
          try {
            const ran = await exec(["timeout", "-s", "KILL", String(t), ...cmd], {
              stdin: round.script,
              timeoutMs: (t + 30) * 1000,
            });
            await exec(KILL_ALL, { timeoutMs: 30_000 });
            roundSignal?.throwIfAborted();
            const timedOut = ran.code === 137 && ran.seconds >= t - 1;
            // The script's box hands back its files only. The checks run in a second, fresh box (below) that holds
            // the inputs and those files and nothing of the script, so the script cannot touch what judges it.
            const got = await exec(["python", "-I", "/opt/box/check.py", "collect", "none"], {
              timeoutMs: (CHECK_TIMEOUT_SEC + 30) * 1000,
            });
            await exec(KILL_ALL, { timeoutMs: 30_000 });
            let files: { name: string; base64: string }[] = [];
            let rejected: Raw["rejected"] = [];
            try {
              const parsed = JSON.parse(got.stdout) as Raw;
              files = parsed.files ?? [];
              rejected = parsed.rejected ?? [];
            } catch {
              files = [];
            }
            roundSignal?.throwIfAborted();
            const finished = round.finish?.(files);
            if (finished) files = finished.files;
            const checks = withFinish(
              withRejected(
                await dockerChecks(image, inDir, dir, round.checks, files, roundSignal),
                rejected
              ),
              finished
            );
            return toBoxRun(
              {
                files,
                checks,
                exit: timedOut ? 124 : ran.code,
                timedOut,
                seconds: ran.seconds,
                stdout: tail(ran.stdout),
                stderr: tail(ran.stderr),
              },
              round.checks
            );
          } finally {
            roundSignal?.removeEventListener("abort", abort);
          }
        },
        async sheet(ops) {
          if (!started) throw new BoxUnavailable("the box is closed");
          const r = await exec(["timeout", "-s", "KILL", "60", "node", "/opt/box/sheet_ops.mjs"], {
            stdin: JSON.stringify({ book: "/work/in/book.xlsx", ops }),
            timeoutMs: 90_000,
          });
          await exec(KILL_ALL, { timeoutMs: 30_000 });
          try {
            return JSON.parse(r.stdout) as unknown;
          } catch {
            return { ok: false, why: `the engine stopped: ${tail(r.stderr, 300)}` };
          }
        },
        close,
      };
      return session;
    },
  };
}

/* ───────────────────────── Cloud Run ───────────────────────── */

const METADATA_IDENTITY_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";

/** On Cloud Run: a Google-signed ID token for the box's URL (the API's service account holds run.invoker on it).
 *  Locally: no header. The same scheme as engine-runs/free-form.ts loopAuthHeaders. */
export async function boxAuthHeaders(
  baseUrl: string,
  env: NodeJS.ProcessEnv,
  fetchImpl: typeof fetch,
  pause: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
): Promise<Record<string, string>> {
  if (!env.CLOUD_RUN_JOB && !env.K_SERVICE) return {};
  const audience = new URL(baseUrl).origin;
  // Asked twice: a metadata server that drops or fails one ask (5xx) is not a box that is down.
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetchImpl(`${METADATA_IDENTITY_URL}?audience=${encodeURIComponent(audience)}`, {
        headers: { "Metadata-Flavor": "Google" },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      if (attempt < 1) {
        await pause(1000);
        continue;
      }
      throw new BoxUnavailable(`no ID token for the box: ${(e as Error).message}`);
    }
    if (res.status >= 500 && attempt < 1) {
      await res.text().catch(() => "");
      await pause(1000);
      continue;
    }
    if (!res.ok)
      throw new BoxUnavailable(`no ID token for the box: metadata server HTTP ${res.status}`);
    return { Authorization: `Bearer ${(await res.text()).trim()}` };
  }
}

/**
 * Most bytes one request to the box service may carry. Cloud Run refuses an HTTP/1 request over 32 MiB, and every
 * request carries the uploads as base64 (a third larger than the files), so a request is held under 30 MiB.
 */
export const MAX_BOX_REQUEST_BYTES = 30 * 1024 * 1024;

/** The request body as sent, or BoxTooLarge before anything is sent when Cloud Run would refuse it. */
export function boxRequestBody(body: object): string {
  const json = JSON.stringify(body);
  const bytes = Buffer.byteLength(json);
  if (bytes > MAX_BOX_REQUEST_BYTES)
    throw new BoxTooLarge(
      `the box request is ${(bytes / 1024 / 1024).toFixed(1)} MiB, over the ${MAX_BOX_REQUEST_BYTES / 1024 / 1024} MiB limit`
    );
  return json;
}

/** How many times a request waits for a busy box (429) before the job says the box couldn't be reached. */
const BUSY_TRIES = 6;

/**
 * How long, in all, one request keeps going again while the box is starting (see `startingAnswer`) before the job says
 * the box couldn't be reached. Every POST ends its instance (server.py), so the next request needs a new one; when that
 * instance must start from nothing (after an idle spell, or on a host without the image) the start alone was measured at
 * 5 s (FILE-BOX-DEPLOY-NOTES.md "Per request"), longer than the 4.5 s the old two tries covered. 45 s covers a cold
 * start with room to spare and is still small next to a round.
 */
export const BOX_START_WAIT_MS = 45_000;
/** The waits between tries while the box starts: 1.5 s doubling, at most 10 s each. */
const startPauseMs = (tries: number) => Math.min(1500 * 2 ** tries, 10_000);
/** The time limit of one request: the checks' own limit and room for a cold start and the transfer. */
const REQUEST_TIMEOUT_MS = (CHECK_TIMEOUT_SEC + 150) * 1000;

/** A wait before the next try: cut short by a Stop. */
function boxPause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new BoxUnavailable("stopped while waiting for the box"));
    const t = setTimeout(done, ms);
    function done() {
      signal?.removeEventListener("abort", stop);
      resolve();
    }
    function stop() {
      clearTimeout(t);
      reject(new BoxUnavailable("stopped while waiting for the box"));
    }
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/**
 * Whether an answer means no instance was ready to take the request (so going again is safe and nothing ran), as
 * opposed to the box itself failing. 503: the request reached the instance that is exiting after the last request, or
 * none was up yet. 502/504: Cloud Run's front end, never the box. 500: Cloud Run's front end says this when no instance
 * could start in time; the box's own 500 is JSON with `error: "box_failed"` (server.py) and is a real failure.
 */
export function startingAnswer(status: number, text: string): boolean {
  if (status === 502 || status === 503 || status === 504) return true;
  if (status !== 500) return false;
  try {
    const j = JSON.parse(text) as { error?: unknown };
    return !(j && typeof j === "object" && "error" in j);
  } catch {
    return true;
  }
}

type HttpBoxOptions = {
  /** Tests: the wait between tries (default: a real wait, cut short by a Stop). */
  pause?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Tests: the clock that bounds BOX_START_WAIT_MS. */
  now?: () => number;
};

export function httpBox(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
  env: NodeJS.ProcessEnv = process.env,
  opts: HttpBoxOptions = {}
): BoxDriver {
  const url = baseUrl.replace(/\/+$/, "");
  const pause = opts.pause ?? boxPause;
  const now = opts.now ?? Date.now;
  const post = async (body: object, signal?: AbortSignal): Promise<Record<string, unknown>> => {
    const payload = boxRequestBody(body);
    const headers = {
      "Content-Type": "application/json",
      ...(await boxAuthHeaders(url, env, fetchImpl, pause)),
    };
    const startedAt = now();
    let starting = 0;
    let busy = 0;
    /** Going again while the box starts, within BOX_START_WAIT_MS; false once that time is used up. */
    const waitForStart = async () => {
      const ms = startPauseMs(starting);
      if (now() - startedAt + ms > BOX_START_WAIT_MS) return false;
      starting++;
      await pause(ms, signal);
      return true;
    };
    const tries = () =>
      `after ${starting + busy + 1} tries in ${Math.round((now() - startedAt) / 1000)} s`;
    for (;;) {
      let res: Response;
      try {
        res = await fetchImpl(`${url}/run`, {
          method: "POST",
          headers,
          body: payload,
          signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
            : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (e) {
        const err = e as Error;
        // A Stop, or the request's own time limit (the box took the request and never answered): not a start.
        if (signal?.aborted || err.name === "TimeoutError")
          throw new BoxUnavailable(`the box did not answer: ${err.message}`);
        // Refused or reset before any answer (the instance closed its socket, or none was up yet): go again.
        if (await waitForStart()) continue;
        throw new BoxUnavailable(`the box did not answer ${tries()}: ${err.message}`);
      }
      // Every box instance is busy (B-3, A3-S9: the fourth job at once): wait for one to free up, as long as its
      // Retry-After asks or 4 s doubling (at most 30 s a wait, about 2 minutes in all), never past a Stop.
      if (res.status === 429 && busy < BUSY_TRIES) {
        await res.text().catch(() => "");
        const asked = Number(res.headers.get("retry-after")) * 1000;
        await pause(Math.min(asked > 0 ? asked : 4000 * 2 ** busy, 30_000), signal);
        busy++;
        continue;
      }
      const text = await res.text().catch(() => "");
      if (!res.ok && startingAnswer(res.status, text) && (await waitForStart())) continue;
      if (!res.ok)
        throw new BoxUnavailable(
          `the box answered ${res.status} ${tries()}: ${text.slice(0, 300)}`
        );
      return JSON.parse(text) as Record<string, unknown>;
    }
  };
  return {
    kind: "cloud-run",
    async open(inputs) {
      checkInputs(inputs);
      const wire = inputs.map((f) => ({ name: f.name, base64: f.bytes.toString("base64") }));
      // Every request carries the inputs: too many bytes for one request fails here, before anything is sent.
      boxRequestBody({ op: "check", checks: "xlsx", inputs: wire, files: [] });
      let open = true;
      return {
        async describeInputs() {
          if (!inputs.some((f) => /\.(xlsx|xlsm|pptx|pdf)$/i.test(f.name))) return {};
          const r = await post({ op: "describe", inputs: wire });
          return (r.describe as Record<string, string>) ?? {};
        },
        async run(round, signal) {
          if (!open) throw new BoxUnavailable("the box is closed");
          // Two requests, so two fresh instances: the script runs in one and returns its files; the checks run in
          // the other, which gets the inputs and those files, never the script.
          const { checks: kind, finish, ...script } = round;
          const r = (await post({ op: "run", inputs: wire, ...script }, signal)) as Raw;
          const finished = finish?.(r.files ?? []);
          const files = finished?.files ?? r.files ?? [];
          const c = (await post({ op: "check", checks: kind, inputs: wire, files }, signal)) as {
            checks?: Partial<BoxChecks>;
          };
          const run = toBoxRun({ ...r, files, checks: c.checks }, kind);
          return { ...run, checks: withFinish(withRejected(run.checks, r.rejected), finished) };
        },
        async sheet(ops, signal) {
          if (!open) throw new BoxUnavailable("the box is closed");
          const r = await post({ op: "sheet", inputs: wire, ops }, signal);
          return r.sheet;
        },
        async close() {
          open = false;
        },
      };
    },
  };
}

export type BoxKind = "docker" | "cloud-run" | "none";

/**
 * The one place that decides which box this server has (read from the env on each call): the private Cloud Run
 * service when FILE_BOX_URL is set; none on Cloud Run without it (docker never runs there); else docker here.
 */
export function boxKind(env: NodeJS.ProcessEnv = process.env): BoxKind {
  if (env.FILE_BOX_URL?.trim()) return "cloud-run";
  if (env.K_SERVICE || env.CLOUD_RUN_JOB) return "none";
  return "docker";
}

/** The box this server uses, as boxKind decides. */
export function boxFromEnv(env: NodeJS.ProcessEnv = process.env): BoxDriver {
  const kind = boxKind(env);
  if (kind === "cloud-run") return httpBox(env.FILE_BOX_URL!.trim(), fetch, env);
  if (kind === "none")
    return {
      kind: "none",
      open: () => Promise.reject(new BoxUnavailable("FILE_BOX_URL is not set on this server")),
    };
  return dockerBox(env.FILE_BOX_IMAGE?.trim() || undefined);
}

/** One script in a fresh box: open, run, close. */
export async function runInBox(
  args: BoxRound & { inputs: BoxInput[]; box?: BoxDriver; signal?: AbortSignal }
): Promise<BoxRun> {
  const { inputs, box = boxFromEnv(), signal, ...round } = args;
  const session = await box.open(inputs, signal);
  try {
    return await session.run(round, signal);
  } finally {
    await session.close();
  }
}

/** A fresh box for one file job (all its rounds), from this server's driver; close() destroys it. */
export function openBox(inputs: BoxInput[], signal?: AbortSignal): Promise<BoxSession> {
  return boxFromEnv().open(inputs, signal);
}
