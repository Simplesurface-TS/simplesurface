import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtemp, rm, writeFile, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Registry, loadRegistry } from "../src/registry.js";
import {
  RegistryLoadError,
  PersonaNotAllowedError,
  PersonaNotFoundError,
  ToolNotAllowedError,
  ToolNotFoundError,
} from "../src/errors.js";
import { createMockContext, silentLogger } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, "fixtures");
const FIXTURE_PERSONAS = path.join(FIXTURES, "personas");
const FIXTURE_TOOLS = path.join(FIXTURES, "tools");

interface TmpRoot {
  dir: string;
  personasDir: string;
  toolsDir: string;
}

async function makeTmpRoot(prefix: string): Promise<TmpRoot> {
  const dir = await mkdtemp(path.join(tmpdir(), `blitz-registry-${prefix}-`));
  const personasDir = path.join(dir, "skills");
  const toolsDir = path.join(dir, "tools");
  await writeFile(path.join(dir, ".keep"), "");
  await rm(personasDir, { recursive: true, force: true });
  await rm(toolsDir, { recursive: true, force: true });
  await import("node:fs/promises").then((fs) => fs.mkdir(personasDir, { recursive: true }));
  await import("node:fs/promises").then((fs) => fs.mkdir(toolsDir, { recursive: true }));
  return { dir, personasDir, toolsDir };
}

/** Copy the two known-valid skills + tools into a fresh tmp root. */
async function seedValid(root: TmpRoot): Promise<void> {
  await copyFile(
    path.join(FIXTURE_PERSONAS, "alpha-skill.md"),
    path.join(root.personasDir, "alpha-skill.md")
  );
  await copyFile(
    path.join(FIXTURE_PERSONAS, "beta-skill.md"),
    path.join(root.personasDir, "beta-skill.md")
  );
  await copyFile(
    path.join(FIXTURE_TOOLS, "calc-tool.ts"),
    path.join(root.toolsDir, "calc-tool.ts")
  );
  await copyFile(
    path.join(FIXTURE_TOOLS, "echo-tool.ts"),
    path.join(root.toolsDir, "echo-tool.ts")
  );
}

