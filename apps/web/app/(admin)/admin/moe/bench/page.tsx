"use client";

/**
 * /admin/moe/bench — the Moe bench: the real Moe chat docked beside a map of every part of Moe, lit as a turn runs,
 * with the inspector, the steps, the runs and the evals. Admin-only (the admin layout gates it).
 */

import { BenchShell } from "./bench-shell";

export default function MoeBenchPage() {
  return <BenchShell />;
}
