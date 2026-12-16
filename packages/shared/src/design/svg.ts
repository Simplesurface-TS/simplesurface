/**
 * Laid-out elements as one SVG string (simpleslides, slice 1): the marks and the text a chart block drew into its Frame
 * (charts.ts), written as SVG so a deck page made of HTML can hold a chart code drew. The same elements DesignedSlide
 * draws on screen, without React; units stay points, and the `viewBox` scales them to the slot the page gives the chart.
 * Pure: every value is code's own, every text escaped.
 */

import type { Box } from "./geometry.js";
import type { DrawEl, El, ShapeEl, TextEl } from "./elements.js";

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A number as an attribute: finite and short ("12.5", never "NaN"). */
const n = (v: number) => (Number.isFinite(v) ? String(Math.round(v * 100) / 100) : "0");

/** A colour as an attribute: only "#RRGGBB" (or "none"); anything else draws nothing. */
const color = (c: string | undefined) => (c && /^#[0-9a-f]{3,8}$/i.test(c) ? c : "none");

function shapePoints(s: ShapeEl): string {
  const { x, y, w, h } = s.box;
  const d = h / 2;
  const pts: [number, number][] =
    s.shape === "chevron"
      ? [
          [x, y],
          [x + w - d, y],
          [x + w, y + h / 2],
          [x + w - d, y + h],
          [x, y + h],
          [x + d, y + h / 2],
        ]
      : s.shape === "homePlate"
        ? [
            [x, y],
            [x + w - d, y],
            [x + w, y + h / 2],
            [x + w - d, y + h],
            [x, y + h],
          ]
        : s.shape === "triangle"
          ? [
              [x + w / 2, y],
              [x + w, y + h],
              [x, y + h],
            ]
          : s.shape === "downTriangle"
            ? [
                [x, y],
                [x + w, y],
                [x + w / 2, y + h],
              ]
            : [
                [x + w / 2, y],
                [x + w, y + h / 2],
                [x + w / 2, y + h],
                [x, y + h / 2],
              ];
  return pts.map((p) => `${n(p[0])},${n(p[1])}`).join(" ");
}

/**
 * A page's own type for a drawing's words (simpleslides, 19 Nov): the attributes that set a text of `size` points, as
 * the page's kit sets it. Given, a text carries no letter-spacing and the drawing names no face (it inherits the page's).
 */
export type KitType = (size: number) => string;

/** One text element as the layout wrapped it: one <text> per line, each run a <tspan>. */
function textSvg(el: TextEl, kit?: KitType): string {
  const h = el.lines.length * el.lineHeight;
  const top =
    el.valign === "middle" ? (el.box.h - h) / 2 : el.valign === "bottom" ? el.box.h - h : 0;
  const anchor = el.align === "center" ? "middle" : el.align === "right" ? "end" : "start";
  const x =
    el.align === "center"
      ? el.box.x + el.box.w / 2
      : el.align === "right"
        ? el.box.x + el.box.w
        : el.box.x;
  return el.lines
    .map((line, i) => {
      // The baseline sits about four fifths down the line pitch (Arial's ascent at the layout's line heights).
      const y = el.box.y + top + i * el.lineHeight + el.lineHeight * 0.78;
      const runs = line.runs
        .map(
          (r) =>
            `<tspan font-weight="${r.bold ? 700 : 400}"${r.color ? ` fill="${color(r.color)}"` : ""}>${esc(r.text)}</tspan>`
        )
        .join("");
      const size = kit ? kit(el.size) : `font-size="${n(el.size)}"`;
      const tracking = el.tracking && !kit ? ` letter-spacing="${n(el.tracking)}"` : "";
      return `<text x="${n(x)}" y="${n(y)}" ${size} fill="${color(el.color)}" text-anchor="${anchor}"${el.italic ? ' font-style="italic"' : ""}${tracking} xml:space="preserve">${runs}</text>`;
    })
    .join("");
}

function drawSvg(e: DrawEl, marker: string, kit?: KitType): string {
  switch (e.kind) {
    case "text":
      return textSvg(e, kit);
    case "line":
      return `<line x1="${n(e.x1)}" y1="${n(e.y1)}" x2="${n(e.x2)}" y2="${n(e.y2)}" stroke="${color(e.color)}" stroke-width="${n(e.width)}"${e.dash ? ' stroke-dasharray="3 3"' : ""}${e.arrow ? ` marker-end="url(#${marker})"` : ""}${e.arrow === "both" ? ` marker-start="url(#${marker})"` : ""}/>`;
    case "path":
      return `<path d="${esc(e.d)}" fill="${color(e.fill)}" stroke="${color(e.stroke)}"${e.strokeWidth ? ` stroke-width="${n(e.strokeWidth)}"` : ""}/>`;
    case "ellipse":
      return `<ellipse cx="${n(e.box.x + e.box.w / 2)}" cy="${n(e.box.y + e.box.h / 2)}" rx="${n(e.box.w / 2)}" ry="${n(e.box.h / 2)}" fill="${color(e.fill)}" stroke="${color(e.stroke)}"${e.strokeWidth ? ` stroke-width="${n(e.strokeWidth)}"` : ""}/>`;
    case "shape":
      return `<polygon points="${shapePoints(e)}" fill="${color(e.fill)}"${e.rotate ? ` transform="rotate(${n(e.rotate)} ${n(e.box.x + e.box.w / 2)} ${n(e.box.y + e.box.h / 2)})"` : ""}/>`;
    case "rect":
      return `<rect x="${n(e.box.x)}" y="${n(e.box.y)}" width="${n(Math.max(0, e.box.w))}" height="${n(Math.max(0, e.box.h))}"${e.radius ? ` rx="${n(e.radius)}"` : ""} fill="${color(e.fill)}" stroke="${color(e.stroke)}"${e.strokeWidth ? ` stroke-width="${n(e.strokeWidth)}"` : ""}${e.dash ? ' stroke-dasharray="4 3"' : ""}/>`;
    case "icon":
      // No icon set on the API side: a chart draws none, and nothing else reaches here.
      return "";
  }
}

/**
 * The elements a Frame holds, drawn into one SVG of the box they were laid out in (points). A chart's own marks are
 * drawn in order; a table is not a chart's and draws nothing here. `font` is the slide's font stack; with `kit`, the
 * words take the page's own type (KitType) and the drawing names no face.
 */
export function elementsToSvg(
  els: readonly El[],
  box: Box,
  opts: { font: string; id: string; kit?: KitType }
): string {
  const marker = `ss-arrow-${opts.id.replace(/[^A-Za-z0-9_-]/g, "")}`;
  const body = els
    .map((e) =>
      e.kind === "chart"
        ? e.marks.map((m) => drawSvg(m, marker, opts.kit)).join("")
        : e.kind === "table"
          ? ""
          : drawSvg(e, marker, opts.kit)
    )
    .join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${n(box.x)} ${n(box.y)} ${n(box.w)} ${n(box.h)}" width="100%" height="100%" preserveAspectRatio="xMidYMid meet"${opts.kit ? "" : ` font-family="${esc(opts.font)}"`} role="img">` +
    `<defs><marker id="${marker}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#5B6576"/></marker></defs>` +
    body +
    `</svg>`
  );
}
