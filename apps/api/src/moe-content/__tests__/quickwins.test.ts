/**
 * The quick wins (content/quickwins): every setting, rule and copy key the node editability audit asked for.
 *
 * - golden: each area's outputs (quickwins/<area>.ts) match golden-quickwins/<area>/* byte for byte, with an empty store
 *   and with every key overridden under the kill switch (MOE_CONTENT_STORE=0). The fixtures were taken on the code
 *   before any read moved to the store.
 * - reach: every quick-win key is registered, its getter returns a draft in a bench draft scope, and the draft reaches
 *   its area's output (a text key's sentinel shows; a number's or a rule's changes the output), or the site's source
 *   reads the getter where no fixture can reach it (quickwins/<area>.ts readAtSite).
 * - registry: every quick-win key fills a slot on its node.
 *
 * Fixtures are written only with UPDATE_GOLDEN=1. A missing fixture fails.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const judged = vi.hoisted(() => {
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

// Looks (S4): two looks of the probe's own beside the catalogue's, so the card read's look lines reach their output
// (quickwins/artefact-probe.ts read-artefact-look.txt). Nothing else these areas compose lists the looks.
vi.mock("../../simpleslides/bench/looks.js", async (orig) => {
  const real = (await orig()) as { offeredLooks: () => { id: string }[] };
  const probe = (id: string, name: string) => ({
    id,
    name,
    when: `The ${name} probe.`,
    tags: [],
    swatches: [],
  });
  const looks = [probe("probe-a", "Probe A"), probe("probe-b", "Probe B")];
  return {
    ...real,
    offeredLooks: () => [
      ...real.offeredLooks().filter((l) => !looks.some((p) => p.id === l.id)),
      ...looks,
    ],
  };
});

import "../all-sites.js";
import { MOE_NODES, QUICKWIN_HOME, QUICKWIN_KEYS, QUICKWIN_RULES } from "@simplesurface/shared";
import { marks, sentinelFor, sentinelSnapshot } from "./sentinels.js";
import {
  __clearDeriveMemoForTests,
  content,
  EMPTY_SNAPSHOT,
  registeredDefaults,
  setSnapshot,
  withContentScope,
  type ContentScope,
} from "../store.js";
import type { AreaHarness } from "./quickwins/harness.js";
import { harness as lines } from "./quickwins/lines.js";
import { harness as offer } from "./quickwins/offer.js";
import { harness as turn } from "./quickwins/turn.js";
import { harness as research } from "./quickwins/research.js";
import { harness as voice } from "./quickwins/voice.js";
import { harness as filing } from "./quickwins/filing.js";
import { harness as files } from "./quickwins/files.js";
import { harness as jobs } from "./quickwins/jobs.js";
import { harness as suggestions } from "./quickwins/suggestions.js";
import { harness as images } from "./quickwins/images.js";
import { harness as deepResearch } from "./quickwins/deep-research.js";
import { harness as history } from "./quickwins/history.js";
import { harness as collab } from "./quickwins/collab.js";
// H3: the words around Moe's situational record.
import { harness as situation } from "./quickwins/situation.js";
// H4: every action confirmed, and Stop means stop.
import { harness as confirm } from "./quickwins/confirm.js";
// H5: the receipt under an answer.
import { harness as receipt } from "./quickwins/receipt.js";
// K8: Moe knows the room.
import { harness as room } from "./quickwins/room.js";
// C6: the design check.
import { harness as designCheck } from "./quickwins/design-check.js";
// Money M1: the words around every amount.
import { harness as money } from "./quickwins/money.js";
// 28 Nov: the figure check after Make.
import { harness as figureCheck } from "./quickwins/figure-check.js";

const AREAS: AreaHarness[] = [
  lines,
  offer,
  turn,
  research,
  voice,
  filing,
  files,
  jobs,
  suggestions,
  images,
  deepResearch,
  history,
  collab,
  situation,
  confirm,
  receipt,
  room,
  designCheck,
  money,
  figureCheck,
];
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HERE, "golden-quickwins");
const SRC = path.join(HERE, "..", "..");
const source = (rel: string) => fs.readFileSync(path.join(SRC, rel), "utf8");

function golden(name: string, text: string): void {
  const file = path.join(DIR, name);
  if (process.env.UPDATE_GOLDEN === "1") {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, "utf8");
  }
  expect(fs.existsSync(file), `golden-quickwins/${name} is missing (UPDATE_GOLDEN=1)`).toBe(true);
  expect(text, `golden-quickwins/${name}`).toBe(fs.readFileSync(file, "utf8"));
}

const fixturesOf = (area: string): string[] => {
  const dir = path.join(DIR, area);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => path.relative(dir, path.join(d.parentPath, d.name)).replace(/\\/g, "/"))
    .sort();
};

describe.each([
  { name: "an empty store", load: false },
  { name: "every key overridden, with MOE_CONTENT_STORE=0", load: true },
])("quick wins golden: with $name", ({ load }) => {
  beforeAll(() => {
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

  for (const a of AREAS)
    it(`${a.area}: every fixture, byte for byte`, async () => {
      const out = await a.compose();
      for (const [name, text] of Object.entries(out)) golden(`${a.area}/${name}`, text);
      if (process.env.UPDATE_GOLDEN !== "1")
        expect(Object.keys(out).sort()).toEqual(fixturesOf(a.area));
    });
});

const draftScope = (key: string, value: unknown): ContentScope => ({
  snap: EMPTY_SNAPSHOT,
  drafts: new Map([[key, value]]),
  draftOf: "00000000-0000-4000-8000-000000000001",
});

/**
 * A rule's draft for the reach test: one that says no to everything (a regex that never matches (RE2 runs it, so no lookahead), a word list of one
 * word no phrase holds), so any probe the rule said yes to changes the output.
 */
