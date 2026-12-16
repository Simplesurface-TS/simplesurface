/**
 * C6: the design check. What it looks for (the review's system message as sent) and every line Moe reads about it: the
 * summary for the briefing's job line and the lines `read job://…` lists, for each shape a check can end in.
 */
import { designCheckLines, designCheckOf } from "../../../slide-maker/design-check.js";
import { reviewSystem } from "../../../slide-maker/visual-review.js";
import type { DesignFinding } from "../../../slide-maker/types.js";
import { json, type AreaHarness } from "./harness.js";

const f = (page: number, fix?: string): DesignFinding => ({
  page,
  text: `The right half of slide ${page} is empty.`,
  severity: "medium",
  ...(fix ? { fix } : {}),
});

const check = (args: Parameters<typeof designCheckOf>[0]) => ({
  designCheck: designCheckOf(args).check,
});

export const harness: AreaHarness = {
  area: "design-check",
  compose: async () => ({
    "review-system.txt": reviewSystem(),
    "lines.json": json({
      fixed_and_left: designCheckLines(
        check({
          looked: [2, 3, 4, 5, 6, 7],
          first: { flags: [f(2), f(4), f(4), f(6), f(7)], unchecked: [] },
          fixRound: true,
          changed: [2, 4, 6],
          again: { flags: [f(4, "Move the chart to the right half.")], unchecked: [] },
        })
      ),
      none_fixed: designCheckLines(
        check({
          looked: [2, 3],
          first: { flags: [f(2)], unchecked: [] },
          fixRound: true,
          changed: [],
        })
      ),
      no_fix_round: designCheckLines(
        check({
          looked: [2, 3],
          first: { flags: [f(3)], unchecked: [] },
          fixRound: false,
          changed: [],
        })
      ),
      all_fixed: designCheckLines(
        check({
          looked: [2, 3],
          first: { flags: [f(3)], unchecked: [] },
          fixRound: true,
          changed: [3],
          again: { flags: [], unchecked: [] },
        })
      ),
      not_looked_at: designCheckLines(
        check({
          looked: [2, 3, 4],
          first: { flags: [], unchecked: [3, 4] },
          fixRound: false,
          changed: [],
        })
      ),
      clean: designCheckLines(
        check({ looked: [2], first: { flags: [], unchecked: [] }, fixRound: false, changed: [] })
      ),
      more: designCheckLines(
        check({
          looked: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
          first: { flags: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((p) => f(p)), unchecked: [] },
          fixRound: false,
          changed: [],
        })
      ),
      renderer: designCheckLines({ designCheck: { ran: false, why: "renderer" } }),
      budget: designCheckLines({ designCheck: { ran: false, why: "budget" } }),
      failed: designCheckLines({ designCheck: { ran: false, why: "failed" } }),
    }),
  }),
  readAtSite: {},
};
