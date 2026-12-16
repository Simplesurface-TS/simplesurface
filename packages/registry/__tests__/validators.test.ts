import { describe, expect, it } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { personaFrontmatterSchema, toolManifestSchema } from "../src/validators.js";
import { loadPersonaFile, loadToolFile } from "../src/loader.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PERSONAS = path.join(here, "fixtures", "personas");
const FIXTURE_TOOLS = path.join(here, "fixtures", "tools");

/**
 * Sprint-3 relaxation: names may be kebab-case OR snake_case so
 * Moe's snake_case tool names (web_search, read_block, …) can live
 * in the registry alongside the Sprint-2 kebab-style names.
 */
describe("name validator", () => {
  const baseFrontmatter = {
    description: "test",
    allowed_tools: [],
    allowed_orgs: "*" as const,
  };

  it("accepts kebab-case skill names", () => {
    expect(() =>
      personaFrontmatterSchema.parse({ ...baseFrontmatter, name: "kebab-case-skill" })
    ).not.toThrow();
  });

  it("accepts snake_case skill names", () => {
    expect(() =>
      personaFrontmatterSchema.parse({ ...baseFrontmatter, name: "web_search" })
    ).not.toThrow();
  });

  it("accepts mixed kebab/snake identifiers", () => {
    expect(() =>
      personaFrontmatterSchema.parse({ ...baseFrontmatter, name: "write_to-block" })
    ).not.toThrow();
  });

  it("rejects uppercase names", () => {
    expect(() =>
      personaFrontmatterSchema.parse({ ...baseFrontmatter, name: "WebSearch" })
    ).toThrow();
  });

  it("rejects names starting with a digit", () => {
    expect(() => personaFrontmatterSchema.parse({ ...baseFrontmatter, name: "1tool" })).toThrow();
  });

  it("rejects names with spaces", () => {
    expect(() =>
      personaFrontmatterSchema.parse({ ...baseFrontmatter, name: "web search" })
    ).toThrow();
  });

  it("accepts snake_case inside allowed_tools arrays", () => {
    expect(() =>
      personaFrontmatterSchema.parse({
        ...baseFrontmatter,
        name: "demo",
        allowed_tools: ["web_search", "kebab-case-tool", "read_pdf"],
      })
    ).not.toThrow();
  });

  it("accepts a snake_case tool manifest (proxied via schema)", () => {
    const manifest = {
      name: "snake_case_tool",
      description: "ok",
      schema: { parse: () => ({}) },
      execute: async () => ({}),
      metadata: { requires_network: false, idempotent: true },
    };
    expect(() => toolManifestSchema.parse(manifest)).not.toThrow();
  });
});

/**
 * End-to-end loader check: a real snake_case fixture file reads +
 * parses through the same loader path the Fastify plugin uses.
 */
describe("loader round-trip for snake_case fixtures", () => {
  it("loads a snake_case persona file", async () => {
    const persona = await loadPersonaFile(path.join(FIXTURE_PERSONAS, "snake_case_skill.md"));
    expect(persona.name).toBe("snake_case_skill");
    expect(persona.allowed_tools).toContain("snake_case_tool");
  });

  it("loads a snake_case tool file", async () => {
    const tool = await loadToolFile(path.join(FIXTURE_TOOLS, "snake_case_tool.ts"));
    expect(tool.name).toBe("snake_case_tool");
  });
});
