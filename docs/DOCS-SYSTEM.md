# The docs system

One set of help pages, `packages/shared/help/NN-slug.md`, feeds everything that explains the product:

| Reader                     | Where                                   | Code                                                            |
| -------------------------- | --------------------------------------- | --------------------------------------------------------------- |
| A signed-in analyst        | the app's Help, `/help/<slug>`          | `apps/web/lib/help-content.ts`, `apps/web/app/(app)/help/`      |
| Anyone                     | the public site, `/docs/<slug>`         | `apps/web/lib/public-docs.ts`, `apps/web/app/(marketing)/docs/` |
| Moe, answering "how do I…" | the read_help tool and its index        | `apps/api/src/moe-next/help.ts`, `situation.ts`                 |
| An open-source reader      | the README's "Using Simplesurface" list | `README.md`, written by `pnpm help:readme`                      |
| Search engines             | the sitemap's last-modified dates       | `apps/web/app/sitemap.ts`                                       |

The format and its parser are `packages/shared/src/help/index.ts`. Every other piece of the system sits beside it:
`retrieve.ts` (which pages a question is about), `releases.ts` (the release a page shipped in), `publish.ts` (the
/docs address and the README list), `drift.ts` (the CI guard) and `questions.ts` (the eval set).

## 1. Audit: how the help pages reached Moe (staging, 23 Nov, before this change)

**The prompt build.** Moe's system prompt is `agent.ts systemPrompt`: the brief, the platform rules, then the per-turn
tail `reachText` (MOE_REACH, filled by `situation.ts renderReach` from the turn's `Reach`), then the briefing. MOE_REACH
has one line per offered tool. read_help's line is the Bench key `prompt:reach.TOOL.read_help`, whose `{{help_pages}}`
code filled with `help.ts helpIndex()`: **every page, one line each, its name and its summary**. The line said: read
the page, answer from it, link it as `[its title](/help/<name>)`.

**The pages themselves were never in the prompt.** Moe had to call `read_help` (a free tool: no web, no cost), which
returns `Help page: <title> (/help/<slug>)` (Bench key `prompt:help.LINES`) and the page's Markdown. The page is also
kept for the turn (`ctx.helpRead`) so the figure check does not flag the page's own prices as uncited
(`settleHelpFigures`). Only the research agent (`MOE` in `agent.ts`) has read_help; the chat shell and file makers do
not.

**What it cost.** The index is in every research turn's prompt, and the prompt is sent again on every tool round.
Measured with the repository's estimate (`lib/context-budget.ts estimateTokens`, characters / 4):

| Piece                               | Collaboration off (16 pages) | On (17 pages) |
| ----------------------------------- | ---------------------------- | ------------- |
| The index (`{{help_pages}}`)        | 413 tokens                   | 453 tokens    |
| read_help's whole line              | 504                          | 544           |
| All of MOE_REACH's `{{tools}}` list | 1,342                        | 1,382         |

There is no size budget on the system prompt or the index. The context guard (`lib/context-budget.ts`) bounds the
transcript by trimming old tool results and never touches the system prompt; the per-turn budgets (`budgets.txt`
golden: rounds, searches, reads, minutes) do not count read_help, which is free. So the index grew with every page.

**Gating.** A page with `needs: collab` (today only `15-people-and-roles.md`) is listed and readable only while
`setting:collab.enabled` is 1 (`helpPagesNow`, `shownHelpPages`); while it is off, read_help on it answers with
`prompt:help.LINES.collab_off`. The public /docs always leaves it out (a signed-out reader's account is unknown) and
turns links to it into plain words. Nothing else is gated.

**Guards before this change.** The content golden snapshots (`apps/api/src/moe-content/__tests__/golden`) fix the index
in `agent/system-prompt-reach.txt` and read_help's lines in `tools/read-help.txt`; `help.test.ts` checks the index lists
exactly the pages the web shows. Nothing tied a product change to a page change, and nothing recorded which release a
page's text went live in.

## 2. Moe's help answers: code picks the pages

On a turn with a question, code picks the pages the question is about (`retrieve.ts pickHelpPages`) and the index
lists **those pages first, with their summaries, then every other page by name alone**. Every page is still one
read_help call away, so a page retrieval misses is not lost; the likely page is simply first and described. A turn
without a question (a workflow helper, the bench runner) keeps the full index, unchanged.

- **How it picks.** BM25 over each page's name and title (weight 4), summary (2), headings (1.5) and body (1), with a
  small table of words people use for what the pages call something else (`HELP_SYNONYMS`: "colleague" → people,
  roles, invite; "PowerPoint" → PPTX). At most 3 pages; each must score 1.5 or more and 40% of the best. No model, no
  I/O, the same answer for the same question. The question is the analyst's own words (`analystOwnWords`), never the
  quoted passages of Moe's they replied to. The collaboration page is never picked while collaboration is off.
- **Accuracy.** `questions.ts` holds 42 how-to questions in an analyst's words, at least one per page.
  `retrieve.test.ts` requires the answering page to be picked for every one (42 of 42) and first for at least 85% of
  them (39 of 42 today; the other 3 have it second or third, beside a page that also covers the question). Add a
  question whenever Moe answered from the wrong page.
- **Tokens** (`help-retrieval.test.ts`, collaboration off):

  | Index                                          | Tokens | Change |
  | ---------------------------------------------- | ------ | ------ |
  | Every page with its summary (before)           | 413    |        |
  | How-to question (mean of 42; min 109, max 163) | 132    | -68%   |
  | Research question (mean of 5)                  | 127    | -69%   |

  About 280 tokens fewer in every research turn's prompt, on every round of the turn.

- **The /docs address.** read_help's heading line now carries the page's public address, filled by code as
  `{{docs}}`: `Help page: The canvas (/docs/the-canvas)`, or the app's `/help/people-and-roles` for the page the public
  docs leave out (`publish.ts helpDocsPath`). The words are the same; before, the line spelled `/help/{{slug}}`. It
  had to be the default: the content contract fails a key whose default leaves out a placeholder it declares, so a
  `{{docs}}` only the Bench could use would never pass. Telling Moe to link that address is Bench item B1 below.

**Not done, on purpose: putting the picked page's text in the prompt.** It would save Moe the read_help round on a
how-to question, but it costs 230-510 tokens on every turn retrieval picks a page for, research turns included (4 of
the 5 research questions in the set pick one), and the prompt would need new words to say what the page is for. Worth
trying as a Bench experiment once B1 and B2 are in, gated on a high score.

### The code-or-Bench rule

Code selects the pages and supplies their addresses; the words that tell Moe how to answer are Bench content and were
not changed here. Of today's golden snapshots only `tools/read-help.txt` changed, by the address in the heading line
(`/help/the-canvas` → `/docs/the-canvas`); `agent/reach-help-asked.txt` is new and shows the index with a question.
Proposed Bench edits:

- **B1, `prompt:reach.TOOL.read_help`.** "link it as [its title](/help/<name>)" → "link it as [its title](address),
  with the address its heading line gives", so answers link `/docs/<slug>` (until then the line's instruction and the
  heading line's address disagree, and Moe may link either; the instruction's `/help/<name>` still works in
  the app). And say the first pages listed are the ones the question is likely about: "The pages, the likeliest for
  this question first, described:".
- **B2, `prompt:tools.SPECS` → read_help's description.** "It returns the page as the analyst sees it at
  /help/<name>" → "…as it is published on the docs", or drop the address, since the heading line gives it.

## 3. The drift guard

On every PR into `staging`, run by the builder and again by the reviewer as one of their gates (until 2026-12-04 it was
the **Docs drift guard** job in `.github/workflows/docs.yml`; GitHub CI now runs on PRs into `main` only). Pass the PR's labels by hand: `--labels no-docs`.

1. **A changed feature changes its page.** `packages/shared/help/features.json` maps user-facing folders to the pages
   that describe them (the canvas components → `the-canvas`; the credits code, web and API → `paying-and-what-things-cost`;
   12 features). A PR that changes a file under a feature's folders (tests, stories and fixtures aside) must change one
   of that feature's pages, **or carry the `no-docs` label** (a refactor, a fix users can't see).
