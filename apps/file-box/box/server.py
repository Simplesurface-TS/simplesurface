"""server.py: the box on Cloud Run. ONE request per process, then the process exits and Cloud Run discards the instance.

  GET  /health    {"ok": true}  (the API's health check, box-health.ts; runs nothing, does not use up the request)
  GET  /healthz   the same, kept for local use only: Cloud Run's front end reserves paths ending in "z" and answers
                  /healthz with its own 404, so on Cloud Run it never reaches this server
  POST /run       {op: "run", lang: "python"|"node", script, inputs: [{name, base64}], timeoutSec?}
                    -> {exit, timedOut, seconds, stdout, stderr, files: [{name, size, base64}]}  (no checks here)
                  {op: "check", checks: "xlsx"|"pptx"|"none", inputs, files: [{name, base64}]}  -> {checks}
                    (sent to a fresh instance: the files to check and the inputs, never a script)
                  {op: "describe", inputs}  -> {describe: {name: structure}}
                  {op: "sheet", inputs: [book.xlsx], ops}  -> {sheet: {ok, base64, names} | {ok: false, why}}
                    (Moe's change to a simplesheet, applied by the sheets engine: box/sheet_ops.mjs)

The server runs as root only so it can drop privileges: the script and the checks run as uid 1000 ("box") in a new
session, with CPU, file-size, process and open-file limits, an empty environment and a 90 s wall clock. The server's
own files (/opt/box) are root-owned and read-only to the box user; /work/in is written by root and read-only to it.
After the script, every process of uid 1000 is killed before the checks run, and again after them. The listening
socket is closed as soon as the one request is accepted, so no second request can reach this instance.

Nothing here holds a key: the service runs with a service account that has no roles, no secrets and no egress.
"""
import base64, json, os, pathlib, re, resource, shutil, signal, subprocess, sys, time
from http.server import BaseHTTPRequestHandler, HTTPServer

BOX_UID = BOX_GID = 1000
WORK = pathlib.Path(os.environ.get("BOX_WORK", "/work"))
MAX_BODY = 64 * 1024 * 1024
SCRIPT_TIMEOUT = 90
CHECK_TIMEOUT = 240
SHEET_TIMEOUT = 60
TAIL = 4096
# The file names a box accepts (the same rule as check.py and the API's box.ts): safe on Linux, macOS and Windows.
NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._()&,'+\-]{0,150}$")
ENV = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": "/tmp", "TMPDIR": "/tmp", "LANG": "C.UTF-8",
       "NODE_PATH": "/opt/node_modules", "MPLCONFIGDIR": "/tmp/mpl", "PYTHONDONTWRITEBYTECODE": "1"}


def tail(s):
    return s if len(s) <= TAIL else f"[...{len(s) - TAIL} chars cut...]\n" + s[-TAIL:]


def demote(cpu_seconds):
    def fn():
        os.setsid()
        resource.setrlimit(resource.RLIMIT_CPU, (cpu_seconds, cpu_seconds))
        resource.setrlimit(resource.RLIMIT_FSIZE, (200 * 1024 * 1024,) * 2)
        resource.setrlimit(resource.RLIMIT_NOFILE, (512, 512))
        resource.setrlimit(resource.RLIMIT_NPROC, (256, 256))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        if os.getuid() == 0:
            os.setgroups([])
            os.setgid(BOX_GID)
            os.setuid(BOX_UID)
        os.umask(0o022)
    return fn


def kill_box():
    """Kills every process of the box user (kill(-1) as that user reaches all of them but itself)."""
    if os.getuid() != 0:
        return
    pid = os.fork()
    if pid == 0:
        try:
            os.setgid(BOX_GID)
            os.setuid(BOX_UID)
            os.kill(-1, signal.SIGKILL)
        finally:
            os._exit(0)
    os.waitpid(pid, 0)


