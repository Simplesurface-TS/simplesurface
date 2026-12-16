"use client";

/**
 * Copy a chart as a picture: draw it off-screen at a fixed size, turn the SVG into a 2x PNG on a canvas (title,
 * legend and source line included, on white), and put that on the clipboard so it pastes into Word, PowerPoint or
 * Excel. Browsers that refuse image clipboard writes get a PNG download instead.
 */
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ChartSpec } from "@simplesurface/simpledoc";
import { ChartFigure, figureHeight, legendItems } from "./chart-figure";
import { EXPORT_PALETTE } from "./chart-palette";

const WIDTH = 720;
const PAD = 20;

export const sourceLine = (spec: ChartSpec): string =>
  spec.sourceNs.length ? `Source: ${spec.sourceNs.map((n) => `[${n}]`).join(", ")}` : "";

/** A file name for the PNG: the chart title, else "chart". */
export function chartFileName(spec: ChartSpec): string {
  const base = spec.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${base || "chart"}.png`;
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line);
      line = w;
    } else line = next;
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = `${kept[maxLines - 1]!.replace(/\s+\S*$/, "")}…`;
    return kept;
  }
  return lines;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("The chart could not be drawn."));
    img.src = src;
  });
}

/** Draw `spec` off-screen and return its SVG markup at `width` x `height`. */
function renderSvgMarkup(spec: ChartSpec, width: number, height: number): string {
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:${height}px;pointer-events:none`;
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    flushSync(() =>
      root.render(
        <ChartFigure spec={spec} width={width} height={height} palette={EXPORT_PALETTE} />
      )
    );
    const svg =
      host.querySelector<SVGSVGElement>("svg.recharts-surface") ?? host.querySelector("svg");
    if (!svg) throw new Error("The chart could not be drawn.");
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
    return new XMLSerializer().serializeToString(svg);
  } finally {
    root.unmount();
    host.remove();
  }
}

/** The chart as a PNG (white background, `scale` x pixels). */
export async function renderChartPng(spec: ChartSpec, scale = 2): Promise<Blob> {
  const plotH = figureHeight(spec, WIDTH - PAD * 2);
  const plotW = WIDTH - PAD * 2;
  const svgUrl = URL.createObjectURL(
    new Blob([renderSvgMarkup(spec, plotW, plotH)], { type: "image/svg+xml;charset=utf-8" })
  );
  try {
    const img = await loadImage(svgUrl);
    const probe = document.createElement("canvas").getContext("2d");
    if (!probe) throw new Error("This browser cannot draw the chart picture.");
    const p = EXPORT_PALETTE;

    probe.font = `600 18px ${p.font}`;
    const titleLines = spec.title ? wrapLines(probe, spec.title, plotW, 2) : [];
    const legend = legendItems(spec, p);
    const source = sourceLine(spec);
    const titleH = titleLines.length ? titleLines.length * 24 + 8 : 0;
    const legendH = legend.length ? 26 : 0;
    const sourceH = source ? 26 : 0;
    const height = PAD + titleH + legendH + plotH + sourceH + (source ? 0 : PAD - 8);

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(WIDTH * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser cannot draw the chart picture.");
    ctx.scale(scale, scale);
    ctx.fillStyle = p.paper;
    ctx.fillRect(0, 0, WIDTH, height);

    let y = PAD;
    ctx.textBaseline = "top";
    if (titleLines.length) {
      ctx.fillStyle = p.ink;
      ctx.font = `600 18px ${p.font}`;
      titleLines.forEach((line, i) => ctx.fillText(line, PAD, y + i * 24));
      y += titleH;
    }
    if (legend.length) {
      ctx.font = `12px ${p.font}`;
      let x = PAD;
      for (const item of legend) {
        const w = ctx.measureText(item.name).width;
        if (x + 16 + w > WIDTH - PAD && x > PAD) break;
        ctx.fillStyle = item.color;
        ctx.fillRect(x, y + 3, 10, 10);
        ctx.fillStyle = p.axis;
        ctx.fillText(item.name, x + 16, y + 1);
        x += 16 + w + 18;
      }
      y += legendH;
    }
    ctx.drawImage(img, PAD, y, plotW, plotH);
    y += plotH;
    if (source) {
      ctx.fillStyle = p.axis;
      ctx.font = `12px ${p.font}`;
      ctx.fillText(source, PAD, y + 4);
    }

    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("The chart picture could not be made."))),
        "image/png"
      )
    );
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export type CopyOutcome = "copied" | "downloaded";

export interface CopyDeps {
  /** Writes an image to the clipboard; rejects when the browser refuses. */
  writeImage: (png: Promise<Blob>) => Promise<void>;
  download: (blob: Blob, fileName: string) => void;
}

export const browserCopyDeps: CopyDeps = {
  writeImage: async (png) => {
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
      throw new Error("Image copy is not available here.");
    }
    // The blob is passed as a promise so Safari keeps the click's permission while the picture is drawn.
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
  },
  download: downloadBlob,
};

/**
 * Copy the chart picture; when the browser refuses an image on the clipboard, save the PNG instead.
 * Throws only when the picture itself could not be made.
 */
export async function copyChartImage(
  spec: ChartSpec,
  deps: CopyDeps = browserCopyDeps,
  render: (spec: ChartSpec) => Promise<Blob> = renderChartPng
): Promise<CopyOutcome> {
  const png = render(spec);
  // Avoid an unhandled rejection while the clipboard path takes its turn; the awaits below surface it.
  png.catch(() => undefined);
  try {
    await deps.writeImage(png);
    return "copied";
  } catch {
    const blob = await png;
    deps.download(blob, chartFileName(spec));
    return "downloaded";
  }
}