2. **A changed page moves its `updated:` day forward**, so the /docs stamp and the sitemap tell the truth. The
   `no-docs` label does not waive this one.

Why this rule: it is checkable from the diff alone, it names the page to look at in its error, and the escape hatch is
one visible label a reviewer can question. A rule on every file in `apps/web` would ask for the label on most PRs and
teach people to add it without reading; a rule on Moe's prompt code would fire on every prompt change. The map starts
with the analyst-facing UI folders and the pricing code; add a folder when a feature ships outside them. The test
`docs-system.test.ts` fails if a mapped folder or page stops existing.

Run it locally: `pnpm help:drift origin/staging` (add `--labels no-docs` to see the pass).

## 4. The stamp: updated day and release on /docs

Each /docs page shows, under its title, `Updated 23 Nov 2026 · Shipped in the 23 Nov 2026 release`.

- **Updated** is the page's `updated:` line (the drift guard keeps it moving).
- **The release** comes from `packages/shared/help/releases.json`: per page, the release that shipped its current text
  and a hash of that text (`releases.ts helpSourceHash`; line endings and the `updated:` line left out). The page shows
  the release only while its file still has that hash; a page edited since shows "Not in a release yet", which only a
  staging build can show.
- Live is built from `main`, and `main` only takes `release/live-YYYY-MM-DD` branches, cut from `main` with staging's
  commits picked onto them. So the stamp is written **on the release branch**: `pnpm help:stamp
release/live-YYYY-MM-DD` stamps every page whose text changed since its last stamp, and the job **Docs release
  stamp** fails a PR into `main` until that is done (step added to `docs/runbooks/deploy.md`). Stamps live on `main`;
  staging's copy is the bootstrap below and is not updated, which only affects what staging's own /docs says.
- **Bootstrap (this PR).** For each page, the first merge into `main` whose text equals staging's today, from git
  history: 10 pages shipped (`live-2026-11-13`, the 13 Nov merge before release branches existed, and
  `live-2026-11-20`); 7 carry staging text not yet live and will be stamped by the next release. The first release
  after this merges therefore has to run `pnpm help:stamp` once.

## 5. The README

`README.md` has a "Using Simplesurface" section whose list (one heading per group, each page linked to its file with its
summary) is written by `pnpm help:readme` between two marker comments. `docs-system.test.ts` fails when the list and the
pages differ, so the open-source README cannot drift either. The public export (`scripts/public-export`) carries the
pages, the README and this file.

## Commands

| Command                               | What it does                                                  |
| ------------------------------------- | ------------------------------------------------------------- |
| `pnpm help:readme` (`--check`)        | Write (or check) the README's docs list                       |
| `pnpm help:stamp <release or branch>` | Stamp the pages a release ships                               |
| `pnpm help:stamp --check`             | Fail while a page has no stamp for its text (PRs into `main`) |
| `pnpm help:drift <base> [--labels]`   | The drift guard (PRs into `staging`)                          |
