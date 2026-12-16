import { describe, expect, it } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadPersonaFile,
  loadPersonasFromDir,
  loadToolFile,
  loadToolsFromDir,
  scanDirectories,
  consoleLogger,
} from "../src/loader.js";
import { RegistryLoadError } from "../src/errors.js";
import { createMockContext, silentLogger } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, "fixtures");
const personasDir = path.join(fixtures, "personas");
const toolsDir = path.join(fixtures, "tools");

describe("loadPersonaFile", () => {
  it("parses a valid persona with full frontmatter + body", async () => {
    const persona = await loadPersonaFile(path.join(personasDir, "alpha-skill.md"));
    expect(persona.name).toBe("alpha-skill");
    expect(persona.description).toContain("Alpha test skill");
    expect(persona.trigger_keywords).toEqual(["alpha", "test"]);
    expect(persona.allowed_tools).toEqual(["calc-tool"]);
    expect(persona.allowed_orgs).toBe("*");
    expect(persona.systemPromptFragment).toContain("System prompt fragment");
    expect(persona.sourcePath).toMatch(/alpha-skill\.md$/);
  });

  it("parses an array allowed_orgs", async () => {
    const persona = await loadPersonaFile(path.join(personasDir, "beta-skill.md"));
    expect(persona.allowed_orgs).toEqual(["org-one", "org-two"]);
    expect(persona.allowed_tools).toEqual(["calc-tool", "echo-tool"]);
  });

  it("rejects a persona missing required frontmatter fields", async () => {
    await expect(
      loadPersonaFile(path.join(personasDir, "malformed-missing-desc.md"))
    ).rejects.toThrow();
  });

  it("rejects a persona whose frontmatter name does not match the filename", async () => {
    await expect(loadPersonaFile(path.join(personasDir, "name-mismatch.md"))).rejects.toThrow(
      /does not match frontmatter name/
    );
  });
});

describe("loadPersonasFromDir", () => {
  it("loads valid personas, returns errors for the malformed ones, and ignores non-.md files", async () => {
    const result = await loadPersonasFromDir(personasDir, silentLogger);
    const names = result.entries.map((s) => s.name).sort();
    expect(names).toEqual(["alpha-skill", "beta-skill", "snake_case_skill"]);
    // Two bad files in the fixture dir: malformed-missing-desc and name-mismatch.
    expect(result.errors.length).toBe(2);
    for (const err of result.errors) {
      expect(err).toBeInstanceOf(RegistryLoadError);
    }
  });

  it("returns empty when the directory does not exist", async () => {
    const result = await loadPersonasFromDir(path.join(here, "does-not-exist"), silentLogger);
    expect(result.entries).toEqual([]);
    expect(result.errors).toEqual([]);
  });
});

describe("loadToolFile", () => {
  it("imports a valid tool module and validates its manifest", async () => {
    const tool = await loadToolFile(path.join(toolsDir, "calc-tool.ts"));
    expect(tool.name).toBe("calc-tool");
    expect(tool.metadata.idempotent).toBe(true);
    expect(typeof tool.execute).toBe("function");
    // Execute to prove the function survived the import round-trip.
    const result = (await tool.execute({ a: 2, b: 3 }, createMockContext())) as {
      sum: number;
    };
    expect(result.sum).toBe(5);
  });

  it("rejects a tool module with no default export", async () => {
    await expect(loadToolFile(path.join(toolsDir, "no-default.ts"))).rejects.toThrow(
      /no default export/
    );
  });

  it("rejects a tool whose default export is missing required manifest fields", async () => {
    await expect(loadToolFile(path.join(toolsDir, "bad-manifest.ts"))).rejects.toThrow();
  });

  it("rejects a tool whose manifest name does not match the filename", async () => {
    await expect(loadToolFile(path.join(toolsDir, "name-mismatch.ts"))).rejects.toThrow(
      /does not match manifest name/
    );
  });
});

describe("loadToolsFromDir", () => {
  it("loads valid tools, returns errors for malformed ones, and ignores non-TS files", async () => {
    const result = await loadToolsFromDir(toolsDir, silentLogger);
    const names = result.entries.map((t) => t.name).sort();
    expect(names).toEqual(["calc-tool", "echo-tool", "snake_case_tool"]);
    // Three bad files: no-default, bad-manifest, name-mismatch.
    expect(result.errors.length).toBe(3);
  });

  it("returns empty when the directory does not exist", async () => {
    const result = await loadToolsFromDir(path.join(here, "no-such-dir"), silentLogger);
    expect(result.entries).toEqual([]);
    expect(result.errors).toEqual([]);
  });
});

describe("scanDirectories", () => {
  it("runs persona + tool scans in parallel and returns both results", async () => {
    const { personas, tools } = await scanDirectories({
      personasDir,
      toolsDir,
      logger: silentLogger,
    });
    expect(personas.entries.length).toBe(3);
    expect(tools.entries.length).toBe(3);
  });

  it("defaults to console logger when none is passed", async () => {
    // Just exercise the default-logger branch without asserting output;
    // pointing at an empty fixture dir so nothing gets logged anyway.
    await scanDirectories({
      personasDir: path.join(here, "does-not-exist"),
      toolsDir: path.join(here, "does-not-exist"),
    });
  });
});

describe("consoleLogger", () => {
  it("exposes info/warn/error entry points", () => {
    expect(typeof consoleLogger.info).toBe("function");
    expect(typeof consoleLogger.warn).toBe("function");
    expect(typeof consoleLogger.error).toBe("function");
  });
});
