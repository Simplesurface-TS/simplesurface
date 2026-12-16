// The files a bench turn can attach (`attach: "<id>"` on a turn of a set). The runner fetches the bytes from the
// admin route, uploads them to the case workspace and sends the question with the document attached. Fixtures are made
// by code, so nothing here depends on a data file being copied next to the compiled API.
import { LONG_REPORT_FILE, makeLongReport } from "./make-long-report.js";

export type BenchFixture = {
  id: string;
  mime: string;
  /** The file's bytes. Deterministic, so a committed copy can be compared with it. */
  make: () => Promise<Uint8Array>;
};

export const BENCH_FIXTURES: ReadonlyMap<string, BenchFixture> = new Map(
  [
    {
      id: LONG_REPORT_FILE,
      mime: "application/pdf",
      make: makeLongReport,
    },
  ].map((f) => [f.id, f])
);

export const getBenchFixture = (id: string): BenchFixture | undefined => BENCH_FIXTURES.get(id);