describe("Registry.loadAll", () => {
  let roots: TmpRoot[] = [];

  beforeEach(() => {
    roots = [];
  });

  afterEach(async () => {
    for (const r of roots) {
      await rm(r.dir, { recursive: true, force: true });
    }
  });

  it("loads a clean fixture set in production mode", async () => {
    const root = await makeTmpRoot("prod-ok");
    roots.push(root);
    await seedValid(root);

    const reg = new Registry(silentLogger);
    await reg.loadAll({
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      mode: "production",
      logger: silentLogger,
    });

    expect(reg.size()).toEqual({ personas: 2, tools: 2 });
  });

  it("throws in production mode when a skill is malformed", async () => {
    const root = await makeTmpRoot("prod-malformed");
    roots.push(root);
    await seedValid(root);
    await copyFile(
      path.join(FIXTURE_PERSONAS, "malformed-missing-desc.md"),
      path.join(root.personasDir, "malformed-missing-desc.md")
    );

    const reg = new Registry(silentLogger);
    await expect(
      reg.loadAll({
        personasDir: root.personasDir,
        toolsDir: root.toolsDir,
        mode: "production",
        logger: silentLogger,
      })
    ).rejects.toBeInstanceOf(RegistryLoadError);
  });

  it("warns and skips malformed files in development mode", async () => {
    const root = await makeTmpRoot("dev-skip");
    roots.push(root);
    await seedValid(root);
    await copyFile(
      path.join(FIXTURE_PERSONAS, "malformed-missing-desc.md"),
      path.join(root.personasDir, "malformed-missing-desc.md")
    );
    await copyFile(
      path.join(FIXTURE_TOOLS, "no-default.ts"),
      path.join(root.toolsDir, "no-default.ts")
    );

    const warn = vi.fn();
    const reg = new Registry(silentLogger);
    await reg.loadAll({
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      mode: "development",
      logger: { info: () => {}, warn, error: () => {} },
    });

    expect(reg.size()).toEqual({ personas: 2, tools: 2 });
    // Two warnings: one for the bad skill, one for the bad tool.
    expect(warn.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("defaults to production mode when no mode is passed", async () => {
    const root = await makeTmpRoot("default-mode");
    roots.push(root);
    await seedValid(root);
    await copyFile(
      path.join(FIXTURE_PERSONAS, "malformed-missing-desc.md"),
      path.join(root.personasDir, "malformed-missing-desc.md")
    );

    const reg = new Registry(silentLogger);
    await expect(
      reg.loadAll({
        personasDir: root.personasDir,
        toolsDir: root.toolsDir,
        logger: silentLogger,
      })
    ).rejects.toBeInstanceOf(RegistryLoadError);
  });

  // NOTE: duplicate-name collisions across files are blocked earlier
  // by the filename-must-match-frontmatter-name rule in the loader,
  // so the defensive duplicate-name branch in loadAll isn't
  // reachable in the current filesystem-scan model. The branch is
  // retained as belt-and-suspenders for future scan modes (e.g.
  // nested directories). Coverage sacrifice is acceptable.
});

describe("Registry policy gates", () => {
  let root: TmpRoot;

  beforeEach(async () => {
    root = await makeTmpRoot("gates");
    await seedValid(root);
  });

  afterEach(async () => {
    await rm(root.dir, { recursive: true, force: true });
  });

  async function build(): Promise<Registry> {
    return loadRegistry({
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      mode: "production",
      logger: silentLogger,
    });
  }

  it("lists all skills when no orgId is given", async () => {
    const reg = await build();
    const names = reg
      .listPersonas()
      .map((s) => s.name)
      .sort();
    expect(names).toEqual(["alpha-skill", "beta-skill"]);
  });

  it("listPersonas filters by allowed_orgs", async () => {
    const reg = await build();
    // beta-skill allows only org-one + org-two; alpha allows "*"
    expect(
      reg
        .listPersonas("org-one")
        .map((s) => s.name)
        .sort()
    ).toEqual(["alpha-skill", "beta-skill"]);
    expect(reg.listPersonas("org-stranger").map((s) => s.name)).toEqual(["alpha-skill"]);
  });

  it("getPersona returns the skill and accepts a compatible orgId", async () => {
    const reg = await build();
    expect(reg.getPersona("alpha-skill").name).toBe("alpha-skill");
    expect(reg.getPersona("beta-skill", "org-one").name).toBe("beta-skill");
  });

  it("getPersona throws PersonaNotFoundError for unknown names", async () => {
    const reg = await build();
    expect(() => reg.getPersona("no-such-skill")).toThrow(PersonaNotFoundError);
  });

  it("getPersona throws PersonaNotAllowedError when orgId is outside allowed_orgs", async () => {
    const reg = await build();
    expect(() => reg.getPersona("beta-skill", "org-other")).toThrow(PersonaNotAllowedError);
  });

  it("listTools without a skill returns all tools", async () => {
    const reg = await build();
    expect(
      reg
        .listTools()
        .map((t) => t.name)
        .sort()
    ).toEqual(["calc-tool", "echo-tool"]);
  });

  it("listTools filters to the skill's allowed_tools", async () => {
    const reg = await build();
    expect(reg.listTools("alpha-skill").map((t) => t.name)).toEqual(["calc-tool"]);
    expect(
      reg
        .listTools("beta-skill")
        .map((t) => t.name)
        .sort()
    ).toEqual(["calc-tool", "echo-tool"]);
    // Unknown skill → empty list, never throws.
    expect(reg.listTools("no-skill")).toEqual([]);
  });

  it("getTool honours the skill's allowed_tools whitelist", async () => {
    const reg = await build();
    expect(reg.getTool("calc-tool", { personaName: "alpha-skill" }).name).toBe("calc-tool");
    expect(() => reg.getTool("echo-tool", { personaName: "alpha-skill" })).toThrow(
      ToolNotAllowedError
    );
  });

  it("getTool throws ToolNotFoundError when the tool does not exist", async () => {
    const reg = await build();
    expect(() => reg.getTool("missing-tool", { personaName: "alpha-skill" })).toThrow(
      ToolNotFoundError
    );
  });

  it("getTool throws PersonaNotFoundError when the context skill is unknown", async () => {
    const reg = await build();
    expect(() => reg.getTool("calc-tool", { personaName: "no-such-skill" })).toThrow(
      PersonaNotFoundError
    );
  });
});

describe("Registry single-file reload and remove", () => {
  let root: TmpRoot;

  beforeEach(async () => {
    root = await makeTmpRoot("reload");
    await seedValid(root);
  });

  afterEach(async () => {
    await rm(root.dir, { recursive: true, force: true });
  });

  it("reloadPersona swaps the in-memory entry", async () => {
    const reg = await loadRegistry({
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      mode: "development",
      logger: silentLogger,
    });
    expect(reg.getPersona("alpha-skill").trigger_keywords).toEqual(["alpha", "test"]);

    await writeFile(
      path.join(root.personasDir, "alpha-skill.md"),
      `---
name: alpha-skill
description: Alpha, updated.
trigger_keywords:
  - reloaded
allowed_tools:
  - calc-tool
allowed_orgs: "*"
---
updated body
`
    );
    await reg.reloadPersona(path.join(root.personasDir, "alpha-skill.md"));
    expect(reg.getPersona("alpha-skill").trigger_keywords).toEqual(["reloaded"]);
  });

  it("reloadTool swaps the in-memory entry", async () => {
    const reg = await loadRegistry({
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      mode: "development",
      logger: silentLogger,
    });
    const oldTool = reg.getTool("calc-tool", { personaName: "alpha-skill" });
    const oldResult = await oldTool.execute({ a: 1, b: 2 }, createMockContext());
    expect((oldResult as { sum: number }).sum).toBe(3);

    // Overwrite with a new implementation.
    const newSrc = `import { z } from "zod";
export default {
  name: "calc-tool",
  description: "Reloaded: returns a - b.",
  schema: z.object({ a: z.number(), b: z.number() }),
  execute: async (input) => ({ sum: input.a - input.b }),
  metadata: { requires_network: false, idempotent: true },
};
`;
    await writeFile(path.join(root.toolsDir, "calc-tool.ts"), newSrc);
    await reg.reloadTool(path.join(root.toolsDir, "calc-tool.ts"));

    const newTool = reg.getTool("calc-tool", { personaName: "alpha-skill" });
    const newResult = await newTool.execute({ a: 1, b: 2 }, createMockContext());
    expect((newResult as { sum: number }).sum).toBe(-1);
  });

  it("reloadPersona logs a warning and keeps the old entry on failure", async () => {
    const warn = vi.fn();
    const reg = await loadRegistry({
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      mode: "development",
      logger: { info: () => {}, warn, error: () => {} },
    });

    await writeFile(path.join(root.personasDir, "alpha-skill.md"), `---\nname: alpha-skill\n---\n`);
    await reg.reloadPersona(path.join(root.personasDir, "alpha-skill.md"));

    expect(
      warn.mock.calls.some((args) => String(args[0]).includes("persona hot-reload failed"))
    ).toBe(true);
    // Old entry survives.
    expect(reg.getPersona("alpha-skill")).toBeDefined();
  });

  it("reloadTool logs a warning and keeps the old entry on failure", async () => {
    const warn = vi.fn();
    const reg = await loadRegistry({
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      mode: "development",
      logger: { info: () => {}, warn, error: () => {} },
    });

    // Truly broken module — empty default export.
    await writeFile(path.join(root.toolsDir, "calc-tool.ts"), `export default {};\n`);
    await reg.reloadTool(path.join(root.toolsDir, "calc-tool.ts"));
    expect(warn.mock.calls.some((args) => String(args[0]).includes("tool hot-reload failed"))).toBe(
      true
    );
    expect(reg.getTool("calc-tool", { personaName: "alpha-skill" })).toBeDefined();
  });

  it("removeByPath drops the matching skill entry", async () => {
    const reg = await loadRegistry({
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      mode: "development",
      logger: silentLogger,
    });
    reg.removeByPath(path.join(root.personasDir, "alpha-skill.md"));
    expect(reg.size().personas).toBe(1);
    expect(() => reg.getPersona("alpha-skill")).toThrow(PersonaNotFoundError);
  });

  it("removeByPath drops the matching tool entry", async () => {
    const reg = await loadRegistry({
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      mode: "development",
      logger: silentLogger,
    });
    reg.removeByPath(path.join(root.toolsDir, "echo-tool.ts"));
    expect(reg.size().tools).toBe(1);
  });

  it("removeByPath is a no-op when the path is unknown", async () => {
    const reg = await loadRegistry({
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      mode: "development",
      logger: silentLogger,
    });
    reg.removeByPath(path.join(root.personasDir, "not-present.md"));
    expect(reg.size()).toEqual({ personas: 2, tools: 2 });
  });

  it("getLoadOptions returns the directories the registry was loaded from", async () => {
    const reg = await loadRegistry({
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      mode: "development",
      logger: silentLogger,
    });
    const opts = reg.getLoadOptions();
    expect(opts?.personasDir).toBe(root.personasDir);
    expect(opts?.toolsDir).toBe(root.toolsDir);
  });
});

describe("Registry default logger path", () => {
  it("constructs without an explicit logger and still works", async () => {
    const root = await makeTmpRoot("default-logger");
    try {
      await seedValid(root);
      const reg = new Registry();
      await reg.loadAll({
        personasDir: root.personasDir,
        toolsDir: root.toolsDir,
        mode: "production",
      });
      expect(reg.size().personas).toBe(2);
    } finally {
      await rm(root.dir, { recursive: true, force: true });
    }
  });
});
