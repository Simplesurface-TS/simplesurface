/**
 * What the workflow runtime needs registered before any run: the catalogue entries other modules own. Imported once by
 * the chat's workflow entry point (routes/moe/workflow-jobs.ts, which serves both a turn's workflows and the jobs), so
 * every run on the server sees them; tests import the runner without it, so each test says which checks exist.
 */
// deep-research (L3): its Check targets (citation, number_grade, notfound_cut) and its section settings (the workflow itself is a bench draft, never a seed).
import "../deep-research/index.js";
