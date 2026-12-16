# Plans from a brief: the API contract (slice 3)

For the web side (builder 3B). All routes are admin-only (`requirePlatformAdmin`, same auth as
`/admin/engine-runs`) and exist only where engine runs are on (staging). Money is in US dollars.
Code: `free-form/plan/`, `routes/admin/plans.ts`. A plan is kept as a **draft**; every change makes
a new **version** of it.

The composer is meant to feel instant: a chip click is a code-only `update` (no model call, well
under 200 ms); only a changed brief calls the model (one fast call, target under 3 s).

## Families: `GET /admin/plans/families`

```jsonc
{
  "families": [
    {
      "id": "category-watch",
      "label": "Procurement category watch",
      "available": true,
    },
    {
      "id": "market-size",
      "label": "Market size reference",
      "available": true,
    },
    { "id": "annual-ranking", "label": "Annual ranking", "available": false },
    {
      "id": "market-report-from-data",
      "label": "Market report from data",
      "available": false,
    },
    {
      "id": "webinar-thought-leadership",
      "label": "Webinar and thought leadership",
      "available": false,
    },
    {
      "id": "country-overview",
      "label": "Country overview",
      "available": true,
    },
  ],
}
```

A family that is not available is refused with 400 `This family is not available yet.`

## The plan reply

Every route below that returns a plan returns this shape:

```jsonc
{
  "draftId": "uuid",
  "version": 3, // 1 for the first plan; +1 on every change
  "outline": {
    "id": "india-electric-two-wheelers-3f9a2c1b", // the outline id a run is saved under
    "family": "market-size",
    "subject": "India electric two-wheelers",
    "title": "India Electric Two-Wheeler Market to 2030",
    "brief": "…", // the analyst's brief
    "region": "India",
    "period": "FY2020–FY2030",
    "currency": "INR",
    // In report order (the blueprint's order). Only the sections a run would write.
    "sections": [
      {
        "id": "market-size",
        "title": "Market size and growth",
        "covers": "a; b; c", // 2–5 parts
        "tables_wanted": ["…"], // 0–2
        "must_include": ["…"], // the figures the section must state; the analyst's must-haves first
        "core": true, // core to the family's blueprint (optional sections can be cut by Shorter or the scan)
        "mustHaves": ["India electric two-wheeler sales, units, FY2025"], // the analyst's, verbatim; [] if none
      },
    ],
    // Sections taken out, each restorable with one call (…/sections/:sectionId/restore).
    "cut": [
      {
        "sectionId": "trade",
        "title": "Imports and exports",
        "reason": "Thin: …",
        "by": "scan",
      },
    ],
  },
  "quote": {
    "sections": 6,
    "tables": 4, // tables the sections ask for
    "mustHaves": 3, // the analyst's must-haves (all placed)
    "minutes": { "low": 1, "high": 1 }, // 35–55 s a section, 6 sections at once
    "usd": { "low": 0.48, "expected": 0.72, "high": 1.5 }, // $0.08 / $0.12 / $0.25 a section
    "credits": null, // stays null until the rate is set
    // Extras (not needed to render the plan card):
    "sourceMix": [
      {
        "kind": "official_statistics",
        "label": "Official statistics",
        "sections": 4,
      },
    ],
    "mayHitCap": false, // true when the high estimate passes the run's $5 cap
  },
}
```

`cut[].by` is `"you"` (Cut, Shorter, Change the shape) or `"scan"` (the quick pass). An `update`
keeps your cuts and drops the scan's (the scope changed, so scan again; searches are cached).

## Start a plan: `POST /admin/plans/from-brief`

Body: `{ brief, family, mustHaves: string[], regions: string[], period?: string, currency?: "EUR" | "USD" | "INR" | null }`

- `regions: []` and `currency: null` (or absent) mean "decide from the brief / the sources".
- One fast model call picks the subject, the title, the optional sections and where each
  must-have goes, and fills any scope not given. Code then builds the outline from the family's
  blueprint: every core section, at most 6 optional ones, and every must-have placed verbatim in one
  section (never dropped).
- Reply: the plan reply, plus `usd` (what the model call cost). 400 `invalid_request` (with
  `issues`), 400 for a family not available, 502 with a plain sentence when the model cannot be
  reached.
