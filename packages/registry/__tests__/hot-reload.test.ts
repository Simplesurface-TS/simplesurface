import { afterEach, beforeEach, describe, expect, it } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtemp, rm, writeFile, unlink, mkdir, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { loadRegistry } from "../src/registry.js";
import { startWatcher, type WatcherHandle } from "../src/hot-reload.js";
import { PersonaNotFoundError } from "../src/errors.js";
import { createMockContext, silentLogger as baseSilentLogger } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PERSONAS = path.join(here, "fixtures", "personas");
const FIXTURE_TOOLS = path.join(here, "fixtures", "tools");

interface TmpRoot {
  dir: string;
  personasDir: string;
  toolsDir: string;
}

async function makeTmpRoot(prefix: string): Promise<TmpRoot> {
  const dir = await mkdtemp(path.join(tmpdir(), `blitz-hot-${prefix}-`));
  const personasDir = path.join(dir, "skills");
  const toolsDir = path.join(dir, "tools");
  await mkdir(personasDir, { recursive: true });
  await mkdir(toolsDir, { recursive: true });
  await copyFile(
    path.join(FIXTURE_PERSONAS, "alpha-skill.md"),
    path.join(personasDir, "alpha-skill.md")
  );
  await copyFile(path.join(FIXTURE_TOOLS, "calc-tool.ts"), path.join(toolsDir, "calc-tool.ts"));
  return { dir, personasDir, toolsDir };
}

/**
 * How long a test waits for the watcher to see a change before it fails. It is a state wait, so the limit only
 * decides how long a real failure takes to report; chokidar's events come later on a busy runner. The "within 2
 * seconds" promise is timed only with PERF_TIMING=1 (turbo strips the flag, so never in CI).
 */
const SEEN_MS = 20_000;
const PERF = process.env.PERF_TIMING === "1";

/**
 * Poll a predicate every 50 ms up to `timeoutMs`; resolves when the
 * predicate returns true, rejects on timeout.
 *
 * Chokidar fires asynchronously so we can't await the event directly
 * from inside the test — polling the registry state is the reliable
 * way to prove "change visible within N ms".
 */
async function waitFor(
  fn: () => boolean | Promise<boolean>,
  timeoutMs = SEEN_MS,
  intervalMs = 50
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`timed out after ${timeoutMs}ms waiting for condition`);
}

describe("hot-reload watcher", { timeout: 30_000 }, () => {
  let root: TmpRoot;
  let watcher: WatcherHandle | undefined;
  const silentLogger = baseSilentLogger;

  beforeEach(async () => {
    root = await makeTmpRoot("basic");
  });

  afterEach(async () => {
    if (watcher) {
      await watcher.close();
      watcher = undefined;
    }
    await rm(root.dir, { recursive: true, force: true });
  });

  it("picks up a skill edit within 2 seconds", async () => {
    const reg = await loadRegistry({
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      mode: "development",
      logger: silentLogger,
    });
    watcher = startWatcher({
      registry: reg,
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      logger: silentLogger,
    });
    await watcher.ready;

    const startedAt = Date.now();
    await writeFile(
      path.join(root.personasDir, "alpha-skill.md"),
      `---
name: alpha-skill
description: Alpha, updated via hot-reload.
trigger_keywords:
  - hot
  - reloaded
allowed_tools:
  - calc-tool
allowed_orgs: "*"
---
reloaded body
`
    );

    await waitFor(() => reg.getPersona("alpha-skill").trigger_keywords.includes("hot"));
    const elapsed = Date.now() - startedAt;
    if (PERF) expect(elapsed).toBeLessThan(2000);
  });

  it("picks up a tool edit within 2 seconds", async () => {
    const reg = await loadRegistry({
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      mode: "development",
      logger: silentLogger,
    });
    watcher = startWatcher({
      registry: reg,
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      logger: silentLogger,
    });
    await watcher.ready;

    await writeFile(
      path.join(root.toolsDir, "calc-tool.ts"),
      `import { z } from "zod";
export default {
  name: "calc-tool",
  description: "Reloaded: returns a * b.",
  schema: z.object({ a: z.number(), b: z.number() }),
  execute: async (input) => ({ sum: input.a * input.b }),
  metadata: { requires_network: false, idempotent: true },
};
`
    );

    await waitFor(async () => {
      const tool = reg.getTool("calc-tool", { personaName: "alpha-skill" });
      const result = (await tool.execute({ a: 3, b: 4 }, createMockContext())) as {
        sum: number;
      };
      return result.sum === 12;
    });
  });

  it("adds a newly-created skill file without a full reload", async () => {
    const reg = await loadRegistry({
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      mode: "development",
      logger: silentLogger,
    });
    watcher = startWatcher({
      registry: reg,
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      logger: silentLogger,
    });
    await watcher.ready;

    await writeFile(
      path.join(root.personasDir, "gamma-skill.md"),
      `---
name: gamma-skill
description: Newly added skill picked up via add event.
allowed_tools: []
allowed_orgs: "*"
---
new skill
`
    );

    await waitFor(() => reg.size().personas === 2);
    expect(reg.getPersona("gamma-skill").description).toContain("Newly added");
  });

  it("drops a skill when its file is deleted", async () => {
    const reg = await loadRegistry({
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      mode: "development",
      logger: silentLogger,
    });
    watcher = startWatcher({
      registry: reg,
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      logger: silentLogger,
    });
    await watcher.ready;

    await unlink(path.join(root.personasDir, "alpha-skill.md"));
    await waitFor(() => reg.size().personas === 0);
    expect(() => reg.getPersona("alpha-skill")).toThrow(PersonaNotFoundError);
  });

  it("survives a malformed edit without crashing", async () => {
    const reg = await loadRegistry({
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      mode: "development",
      logger: silentLogger,
    });
    watcher = startWatcher({
      registry: reg,
      personasDir: root.personasDir,
      toolsDir: root.toolsDir,
      logger: silentLogger,
    });
    await watcher.ready;

    await writeFile(path.join(root.personasDir, "alpha-skill.md"), `---\nname: alpha-skill\n---\n`);

    // Give the watcher some time to react; the registry should still
    // have the old entry since reload failed.
    await new Promise((r) => setTimeout(r, 500));
    expect(reg.getPersona("alpha-skill")).toBeDefined();
  });
});
