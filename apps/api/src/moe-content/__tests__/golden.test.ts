/**
 * The content store's safety net: every prompt and message Moe composes, snapshotted from fixed fixtures on the code
 * as it was before any read moved to the store (golden/*.txt, taken at 1dd615ab). With an empty store the switched
 * code gives the same bytes; with every key overridden and the kill switch on (MOE_CONTENT_STORE=0), too.
 *
 * Fixtures are written only with UPDATE_GOLDEN=1. A missing fixture fails.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const judged = vi.hoisted(() => {
  // A machine's env never reaches the golden: these change models, kits and the make_file spec.
  for (const k of [
    "MOE_MODEL",
    "VOICE_MODEL",
    "VOICE_CHECK_MODEL",
    "MOE_TIER",
    "DOCUMENT_SKILLS_DIR",
    "MOE_CONTENT_STORE",
    "FILE_BOX_URL",
  ])
    delete process.env[k];
  return [] as unknown[];
});

vi.mock("../../moe-next/llm.js", async (orig) => ({
  ...((await orig()) as object),
  chatJSON: vi.fn(async (o: { messages: unknown }) => {
    judged.push(o.messages);
    return { data: { results: [] }, calls: [] };
  }),
}));

import { composeGolden } from "./compose.js";
import { sentinelSnapshot } from "./sentinels.js";
import { __clearDeriveMemoForTests, EMPTY_SNAPSHOT, setSnapshot } from "../store.js";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "golden");

/** Compare `text` with golden/<name>; UPDATE_GOLDEN=1 writes it instead. */
function golden(name: string, text: string): void {
  const file = path.join(DIR, name);
  if (process.env.UPDATE_GOLDEN === "1") {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, "utf8");
  }
  expect(fs.existsSync(file), `golden/${name} is missing (UPDATE_GOLDEN=1 writes it)`).toBe(true);
  expect(text, `golden/${name}`).toBe(fs.readFileSync(file, "utf8"));
}

const MODES = [
  { name: "an empty store", load: false },
  { name: "every key overridden, with MOE_CONTENT_STORE=0", load: true },
];

describe.each(MODES)("golden: composed prompts with $name", ({ load }) => {
  beforeAll(() => {
    expect(process.env.MOE_MODEL).toBeUndefined();
    if (load) {
      setSnapshot(sentinelSnapshot());
      process.env.MOE_CONTENT_STORE = "0";
    }
    __clearDeriveMemoForTests();
  });
  afterAll(() => {
    setSnapshot(EMPTY_SNAPSHOT);
    delete process.env.MOE_CONTENT_STORE;
    __clearDeriveMemoForTests();
  });

  it("every fixture, byte for byte", async () => {
    const out = await composeGolden(judged);
    for (const [name, text] of Object.entries(out)) golden(name, text);
    const fixtures = fs
      .readdirSync(DIR, { recursive: true, withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => path.relative(DIR, path.join(d.parentPath, d.name)).replace(/\\/g, "/"))
      .sort();
    expect(Object.keys(out).sort()).toEqual(fixtures);
  });
});
