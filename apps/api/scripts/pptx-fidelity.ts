/**
 * The deck .pptx fidelity bench (local, no model, no spend): fixture decks drawn by today's code, each exported to
 * PowerPoint and drawn by the slide renderer, so the two can be compared slide by slide.
 *
 *   SLIDE_RENDER_URL=http://127.0.0.1:8791 npx tsx scripts/pptx-fidelity.ts <out dir> [v1 deck.json …]
 *
 * For each deck it writes, under <out>/<deck>/: deck.json (the stored deck), browser/slide-NN.png (the renderer's
 * drawing: the faithful copy), layout.json (POST /layout: every box where the browser put it) and deck.pptx (the export
 * as it ships). The PowerPoint side is drawn by strategy-and-product/pptx-engine-2026-11-23/tools (PowerPoint by COM).
 *
 * With UPDATE_FIXTURES=1 it also writes what the CI fidelity check reads (src/simpleslides/__tests__/fixtures/layouts/
 * <deck>.json: the deck without its embedded faces, and each page's layout).
 */
import fs from "node:fs";
import path from "node:path";
import type { SimpleDeck } from "@simplesurface/shared";
import type { SlideKit } from "../src/simpleslides/deck.js";
import { deckPptx } from "../src/simpleslides/export-pptx.js";
import { layoutSlides, renderSlides } from "../src/lib/slide-render.js";
import { PPTX_DECKS, withoutFaces } from "../src/simpleslides/__tests__/fixtures/pptx-decks.js";

const out = process.argv[2];
if (!out || !process.env.SLIDE_RENDER_URL) {
  console.error("usage: SLIDE_RENDER_URL=… tsx scripts/pptx-fidelity.ts <out dir> [deck.json …]");
  process.exit(2);
}

async function one(name: string, deck: SimpleDeck, kit: SlideKit | null) {
  const dir = path.join(out!, name);
  fs.mkdirSync(path.join(dir, "browser"), { recursive: true });
  fs.writeFileSync(path.join(dir, "deck.json"), JSON.stringify(deck));
  const log = (msg: string, f?: Record<string, unknown>) => console.log(name, msg, f ?? "");
  const pngs = await renderSlides(deck, { log });
  if (!pngs) throw new Error("the renderer did not draw the deck");
  pngs.forEach((p) =>
    fs.writeFileSync(path.join(dir, "browser", `slide-${String(p.n).padStart(2, "0")}.png`), p.png)
  );
  const layouts = await layoutSlides(deck, { log });
  if (!layouts) throw new Error("the renderer did not lay out the deck");
  fs.writeFileSync(path.join(dir, "layout.json"), JSON.stringify(layouts));
  if (process.env.UPDATE_FIXTURES === "1" && kit) {
    const fx = path.join("src", "simpleslides", "__tests__", "fixtures", "layouts");
    fs.mkdirSync(fx, { recursive: true });
    fs.writeFileSync(
      path.join(fx, `${name}.json`),
      JSON.stringify({ deck: { ...deck, css: withoutFaces(deck.css) }, kit, layouts })
    );
  }
  const t0 = Date.now();
  const pptx = await deckPptx(deck, { log, kit });
  fs.writeFileSync(path.join(dir, "deck.pptx"), pptx);
  console.log(
    name,
    `${deck.slides.length} slides, pptx ${pptx.length} bytes in ${Date.now() - t0} ms`
  );
}

const only = process.env.ONLY?.split(",");
for (const [name, make] of Object.entries(PPTX_DECKS)) {
  if (only && !only.includes(name)) continue;
  const d = make();
  await one(name, d.deck, d.kit);
}
for (const file of process.argv.slice(3)) {
  const name = path.basename(file, ".json");
  if (only && !only.includes(name)) continue;
  await one(name, JSON.parse(fs.readFileSync(file, "utf8")) as SimpleDeck, null);
}