- Measured (2026-09-27, DeepSeek V4 Flash on Together, thinking off, a ~450-token prompt and a
  ~70-token reply): 1.1–1.6 s for the model call on the three recorded briefs; single calls in a
  latency probe ranged 1.8–5.6 s. Code and the draft insert add milliseconds.

## Change the inputs: `POST /admin/plans/:draftId/update`

Body: any subset of the fields above. If `brief` is absent or unchanged, this is code only (no model
call): the blueprint is applied again with the new family, regions, period, currency and
must-haves, reusing the model's last choices (its optional sections, and where it put each
must-have, by the must-have's text; a new must-have is placed by its words). Switching family
without a new brief gives the new family's core sections plus any of the model's choices that exist
in it. If `brief` changed, one fast model call as above (the reply then also has `usd`). Sending
the same inputs again returns the same version. Reply: the plan reply.

## Shorter / Change the shape: `POST /admin/plans/:draftId/reshape`

Body: `{ "change": "shorter" }` or `{ "change": "shape", "instruction": "Add a section on prices" }`.

- Shorter keeps about 60% of the sections: optional ones go first, a section with a must-have
  never goes. The cut ones are listed in `cut`.
- Change the shape is one model call held to the blueprint like a new plan.
- Reply: the plan reply. If nothing changed, the same version comes back.

## Cut or restore one section

`POST /admin/plans/:draftId/sections/:sectionId/cut` and `POST /admin/plans/:draftId/sections/:sectionId/restore`
(no body). Reply: the plan reply; the quote moves with it. Cutting a section that carries a
must-have is refused: 409 `This section carries a must-have, so it stays.`

## The quick pass ("What I found")

`POST /admin/plans/:draftId/scan` → `{ "scanId": "uuid" }`. It starts at once and runs on its own
over the current version: 1–2 Exa searches a section, all sections side by side through a pacer
of at most 4 searches a second, counting only (no model writes anything). Searches are cached by
their query (subject, region, period and the section's words), so a scan after a click searches
only what changed.

`GET /admin/plans/:draftId/scan/:scanId?after=<seq>` (poll about every 700 ms):

```jsonc
{
  "done": false,
  // Items after `after` (absent: from the start), oldest first. A section appears as "scanning",
  // then once more with its result. A cached section may appear with its result only.
  "items": [
    {
      "seq": 0,
      "sectionId": "market-size",
      "status": "scanning | holds | thin | nothing | failed",
      "domains": ["fastmarkets.com", "indexbox.io"], // top 3 source domains, on the subject
      "mustHaveHits": ["…"], // the analyst's must-haves in this section that some page mentions
      "proposedCut": "Thin: 2 of 18 pages are about the subject, and 0 of 3 figures were mentioned.", // thin/nothing optional sections without a must-have
    },
  ],
  "totals": {
    "holds": 5,
    "thin": 1,
    "nothing": 0,
    "mustHavesHit": 2,
    "mustHavesTotal": 3,
  },
  "usd": 0.056, // what this scan's new searches cost (cached ones are free); set when done
  // Only when the pass failed, or stopped because its instance went away (after 2 minutes the
  // poll reports done): "The quick pass stopped before it finished. Scan again."
  "error": "…",
  // When done: the version the scan made with its cuts applied (the plan reply), or null when the
  // draft changed while it ran (then scan again).
  "plan": null,
}
```

- `holds`: at least 3 pages are about the subject and at least half the section's figures were
  mentioned next to a number. `thin`: fewer. `nothing`: no page is about the subject. `failed`: the
  search failed; such a section is never cut.
- Thin and empty **optional** sections without a must-have are cut when the scan finishes (a new
  version, `cut[].by = "scan"`), each restorable. A core section or one with a must-have is kept.

## Start the report: `POST /admin/engine-runs { "draftId": "uuid" }`

Starts the whole-report run from the draft's current version → `{ runId, reportId }`, exactly like
`{ outlineId }` (see `engine-runs/REPORTS-CONTRACT.md`). The outline is frozen on the report at Go,
so later changes to the draft never change a report already started. 404 `draft_not_found`.
`GET /admin/reports/:id` carries `draftId`.

## Also

`GET /admin/plans/:draftId` → the plan reply plus `request` (the current inputs), `history`
(`[{ version, at, change, sections, cut }]`) and `spentUsd` (planning and scans so far), for
reloading a draft.