def run(cmd, stdin, timeout, cpu):
    t0 = time.time()
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd="/tmp",
                         env=ENV, preexec_fn=demote(cpu), close_fds=True)
    timed_out = False
    try:
        out, err = p.communicate(stdin, timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        kill_box()
        out, err = p.communicate()
    kill_box()
    return p.returncode, timed_out, out.decode("utf-8", "replace"), err.decode("utf-8", "replace"), time.time() - t0


def write_files(folder, files, label):
    for f in files or []:
        name = str(f.get("name", ""))
        if not NAME.match(name) or name in (".", ".."):
            raise ValueError(f"bad {label} name: {name[:60]!r}")
        p = folder / name
        p.write_bytes(base64.b64decode(f.get("base64", "")))
        p.chmod(0o444)
    folder.chmod(0o555)


def prepare(inputs, outputs=None):
    """/work/in holds the inputs (read-only to the box user). /work/out is the script's to write; on a check request
    it instead holds the files to check, written by root and read-only to the box user."""
    if WORK.exists():
        shutil.rmtree(WORK, ignore_errors=True)
    (WORK / "in").mkdir(parents=True)
    (WORK / "out").mkdir()
    write_files(WORK / "in", inputs, "input")
    if outputs is not None:
        write_files(WORK / "out", outputs, "file")
        return
    if os.getuid() == 0:
        os.chown(WORK / "out", BOX_UID, BOX_GID)
    (WORK / "out").chmod(0o700 if os.getuid() == 0 else 0o777)
    # /tmp starts empty for the box user: a fresh instance has nothing there, and nothing else ever ran here.


def script_cmd(lang, script):
    if lang == "python":
        return ["python", "-"]
    if re.search(r"^\s*(import\s|export\s)", script, re.M):
        return ["node", "--input-type=module", "-"]
    return ["node", "-"]


def handle(body):
    op = body.get("op", "run")
    if op == "check":
        # The check box: a fresh instance that only ever sees the inputs and the files to check, never a script.
        kind = body.get("checks", "none")
        if kind not in ("xlsx", "pptx", "none"):
            raise ValueError("checks must be xlsx, pptx or none")
        prepare(body.get("inputs"), body.get("files") or [])
        code, _, out, err, _ = run([sys.executable, "-I", "/opt/box/check.py", "check", kind], b"", CHECK_TIMEOUT,
                                   CHECK_TIMEOUT)
        try:
            return json.loads(out)
        except ValueError:
            return {"checks": {"type": kind, "file": None, "details": {},
                               "problems": [{"check": "checker", "message": f"The checks failed: {tail(err)[-600:]}"}]}}
    if op == "sheet":
        # Moe's change to a simplesheet (box/sheet_ops.mjs): the engine applies one batch of ops to the one workbook in
        # the inputs and returns the changed file. No script of the model's ever runs here.
        prepare(body.get("inputs"), [])
        req = json.dumps({"book": "/work/in/book.xlsx", "ops": body.get("ops") or []}).encode()
        code, timed_out, out, err, secs = run(["node", "/opt/box/sheet_ops.mjs"], req, SHEET_TIMEOUT, SHEET_TIMEOUT)
        try:
            got = json.loads(out)
        except ValueError:
            got = {"ok": False, "why": f"the engine stopped: {tail(err)[-300:]}" if not timed_out else "the engine timed out"}
        return {"sheet": got, "seconds": round(secs, 2)}
    prepare(body.get("inputs"))
    if op == "describe":
        code, _, out, err, _ = run([sys.executable, "-I", "/opt/box/check.py", "describe"], b"", CHECK_TIMEOUT, CHECK_TIMEOUT)
        return {"describe": json.loads(out) if code == 0 else {}, "stderr": tail(err)}
    lang = body.get("lang")
    if lang not in ("python", "node"):
        raise ValueError("lang must be python or node")
    script = str(body.get("script", ""))
    timeout = min(int(body.get("timeoutSec") or SCRIPT_TIMEOUT), SCRIPT_TIMEOUT)
    code, timed_out, out, err, secs = run(script_cmd(lang, script), script.encode(), timeout, timeout)
    # The script's box returns its files only; the checks run in a fresh box (op "check"), where no script ever ran.
    ccode, _, cout, cerr, _ = run([sys.executable, "-I", "/opt/box/check.py", "collect", "none"], b"", CHECK_TIMEOUT,
                                  CHECK_TIMEOUT)
    try:
        got = json.loads(cout)
        collected = {"files": got.get("files", []), "rejected": got.get("rejected", [])}
    except ValueError:
        collected = {"files": [], "collectError": tail(cerr)[-600:]}
    return {"exit": 124 if timed_out else code, "timedOut": timed_out, "seconds": round(secs, 2),
            "stdout": tail(out), "stderr": tail(err), **collected}


class Handler(BaseHTTPRequestHandler):
    served = False

    def reply(self, status, obj):
        data = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path in ("/health", "/healthz"):
            return self.reply(200, {"ok": True})
        self.reply(404, {"error": "not_found"})

    def do_POST(self):
        if self.path != "/run":
            return self.reply(404, {"error": "not_found"})
        # One request per instance: stop listening before any untrusted code runs.
        Handler.served = True
        try:
            self.server.socket.close()
        except OSError:
            pass
        try:
            n = int(self.headers.get("Content-Length") or 0)
            if n <= 0 or n > MAX_BODY:
                return self.reply(413, {"error": "body_size"})
            body = json.loads(self.rfile.read(n))
            self.reply(200, handle(body))
        except ValueError as e:
            self.reply(400, {"error": "bad_request", "message": str(e)[:300]})
        except Exception as e:
            self.reply(500, {"error": "box_failed", "message": f"{type(e).__name__}: {str(e)[:300]}"})

    def log_message(self, fmt, *args):
        sys.stderr.write("file-box: " + (fmt % args) + "\n")


def main():
    srv = HTTPServer(("0.0.0.0", int(os.environ.get("PORT", "8080"))), Handler)
    while not Handler.served:
        try:
            srv.handle_request()
        except OSError:
            break
    sys.stdout.flush()
    sys.stderr.flush()
    # Exit so Cloud Run discards this instance; the next job starts on a fresh one.
    os._exit(0)


if __name__ == "__main__":
    main()
