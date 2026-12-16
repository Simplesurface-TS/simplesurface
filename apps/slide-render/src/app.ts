/**
 * The HTTP surface: POST /render, POST /measure, POST /pdf and a health check. Plain node:http, nothing else listening.
 *
 *   POST /render   { css, slides: [{ html }] } -> 200 { slides: [{ n, png (base64) }], ms }
 *   POST /measure  { css, slides: [{ html }] } -> 200 { slides: [{ n, boxes }], ms }   (measure.ts: each run of words,
 *                  figure and chart where the page draws it, for editing on the slide)
 *   POST /pdf      { css, slides: [{ html }] } -> 200 { slides: [{ n, pdf (base64, one page) }], ms }   (the deck's PDF
 *                  download: the API joins the pages)
 *   POST /layout   { css, slides: [{ html }], icons? } -> 200 { slides: [{ n, layout }], ms }   (layout.ts: every box, block of
 *                  words, table and chart slot where the page draws it, for the deck's PowerPoint download)
 *   Either: 400 bad request, 413 over a bound, 429 busy, 500 the browser failed
 *   GET  /health  200 { ok: true } (also /healthz; Cloud Run's front end answers paths ending in "z" itself, so the
 *                 API probes /health)
 */
import http from "node:http";
import { Busy, type Renderer } from "./render.js";
import { MAX_BODY_BYTES, parseRenderRequest } from "./request.js";

class TooLarge extends Error {}

function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"] ?? "0");
    if (declared > limit) return reject(new TooLarge(`the body is over ${limit} bytes`));
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new TooLarge(`the body is over ${limit} bytes`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(json),
    "cache-control": "no-store",
  });
  res.end(json);
}

export function createApp(
  renderer: Renderer,
  log: (line: object) => void = (l) => console.log(JSON.stringify(l))
): http.Server {
  return http.createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && (path === "/health" || path === "/healthz")) {
      return send(res, 200, { ok: true, ...renderer.load() });
    }
    if (path !== "/render" && path !== "/measure" && path !== "/pdf" && path !== "/layout")
      return send(res, 404, { error: "not found" });
    if (req.method !== "POST") return send(res, 405, { error: "POST only" });

    void (async () => {
      const t0 = Date.now();
      let raw: Buffer;
      try {
        raw = await readBody(req, MAX_BODY_BYTES);
      } catch (e) {
        if (e instanceof TooLarge) return send(res, 413, { error: e.message });
        return send(res, 400, { error: "the body could not be read" });
      }
      let body: unknown;
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {
        return send(res, 400, { error: "the body is not JSON" });
      }
      const parsed = parseRenderRequest(body);
      if (!parsed.ok) {
        return send(res, parsed.tooLarge ? 413 : 400, { error: parsed.error });
      }
      try {
        if (path === "/measure") {
          const pages = await renderer.measure(parsed.req);
          const ms = Date.now() - t0;
          log({ msg: "measured", slides: pages.length, ms });
          return send(res, 200, { slides: pages, ms });
        }
        if (path === "/layout") {
          const pages = await renderer.layout(parsed.req);
          const ms = Date.now() - t0;
          log({ msg: "laid out", slides: pages.length, ms });
          return send(res, 200, { slides: pages, ms });
        }
        if (path === "/pdf") {
          const pages = await renderer.pdf(parsed.req);
          const ms = Date.now() - t0;
          log({ msg: "printed", slides: pages.length, ms });
          return send(res, 200, {
            slides: pages.map((p) => ({ n: p.n, pdf: p.pdf.toString("base64") })),
            ms,
          });
        }
        const pages = await renderer.render(parsed.req);
        const ms = Date.now() - t0;
        log({ msg: "rendered", slides: pages.length, ms });
        return send(res, 200, {
          slides: pages.map((p) => ({ n: p.n, png: p.png.toString("base64") })),
          ms,
        });
      } catch (e) {
        if (e instanceof Busy) return send(res, 429, { error: e.message });
        log({ msg: `${path.slice(1)} failed`, error: (e as Error).message, ms: Date.now() - t0 });
        return send(res, 500, { error: "the pages could not be drawn" });
      }
    })();
  });
}
