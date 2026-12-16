/**
 * slide-render: a private Cloud Run service that draws simpleslides pages as PNGs, so a reviewer can look at a deck
 * the way the analyst sees it, and prints them as PDF pages for the deck's Download (deploy/slide-render/cloudbuild-slide-render.yaml). Started with `node dist/server.js`.
 */
import { createApp } from "./app.js";
import { Renderer, findChromium } from "./render.js";

const executablePath = findChromium();
if (!executablePath) {
  console.error(JSON.stringify({ msg: "no Chromium found; set CHROMIUM_PATH" }));
  process.exit(1);
}

const renderer = new Renderer({
  executablePath,
  maxActive: Number(process.env.RENDER_MAX_ACTIVE ?? "") || 2,
  noSandbox: process.env.CHROMIUM_NO_SANDBOX === "1",
});
const server = createApp(renderer);
const port = Number(process.env.PORT ?? "") || 8080;
server.listen(port, "0.0.0.0", () => {
  console.log(JSON.stringify({ msg: "slide-render listening", port }));
});

const stop = () => {
  server.close();
  void renderer.close().finally(() => process.exit(0));
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
