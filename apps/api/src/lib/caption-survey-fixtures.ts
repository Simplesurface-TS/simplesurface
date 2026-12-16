/**
 * Sprint 39B Phase 1 — synthetic dry-run fixtures.
 *
 * Used by `apps/api/scripts/survey-captions.ts --dry-run` and the
 * classifier test suite. Lives under `src/lib` (not `scripts/`) so
 * `tsc --noEmit`'s rootDir constraint is satisfied — the test file
 * needs to import it without crossing the project boundary.
 *
 * ALL strings here are synthetic (no real user data); safe to commit
 * and share. The mix is deliberately uneven to let the dry-run
 * output exercise every histogram bucket without claiming to
 * predict production distribution.
 */

export const DRY_RUN_FIXTURES: ReadonlyArray<string | null> = [
  // exact_match — Sprint 15.5 documented shape
  "Page 1 · acme-10k.pdf",
  "Page 3 · acme-10k.pdf",
  "Page 12 · annual-report.docx",
  "Page 7 · q1-deck.pptx",
  "Page 1 · onboarding.pdf",
  "Page 88 · dataset.csv",
  "Page 4 · meeting-notes.md",

  // pageish — Page-prefixed but missing extension tail
  "Page 3",
  "Page 12 — see appendix",
  "Page 7 (highlighted)",

  // fileish — extension tail but no Page prefix
  "snapshot.png",
  "diagram.svg",
  "exported-chart.pdf",

  // free_text — user notes, miscellaneous
  "Quarterly revenue trend",
  "Investigate this lead",
  "TODO: ask Joshua Soans about Q1 numbers",
  "Email follow-up at joshua@example.com",
  "Phone +1 (555) 123-4567",
  "ACME meeting prep",
  "Reference for Friday review",

  // empty
  "",
  "   ",
  "\n\t",
  null,
];
