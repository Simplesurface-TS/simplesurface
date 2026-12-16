# file-box: the locked box Moe's file scripts run in

Moe makes a file the way an analyst would: the model writes a script (Python or Node), the script runs here, the
checks for the output type run on what it wrote, and the problems go back to the model, at most 5 rounds
(`apps/api/src/file-maker/loop.ts`). The design is the spike in `spikes/file-sandbox/` (scorecard: `runs/scorecard.md`),
made into a service.

- `Dockerfile`: python 3.12, LibreOffice (calc, impress, writer), poppler, openpyxl, pandas, xlsxwriter,
  python-pptx, matplotlib, Node with exceljs and pptxgenjs.
- `box/server.py`: the Cloud Run server (one request per instance, then it exits).
- `box/check.py`: runs the checks for one output type and collects the output files (run as the box user).
- `box/xlsx_checks.py`: recalc + error scan, numbers stored as text, macros and external links, the tie, trace
  (typed-in figures that are in no input), and `records.py` / `dates.py`.
- **The model infers meaning; code only verifies against the source.** The model declares the totals the inputs state
  in `/work/out/stated_totals.json` (`what, value, unit, period, quote, input, page`). `box/declared.py` checks each
  entry mechanically: the quote is in the input's text (whitespace normalised; `pdftotext -layout` for a PDF, the
  cells of each row for a spreadsheet) and the value is one of the figures written in the quote (thousands commas,
  Indian grouping, a decimal comma, brackets). The Ties sheet must cover every accepted entry. Code never decides
  what is a total. Checks that read meaning into labels are warnings only, asked of the model once and never a
  target: the English-label total finder (`stated_totals.py`), a labelled total or note row inside a data table, a
  date outside the dates of the inputs' tables. Errors stay mechanical: formula errors after recalc, numbers stored
  as text, rows traced and counted (input totals are the declared ones), links that reach out, ISO dates read
  day-first, typed figures found in the inputs, a can't-tie on a figure that is the plain sum of its column above.
- `box/inspect_pptx.py`, `box/render.sh`: kept for the slide maker (see "pptx hook").
- `tests/`: the checks' own tests, on the spike's fixtures.

## Interface (stable; the slide maker builds on it)

TypeScript, `apps/api/src/file-maker/`: `openBox`, `runInBox` in `box.ts`; `makeFile` in `loop.ts`; `registerFormat` in
`formats.ts`; the full types in `types.ts`:

```ts
// One fresh, empty sandbox for ONE file job (all its rounds); close() destroys it.
openBox(inputs: { name: string; bytes: Buffer }[], signal?): Promise<BoxSession>
session.describeInputs(): Promise<Record<string, string>>     // xlsx cells / pptx shapes of the binary inputs
session.run({ lang: "python" | "node", script, checks: "xlsx" | "pptx" | "none", timeoutSec? }, signal?)
  → { exit, timedOut, seconds, stdout, stderr,                  // tails, 4 KB
      files: { name, bytes }[],                                 // everything the script left in /work/out
      checks: { type, file, problems: { check, message }[], details } }
session.close()

runInBox({ lang, script, checks, inputs, box?, signal? })       // open, one run, close

makeFile(
  { format: "xlsx" | "pptx", request, answer?, uploads?: { name, bytes }[],
    sources?: { n, title, url, text }[], title? },
  { chat, box, signal?, onStep?, onProgress?, onSpend?, log? },
  { maxRounds = 5, capUsd = 0.5, timeMs = 10 min, model = "deepseek-v4-pro", maxTokens = 24000 }
) → { outcome: "clean" | "problems-left" | "repeated" | "capped" | "failed",
      file: { name, bytes, mime } | null, problemsLeft: string[], untraced: { where, value }[],
      summary, rounds, spentUsd, trace, stopNote }
```

Inside the box a script sees `/work/in` (the inputs, read-only), writes to `/work/out`, and has `/tmp` as scratch.
`makeFile` puts the material there as `answer.md` (the chat answer), the uploads under their own names, and
`source-<n>.txt` per source the answer cites (read in full, capped at 200,000 characters each).

