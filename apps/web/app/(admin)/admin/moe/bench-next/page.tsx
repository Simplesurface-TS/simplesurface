"use client";

/**
 * /admin/moe/bench-next: the new Moe Bench (B2, 28 Oct 2026). The page only composes: one host content store (a single
 * GET of the content keys, shared by every screen) and each screen's data container. Admin-only (the admin layout
 * gates it). The current Bench stays at /admin/moe/bench.
 */

import { useContentStore } from "@/lib/moe-bench/content-api";

import { BenchNext } from "./bench-next";
import { useDesignData } from "./design-data";
import { useEditData } from "./edit-data";
import { useLooksData } from "./looks-data";
import { useRunsData } from "./runs-data";

export default function MoeBenchNextPage() {
  const store = useContentStore(true);
  const edit = useEditData(store);
  const runs = useRunsData(store);
  const design = useDesignData(store);
  const looks = useLooksData(store);
  return <BenchNext data={{ edit, runs, design, looks }} />;
}