const ruleSentinel = (key: string): string =>
  QUICKWIN_RULES[key]?.form === "lines" ? "qw-sentinel-never-said" : String.raw`[^\s\S]`;

/**
 * A setting's draft for the reach test: one step up, or one step down when the default is already the key's maximum
 * (the store clamps every number to its range, so a draft past the maximum would read as the default).
 */
const numberSentinel = (meta: { max?: number; step?: number }, def: number): number => {
  const step = meta.step ?? 1;
  return meta.max !== undefined && def + step > meta.max ? def - step : def + step;
};

/** An area's outputs as one text; an area whose compose throws reaches nothing (its own golden test says why). */
async function composed(a: AreaHarness): Promise<string> {
  try {
    return Object.values(await a.compose()).join("\n");
  } catch (err) {
    return `compose failed: ${(err as Error).message}`;
  }
}

describe("quick wins reach", () => {
  const baseline = new Map<string, string>();
  beforeAll(async () => {
    __clearDeriveMemoForTests();
    for (const a of AREAS) baseline.set(a.area, await composed(a));
  });

  it("every quick-win key is defined by a site", () => {
    const defined = new Set(registeredDefaults().keys());
    const missing = QUICKWIN_KEYS.map((k) => k.key).filter((k) => !defined.has(k));
    expect(missing).toEqual([]);
  });

  it("every quick-win key fills a slot on its own node", () => {
    for (const meta of QUICKWIN_KEYS) {
      const home = QUICKWIN_HOME[meta.key]!;
      const node = MOE_NODES.find((n) => n.id === home.node);
      expect(node, `${meta.key}: node ${home.node}`).toBeDefined();
      const slot = node!.slots.find((s) => s.id === home.slot);
      expect(slot, `${meta.key}: slot ${home.slot} on ${home.node}`).toBeDefined();
      expect(slot!.fence).toBe("content");
      expect([slot!.content?.key, ...(slot!.content?.keys ?? [])]).toContain(meta.key);
    }
  });

  for (const meta of QUICKWIN_KEYS) {
    const key = meta.key;
    it(`${key} reaches its output`, async () => {
      const def = registeredDefaults().get(key);
      expect(def, `${key} is registered`).toBeDefined();
      const value =
        meta.kind === "rule"
          ? ruleSentinel(key)
          : meta.kind === "setting"
            ? numberSentinel(meta, def as number)
            : sentinelFor(key, def);
      const site = AREAS.map((a) => a.readAtSite[key]).find(Boolean);
      let reached = false;
      await withContentScope(draftScope(key, value), async () => {
        __clearDeriveMemoForTests();
        expect(content.get(key)).toEqual(value);
        if (site) return;
        // A text key's markers may land in several areas' outputs (a table whose entries several sites read):
        // every marker must show somewhere. A number or a rule must change some area's output.
        const texts = new Map<string, string>();
        for (const a of AREAS) texts.set(a.area, await composed(a));
        const wanted = meta.kind === "rule" ? [] : marks(key, def);
        const all = [...texts.values()].join("\n");
        reached = wanted.length
          ? wanted.every((m) => all.includes(m))
          : AREAS.some((a) => texts.get(a.area) !== baseline.get(a.area));
      });
      __clearDeriveMemoForTests();
      if (site) {
        const code = source(site.file);
        for (const r of site.reads) expect(code, `${site.file} reads ${key} by ${r}`).toContain(r);
      } else
        expect(reached, `${key}: a draft reaches no composed output and no site is listed`).toBe(
          true
        );
    });
  }
});