The loop stops early when a round is clean, when the same problems come back twice in a row, at the cost cap (checked
before each model call against that call's worst case, so it is never crossed) and at the time cap. The file handed
over is the last one a round made; its remaining problems and its untraced figures come back with it.

### pptx hook

- Box: add `box/pptx_checks.py` with `check(path, in_dir, problems, add) -> details`. `check.py collect pptx` calls it;
  until it exists a deck is only opened (a broken file still comes back as a problem).
- API: `registerFormat({ format: "pptx", ext: "pptx", mime, checks: "pptx", skill, noun: "slides" })`
  (`file-maker/formats.ts`). The loop, the box client and the job runner do not change.
- A visual check (rendered pages read by a vision model) would go in the loop after `session.run`; `render.sh` is in
  the image for it.

## Moe's side (shared by the Excel and slide makers)

- `make_file` (`document-agents/make-file.ts`) takes `what`, `format`, `sources: { answers, uploads }` and
  `assumptions`, all in the analyst's words; any other field (the slide maker's `slides`, `reader`, `edit`) is kept on
  the offer as `request.extra` (`requestOf`).
- An offer for a chat format (`file-maker/formats.ts` `makerFormats()`) needs no report. It has
  ONE price: a typical file's cost (`typicalCostUsd`) plus the billing margin. The analyst is charged exactly that
  price whatever the job really costs (we absorb overruns); the maker's cap (`CAP_USD`, 50¢ of our model cost) stops
  runaways; a file that is not made charges nothing; the job row keeps the true spend.
- The job (`lib/file-jobs.ts` `startChatJob`, `file-maker/job.ts` `makeChatFile`) reads the material
  (`file-maker/material.ts`: the answers, the named uploads as stored, the chat's report as `report.md` when there is
  one, every cited source read again in full up to 200,000 characters), runs `makeFile`, and keeps the outcome on the
  job row (`detail.result`: outcome, untraced figures with where they are, problems left, spend, rounds, stop note).
- The card's line (`FileJob.resultLine`) and Moe's next-turn briefing (FILES MADE IN THIS CHAT) are written by code
  from that outcome (`file-maker/outcome.ts`), never by a model.

## Threat model

The script is untrusted: a model wrote it from material that may itself carry instructions (an uploaded file, a web
page). Assume it is hostile.

**The isolation unit is one file job.** Every job gets a fresh, empty sandbox; nothing (file, temp dir, process, env)
survives into another job.

|                        | Local (docker)                                                                                                                     | Cloud Run                                                                                                                                                                                                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sandbox                | One container per job, started by the API's box client (`dockerBox`), removed at `close()`.                                        | One instance per request: the server closes its listening socket as soon as it accepts the one `POST /run`, answers, and exits, so Cloud Run discards the instance. Each round of a job is its own request, so each round runs on a fresh instance (stricter than per job). |
| Who runs the script    | uid 1000, `--user 1000:1000`, `--cap-drop ALL`, `--security-opt no-new-privileges`.                                                | The server runs as root only to drop privileges: the script and the checks run as uid 1000 in their own session, with RLIMIT_CPU (90 s), FSIZE (200 MB), NOFILE, NPROC and no core dumps, an empty environment.                                                             |
| Server and check files | `/opt/box` root-owned, read-only root filesystem (`--read-only`).                                                                  | `/opt/box` root-owned, not writable by uid 1000.                                                                                                                                                                                                                            |
| Inputs                 | Bind-mounted read-only at `/work/in`.                                                                                              | Written by root, `0444` in a `0555` dir.                                                                                                                                                                                                                                    |
| Output and scratch     | tmpfs `/work/out` and `/tmp` (256 MB each), inside the container: nothing is written to the host.                                  | `/work/out` and `/tmp` on the fresh instance.                                                                                                                                                                                                                               |
| Processes              | After the script and after the checks, every process of uid 1000 is killed (`kill -9 -1`); the wall clock is `timeout -s KILL 90`. | The same, plus the script's process group is killed at the wall clock.                                                                                                                                                                                                      |
| Limits                 | 1 GB memory (no swap), 1 CPU, 256 pids.                                                                                            | The service's memory and CPU (2 GiB, 1 CPU), RLIMITs above.                                                                                                                                                                                                                 |
| Network                | `--network none`.                                                                                                                  | Egress through a VPC with no Cloud NAT and no Private Google Access: no internet, no Google APIs. A firewall rule denies all egress from the box's subnet.                                                                                                                  |
| Credentials            | None: the docker CLI is started with only what it needs to find the daemon; no API env var reaches the container.                  | A dedicated service account with **zero IAM roles**, no secrets, no env vars with keys, no mounted secrets. The script may reach the metadata server; the token it gets is worth nothing.                                                                                   |
| Who can call it        | Only the API process on this machine (it runs `docker exec`).                                                                      | `--no-allow-unauthenticated`, IAM only: a Google-signed ID token from an identity with `run.invoker` on this service (only the API's service account; an unsigned call gets 403).                                                                                           |

Model keys, the database and storage stay only in the API. The box receives input files and returns output files; it
never fetches anything.

**The checks run in a second, fresh sandbox, never the script's.** The script's sandbox hands back only the files it
wrote. A new box (a new local container, or a new Cloud Run instance via `op: "check"`) gets those files and the inputs,
both read-only, runs the checks with no model code present, and is destroyed. Same isolation flags. A script therefore
cannot plant anything (a `sitecustomize`, a fake check module in `/tmp`, a process left running) where the checks would
see it; `box.test.ts` has a script that tries exactly that and the checks still report its errors. Inside the check
box the checks still treat the files as untrusted: LibreOffice gets a fresh profile per conversion with macros
disabled, and the check scripts run with `python -I`.

### Residual risks

- **A file crafted to pass the checks.** A script cannot touch the checks (they run elsewhere), but it can write a
  file that is wrong in ways the checks do not test. The harm stays inside that one job's file, which the analyst opens;
  it cannot reach another job or any credential.
- **A crafted file attacking the check box.** The check box opens the file with openpyxl and LibreOffice. A file built to
  exploit them lands in a sandbox with no network, no credentials and nothing else in it, destroyed afterwards.
- **Kernel or container escapes.** Locally the box shares the developer's Docker kernel (namespaces + seccomp
  default profile). On Cloud Run, gen1 runs every instance under gVisor (a user-space kernel); an escape would land in
  a sandbox with a role-less identity and no egress.
