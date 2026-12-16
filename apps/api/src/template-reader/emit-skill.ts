import { CLASSIC_INVENTORY } from "./match-capabilities.js";
import type { SlotMapping, TemplateCompileResult } from "./types.js";

export function buildPreviewMarkdown(
  r: Omit<
    TemplateCompileResult,
    "previewMarkdown" | "skillMarkdown" | "outlineSeed" | "mismatchReport"
  > & {
    slots: SlotMapping[];
    mismatchReport: string[];
  }
): string {
  const lines: string[] = [];
  lines.push(`# What I learned: ${r.displayName || r.name}`);
  lines.push("");
  if (r.shortDescription) lines.push(`> ${r.shortDescription}`, "");
  if (r.corePrinciple) {
    lines.push("## Core principle", "", r.corePrinciple, "");
  }
  if (r.disciplines.length) {
    lines.push("## Irreducible disciplines", "");
    for (const d of r.disciplines) lines.push(`- ${d}`);
    lines.push("");
  }
  lines.push(
    "## Classic fit",
    "",
    `| Supported | Approximate | Unsupported |`,
    `| ---: | ---: | ---: |`,
    `| ${r.counts.supported} | ${r.counts.approximate} | ${r.counts.unsupported} |`,
    ""
  );
  lines.push("## Slot map", "");
  for (const s of r.slots) {
    const classic = [s.classic.skeleton, ...(s.classic.blocks ?? [])].filter(Boolean).join(" / ");
    lines.push(
      `- **${String(s.n).padStart(2, "0")}. ${s.title}** — \`${s.fit}\`${classic ? ` → ${classic}` : ""}`
    );
    lines.push(`  - ${s.classic.note}`);
  }
  lines.push("");
  if (r.intake.length) {
    lines.push("## Intake before generate", "");
    for (const i of r.intake) lines.push(`- ${i}`);
    lines.push("");
  }
  if (r.mismatchReport.length) {
    lines.push("## Gaps", "");
    for (const g of r.mismatchReport) lines.push(`- ${g}`);
    lines.push("");
  }
  lines.push(
    "## Theme tokens (guess)",
    "",
    "```json",
    JSON.stringify(r.themeTokens, null, 2),
    "```",
    ""
  );
  return lines.join("\n");
}

export function buildSkillMarkdown(opts: {
  name: string;
  displayName: string;
  description: string;
  corePrinciple: string | null;
  disciplines: string[];
  intake: string[];
  checks: string[];
  bans: string[];
  slots: SlotMapping[];
  theme: Record<string, string>;
}): string {
  const supported = opts.slots.filter((s) => s.fit === "supported");
  const approx = opts.slots.filter((s) => s.fit === "approximate");
  const unsup = opts.slots.filter((s) => s.fit === "unsupported");

  return `---
name: ${opts.name}
description: >
  ${opts.description.replace(/\s+/g, " ").trim()}
metadata:
  level: "genre-poc"
  version: "0.1"
  engine: classic
  look: classic
---

# ${opts.displayName}

POC skill compiled from an uploaded methodology pack. Constrains Classic plan/fill only.
Does not invent new layouts, masters, or chart kinds.

${opts.corePrinciple ? `## Core principle\n\n${opts.corePrinciple}\n` : ""}
## Irreducible disciplines

${opts.disciplines.map((d) => `- ${d}`).join("\n") || "- (none parsed)"}

## Hard limits (Classic inventory)

- Look: \`classic\` only
- Skeletons allowed: ${CLASSIC_INVENTORY.skeletons.join(", ")}
- Blocks allowed: ${CLASSIC_INVENTORY.blocks.join(", ")}
- Never promise freeform HTML, SVG exhibits, UI mockups, logo walls, or custom masters

## Preferred slot behaviour

${opts.slots
  .map((s) => {
    const target = [s.classic.skeleton, ...(s.classic.blocks ?? [])].filter(Boolean).join(" + ");
    return `- Slide ${s.n} (${s.title}): ${s.fit}${target ? ` → ${target}` : ""}. ${s.classic.note}`;
  })
  .join("\n")}

## Intake (ask only what is missing)

${opts.intake.map((i) => `- ${i}`).join("\n") || "- Use the analyst's stated topic; ask one clarifying question if the thesis is missing."}

## Checks while writing

${opts.checks.map((c) => `- ${c}`).join("\n") || "- Every figure must be a ref from the slide's material."}

## Bans

${opts.bans.map((b) => `- ${b}`).join("\n") || "- Do not invent layouts outside the Classic inventory."}

## Fit summary

- Supported slots: ${supported.length}
- Approximate slots: ${approx.length}
- Unsupported slots: ${unsup.length}${unsup.length ? ` (${unsup.map((s) => s.n).join(", ")})` : ""}

## Theme guess (for a future look skill; not auto-published)

\`\`\`json
${JSON.stringify(opts.theme, null, 2)}
\`\`\`
`;
}

export function buildOutlineSeed(slots: SlotMapping[]): { title: string; message?: string }[] {
  return slots
    .filter((s) => !/^cover$/i.test(s.title.trim()))
    .map((s) => ({
      title: s.title.replace(/^\d+\s*[·.:—–-]\s*/, "").trim() || s.title,
      ...(s.classic.message ? { message: s.classic.message } : {}),
    }));
}

export function buildMismatchReport(slots: SlotMapping[]): string[] {
  const out: string[] = [];
  for (const s of slots.filter((x) => x.fit !== "supported")) {
    out.push(`Slide ${s.n} (${s.title}): ${s.fit} — ${s.classic.note}`);
  }
  if (!slots.some((s) => s.fit === "unsupported")) {
    out.push(
      "No fully unsupported slots flagged — still verify approximate mappings on a real run."
    );
  }
  out.push(
    "PPTX will be produced by the Classic storyboard → pptxgenjs path, not by converting the HTML example."
  );
  return out;
}
