# Whole reports: the API contract (slice 2)

For the web side (builder 2B). All routes are admin-only (`requirePlatformAdmin`) and exist only where
engine runs are on (staging). Money is in US dollars. Code: `report-run.ts`, `report-store.ts`,
`report-settle.ts`, `routes/admin/engine-runs.ts`.

## Listing: `GET /admin/engine-runs/plans`

Unchanged fields stay as they were (`plans` is still the 9 single-section plans). New:

```jsonc
{
  "reports": [
    {
      "id": "test-3",
      "title": "India electric two-wheelers",
      "kind": "report",
      "mode": "free-form", // whole reports are free-form only
      "sectionCount": 3,
      "sections": [{ "id": "market-size", "title": "Market size and growth" }],
      "estimate": { "lowUsd": 0.24, "expectedUsd": 0.36, "highUsd": 0.75 }, // one section's × sectionCount
    },
  ],
  "maxSectionsAtOnce": 6,
  "capUsd": 5, // was 1: a free-form run's cap
  "capUsdByMode": { "free-form": 5, "template": 1 },
}
```

## Start: `POST /admin/engine-runs`

- Whole report: body `{ "outlineId": "test-3" }` → `{ "runId", "reportId" }`.
- Whole report from a plan (slice 3): body `{ "draftId": "<uuid>" }` → the same. The draft's
  current outline is frozen on the report (`reports.outline`); `GET /admin/reports/:id` carries
  `draftId`. See `free-form/PLANS-CONTRACT.md`.
- Single section (unchanged): `{ "planId", "mode"?: "template" | "free-form" }` → `{ "runId" }`.

## Resume: `POST /admin/engine-runs/:id/resume`

`:id` is any run of the report. No body. Queues a new run on the same report that writes only the
sections not `done` → `{ "runId", "reportId", "sections": <how many it will write> }`. A run killed
mid-way (`interrupted`) resumes the same way.

## Stop: `POST /admin/engine-runs/:id/stop` (unchanged)

A queued run is cancelled at once (its report goes back to `incomplete`). A running one stops within
about 16 s: the job hears Stop at its 15 s heartbeat, then aborts the sections in flight within a
second. Finished sections stay `done`.

## A saved report: `GET /admin/reports/:id`

```jsonc
{
  "report": {
    "id": "…",
    "outlineId": "test-3",
    "title": "India electric two-wheelers",
    "status": "running | done | incomplete",
    "createdAt": "…",
    "updatedAt": "…",
    "spentUsd": 0.41, // all its runs
    "sections": [
      // outline order
      {
        "sectionId": "market-size",
        "ordinal": 0,
        "title": "Market size and growth",
        "state": "waiting | looking | done | failed | stopped",
        "usd": 0.11, // every attempt at this section
        "startedAt": "…",
        "finishedAt": "…",
        "error": null, // a plain sentence when failed
        "result": {
          // null until done
          "markdown": "## Market size and growth …",
          "sources": [{ "url": "…", "title": "…" }],
          "numbers": [
            // every number, with its verdict; fieldId matches the live value_settled events
            {
              "fieldId": "market-size:n1",
              "verdict": "confirmed | amber",
              "written": "11.5 lakh",
              "value": 1150000,
              "sentence": "…",
              "doubts": [],
              "…": "unit, currency, period, passage, source, sourceValueText when known",
            },
          ],
          "summary": {
            "numbers": 40,
            "found": 38,
            "checkThis": 2,
            "reasons": [],
          },
          "notFound": ["a figure the sources did not give"],
        },
      },
    ],
    "runs": [
      // oldest first: the report's history (first run, then each Resume)
      {
        "id": "…",
        "status": "…",
        "stopReason": null,
        "error": null,
        "spentUsd": 0.15,
        "capUsd": 5,
        "sections": 3,
        "createdAt": "…",
        "startedAt": "…",
        "endedAt": "…",
      },
    ],
  },
}
```

The run list and run detail rows also carry `reportId` (null for a single-section run); a report
run's detail `estimate` is `{ lowUsd, expectedUsd, highUsd, sections }`.

## Section states

| state     | means                                                                            |
| --------- | -------------------------------------------------------------------------------- |
| `waiting` | not written yet; this run starts it when a slot (6 at once) frees                |
| `looking` | being written now                                                                |
| `done`    | written, graded and saved; never run again                                       |
| `failed`  | the research service failed on it (`error` says why); Resume tries it again      |
| `stopped` | the run ended before it was done (Stop, the cap, a killed job); Resume writes it |

A section whose call Stop aborted goes back to `waiting` (its event below), then `stopped` when the
run ends.

## Events (`GET /admin/engine-runs/:id?after=<seq>`, as today)

Every per-section event carries `sectionId`. In order:

- `report_started` `{ reportId, outlineId, title, sections: [{ sectionId, title, state: "done" | "waiting" }], toRun }`
- `section_state` `{ sectionId, state, usd?, reason?, error? }` on every change: `looking`; `done`
  with its `usd`; `failed` with `reason` and `error`; `waiting` after an abort, with `reason` and
  the `usd` charged
- each section's own `section_requested`, `section_written`, `read_done` / `read_failed` (now with
  `sectionId`), `value_settled` (`fieldId` is `<sectionId>:<n>`) and `section_graded`, as in slice 1
- `stopped` `{ reason, detail? }`, once, when the run stops starting sections early
- `done` `{ stoppedReason, error?, reportId, reportStatus }`

Run-level counts (`counts` on the run list) sum every section the run wrote.

## Stop reasons (run `stopReason`, `done.stoppedReason`)

As today (`cancelled`, `interrupted`, `cannot_record`, `error`, `research_*`), plus `cap`: the next
section could have taken the run past its $5 cap, so no more were started (suggested words: "it
reached its spending cap"). A run whose sections were all written but one, which the service failed
on, ends `stopped` with that section's reason.

## Error sentences (the `error` field of a 4xx reply)

- 400 `unknown report outline '<id>'`
- 400 `This run is not part of a saved report, so there is nothing to resume.`
- 400 `This report's outline '<id>' is no longer listed, so it cannot be resumed.`
- 409 `A run is already in progress. Wait for it to finish, or stop it, before starting another.`
- 409 `Every section of this report is already done; there is nothing left to run.`
- 402 `This run would go over the engine-runs budget: $X spent this month, and this run's $5.00 cap would pass the $Y limit.`
- 404 `run_not_found`, `report_not_found`