- **The metadata server.** Reachable from the script on Cloud Run; it hands out the box service account's token,
  which has no roles. Never grant that account anything.
- **DNS on Cloud Run.** No connection leaves the box, but names can still resolve (Google's resolver, not the
  subnet), so a script could leak a job's inputs a few bytes at a time through lookups under a domain its author
  controls. If you host the box yourself, block or filter DNS for it.
- **Resource use.** A script can burn its 90 s of CPU and its memory; Cloud Run's `max-instances` bounds the total.
  Each round costs a cold start (below).
- **Content risk.** A script could write a file that reaches out when the analyst opens it. `box/reach.py` refuses
  WEBSERVICE, FILTERXML, RTD, CALL, REGISTER, IMAGE, STOCKHISTORY and the IMPORT\* functions, DDE links, references to
  other workbooks or file paths (drive, UNC, file:), data connections, query tables, external-link parts, and any
  hyperlink (HYPERLINK or a cell link) whose target is not one of the http(s) source URLs the job was given; defined
  names are read too. It runs before LibreOffice opens the file. What it cannot see: a link a viewer builds from text
  the analyst later edits.

### Cold start per job

Locally: one `docker run` per job (about 1 s with the image present), a `docker exec` per round, and one fresh
check container per round (about 2 s more per round, measured on Docker Desktop, Windows).
On Cloud Run: every round is two requests (the script, then the checks), each on a new instance of a ~1.7 GB image.
Measured on staging (2026-10-15): about 6 to 9 s per round for a trivial script, of which instance start is 0.6 to 1 s
(5 s for the first instance after a deploy) and 1.5 s is the client's retry after the exiting instance's 503. A job is at most 5 rounds plus one `describe` request when
there are binary uploads. Min instances stay 0, so nothing idles.

## Running it

Build: `pnpm box:build` (= `docker build -t ss-file-box apps/file-box`; tests use `ss-file-box:dev`; set
`FILE_BOX_IMAGE` to pick one).

Local API: with `FILE_BOX_URL` unset and not on Cloud Run, the API starts one container per file job from the image
named by `FILE_BOX_IMAGE` (default `ss-file-box`). Docker Desktop must be running. No HTTP server and no network are
involved locally: the API drives the container with `docker run` / `docker exec`.

Cloud: `FILE_BOX_URL` = the service's URL on the API.

Tests:

```sh
# the checks (inside the image)
docker run --rm --network none -v "$PWD/apps/file-box/tests:/tests:ro" ss-file-box:dev python -m unittest discover -s /tests -v
# the client, the loop (fake model, fake box) and one end-to-end run in the real box (skipped without docker)
pnpm --filter @simplesurface/api exec vitest run src/file-maker
```
