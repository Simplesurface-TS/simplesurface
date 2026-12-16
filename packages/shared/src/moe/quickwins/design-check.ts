/**
 * C6 (3 Nov 2026): the design check, the vision model's look at every deck as drawn (apps/api slide-maker/visual-review.ts)
 * and the words Moe reads about it afterwards (slide-maker/design-check.ts). What it looks for is Bench content; the
 * reply's JSON shape, the cap of 8 findings and the counts are code's. The model pick is `model:slides_review.<tier>`
 * (content.ts CONTENT_MODEL_ROLES).
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const REVIEW = "apps/api/src/slide-maker/visual-review.ts";
const CHECK = "apps/api/src/slide-maker/design-check.ts";

export const SLOTS: readonly QwSlot[] = [
  {
    node: "job.pptx.checks",
    id: "prompt:design-review",
    kind: "prompt",
    label: "What the design check looks for on each drawn page",
    path: REVIEW,
    anchor: "prompt:slides.DESIGN_REVIEW",
  },
  {
    node: "job.pptx.checks",
    id: "prompt:design-check",
    kind: "prompt",
    label: "What Moe reads about the design check: found, fixed, left",
    path: CHECK,
    anchor: "prompt:slides.DESIGN_CHECK",
  },
];

export const KEYS: readonly QwKey[] = [
  at("job.pptx.checks", "prompt:design-review").prompt(
    "slides.DESIGN_REVIEW",
    "The design check: what it looks for on each drawn page"
  ),
  at("job.pptx.checks", "prompt:design-check").promptTable(
    "slides.DESIGN_CHECK",
    "The design check's lines for Moe (the job line and the job's read)",
    {
      entries: {
        found: ["found"],
        clean: [],
        fixed: ["fixed", "slides"],
        none_fixed: [],
        no_fix_round: [],
        left: ["left", "slides"],
        none_left: [],
        unchecked: ["slides"],
        one_slide: ["n"],
        many_slides: ["list"],
        renderer: [],
        budget: [],
        failed: [],
        changed: ["slides"],
        finding: ["slide", "text"],
        finding_fix: ["slide", "text", "fix"],
        more: ["n"],
      },
    }
  ),
];
