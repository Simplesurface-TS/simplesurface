/**
 * The design skills (packages/shared/skills/design) as the slide maker uses them: the reading standard in every call,
 * a block's body only in the fill of a slide that chose that block.
 * Read through the document agents' loader (document-agents/skills.ts), so a broken skill fails before any spend.
 */
import { BLOCK_TYPES, type BlockType } from "@simplesurface/shared/design";
import type { Skill } from "@simplesurface/shared/skills";
import { agentKit } from "../document-agents/skills.js";

export type DesignKit = {
  base: Skill;
  blocks: Partial<Record<BlockType, Skill>>;
};

function kitOf(skills: readonly Skill[]): DesignKit {
  const base = skills.find((s) => s.name === "reading-standard");
  if (!base) throw new Error("The design skills have no reading-standard");
  const blocks: Partial<Record<BlockType, Skill>> = {};
  for (const s of skills) {
    const b = s.metadata.block as BlockType | undefined;
    if (b && (BLOCK_TYPES as readonly string[]).includes(b)) blocks[b] = s;
  }
  return { base, blocks };
}

export async function designKit(): Promise<DesignKit> {
  return kitOf((await agentKit("design")).skills);
}
