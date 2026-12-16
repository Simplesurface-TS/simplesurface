// Cut + bind of one stored page, computed ONCE per page (2026-09-25). run.ts (lap 1, re-pick),
// lap2a.ts and chase.ts's read() each re-derived every page they touched on every call -- pages.ts
// keeps raw text only -- so lap 2a re-cut and re-bound the whole store once per target (~8 s for
// the 77 pages of the 2026-09-24 run, ten times over). A stored page's text never changes, so its
// passages and bound candidates are memoised on the page-store's own Source object (and the
// registry they were bound against); a different run has different Source objects, so nothing
// carries over between runs.
import type { Source } from "./types.js";
import type { Registry } from "./plan.js";
import type { RankInput } from "./rank.js";
import { cutPage } from "./cut.js";
import { assembleCandidates } from "./bind.js";

const memo = new WeakMap<Registry, WeakMap<Source, { text: string; inputs: RankInput[] }>>();

export function inputsOfPage(source: Source, text: string, registry: Registry): RankInput[] {
  let bySource = memo.get(registry);
  if (!bySource) {
    bySource = new WeakMap();
    memo.set(registry, bySource);
  }
  const hit = bySource.get(source);
  if (hit && hit.text === text) return hit.inputs;
  const inputs = cutPage(source.id, text).map((passage) => ({
    passage,
    source,
    candidates: assembleCandidates(passage, source.convention, registry, { title: source.title }),
  }));
  bySource.set(source, { text, inputs });
  return inputs;
}
