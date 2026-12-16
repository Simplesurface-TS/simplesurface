"use client";

/**
 * A designed slide on screen: the shared layout's elements drawn at design size (960 × 540, one
 * pixel per point), in Arimo with kerning and ligatures off, so every line is the line the layout
 * measured (and the .pptx's Arial wraps the same). The screen decides nothing: it draws the lines
 * as given.
 */

import {
  Banknote,
  Battery,
  Building2,
  Calendar,
  Coins,
  Cpu,
  Droplets,
  Factory,
  FlaskConical,
  Fuel,
  Gauge,
  Gavel,
  Globe,
  Handshake,
  Landmark,
  Leaf,
  Lightbulb,
  MapPin,
  Package,
  Percent,
  Recycle,
  Rocket,
  Scale,
  Ship,
  ShieldAlert,
  ShoppingCart,
  Store,
  Target,
  TrendingDown,
  TrendingUp,
  TriangleAlert,
  Truck,
  Users,
  Warehouse,
  Wrench,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useId, type CSSProperties, type ReactNode } from "react";

import {
  SLIDE_H,
  SLIDE_W,
  type DrawEl,
  type El,
  type IconName,
  type ShapeEl,
  type SlideLayout,
  type TableEl,
  type TextEl,
  type TextRun,
} from "@simplesurface/shared/design";

/** Screen slides draw in Arimo, which has Arial's widths (the .pptx is Arial): lines break alike. */
const SLIDE_FONT = 'var(--font-arimo), Arimo, Arial, "Liberation Sans", sans-serif';

/**
 * A slide's font stack: the slide theme's font (SlideLayout.font) first when it is not Arial, then the Arial stack. The
 * layout already wrapped every line with that font's widths, so a screen without the font only draws other glyphs.
 */
function slideFontFamily(font: string | undefined): string {
  if (!font || font.trim().toLowerCase() === "arial") return SLIDE_FONT;
  return `"${font.replace(/"/g, "")}", ${SLIDE_FONT}`;
}

export const ICON: Record<IconName, LucideIcon> = {
  "trending-up": TrendingUp,
  "trending-down": TrendingDown,
  factory: Factory,
  truck: Truck,
  ship: Ship,
  package: Package,
  warehouse: Warehouse,
  globe: Globe,
  landmark: Landmark,
  scale: Scale,
  gavel: Gavel,
  coins: Coins,
  banknote: Banknote,
  percent: Percent,
  zap: Zap,
  battery: Battery,
  fuel: Fuel,
  droplets: Droplets,
  leaf: Leaf,
  recycle: Recycle,
  cpu: Cpu,
  wrench: Wrench,
  "flask-conical": FlaskConical,
  users: Users,
  "building-2": Building2,
  store: Store,
  "shopping-cart": ShoppingCart,
  handshake: Handshake,
  "shield-alert": ShieldAlert,
  "triangle-alert": TriangleAlert,
  target: Target,
  lightbulb: Lightbulb,
  rocket: Rocket,
  gauge: Gauge,
  calendar: Calendar,
  "map-pin": MapPin,
};

/** Text settings every text on a slide takes; the font itself is the slide's (DesignedSlide), inherited. */
const TEXT: CSSProperties = {
  fontKerning: "none",
  fontVariantLigatures: "none",
  fontFeatureSettings: '"kern" 0, "liga" 0, "clig" 0',
  textRendering: "optimizeSpeed",
};

function Runs({ runs }: { runs: TextRun[] }) {
  return (
    <>
      {runs.map((r, i) => {
        const style: CSSProperties = {
          fontWeight: r.bold ? 700 : 400,
          ...(r.color ? { color: r.color } : {}),
        };
        return (
          <span key={i} style={style}>
            {r.text}
          </span>
        );
      })}
    </>
  );
}

function Text({ el }: { el: TextEl }) {
  const h = el.lines.length * el.lineHeight;
  const top =
    el.valign === "middle" ? (el.box.h - h) / 2 : el.valign === "bottom" ? el.box.h - h : 0;
  return (
    <div
      style={{
        ...TEXT,
        position: "absolute",
        left: el.box.x,
        top: el.box.y + top,
        width: el.box.w,
        fontSize: el.size,
        // A lab frame's title names its own typeface (the template's heading font); every other text inherits.
        fontFamily: el.font ? slideFontFamily(el.font) : undefined,
        lineHeight: `${el.lineHeight}px`,
        color: el.color,
        fontStyle: el.italic ? "italic" : undefined,
        letterSpacing: el.tracking ? `${el.tracking}px` : undefined,
        textAlign: el.align,
      }}
    >
      {el.lines.map((l, i) => (
        <div key={i} style={{ height: el.lineHeight, whiteSpace: "pre" }}>
          <Runs runs={l.runs} />
        </div>
      ))}
    </div>
  );
}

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
  return pts.map((p) => p.join(",")).join(" ");
}

/** The vector marks of one slide (or one chart), in one SVG layer, in order. */
function Vector({ els, marker }: { els: DrawEl[]; marker: string }) {
  return (
    <svg
      width={SLIDE_W}
      height={SLIDE_H}
      viewBox={`0 0 ${SLIDE_W} ${SLIDE_H}`}
      style={{ position: "absolute", left: 0, top: 0, overflow: "visible", pointerEvents: "none" }}
      aria-hidden
    >
      <defs>
        <marker
          id={marker}
          viewBox="0 0 10 10"
          refX={9}
          refY={5}
          markerWidth={7}
          markerHeight={7}
          orient="auto-start-reverse"
        >
          <path d="M0,0 L10,5 L0,10 z" fill="context-stroke" />
        </marker>
      </defs>
      {els.map((e, i) => {
        const pe: CSSProperties = { pointerEvents: "visiblePainted" };
        switch (e.kind) {
          case "line":
            return (
              <line
                key={i}
                x1={e.x1}
                y1={e.y1}
                x2={e.x2}
                y2={e.y2}
                stroke={e.color}
                strokeWidth={e.width}
                strokeDasharray={e.dash ? "3 3" : undefined}
                markerEnd={e.arrow ? `url(#${marker})` : undefined}
                markerStart={e.arrow === "both" ? `url(#${marker})` : undefined}
              />
            );
          case "path":
            return (
              <path
                key={i}
                d={e.d}
                fill={e.fill ?? "none"}
                stroke={e.stroke}
                strokeWidth={e.strokeWidth}
                style={pe}
              />
            );
          case "ellipse":
            return (
              <ellipse
                key={i}
                cx={e.box.x + e.box.w / 2}
                cy={e.box.y + e.box.h / 2}
                rx={e.box.w / 2}
                ry={e.box.h / 2}
                fill={e.fill ?? "none"}
                stroke={e.stroke}
                strokeWidth={e.strokeWidth}
                style={pe}
              />
            );
          case "shape":
            return (
              <polygon
                key={i}
                points={shapePoints(e)}
                fill={e.fill}
                transform={
                  e.rotate
                    ? `rotate(${e.rotate} ${e.box.x + e.box.w / 2} ${e.box.y + e.box.h / 2})`
                    : undefined
                }
              />
            );
          case "rect":
            return (
              <rect
                key={i}
                x={e.box.x}
                y={e.box.y}
                width={Math.max(0, e.box.w)}
                height={Math.max(0, e.box.h)}
                rx={e.radius}
                fill={e.fill ?? "none"}
                stroke={e.stroke}
                strokeWidth={e.strokeWidth}
                strokeDasharray={e.dash ? "4 3" : undefined}
                style={e.num ? pe : undefined}
              />
            );
          default:
            return null;
        }
      })}
    </svg>
  );
}

function Icon({
  name,
  box,
  color,
}: {
  name: IconName;
  box: { x: number; y: number; w: number; h: number };
  color: string;
}) {
  const C = ICON[name];
  return (
    <span
      style={{
        position: "absolute",
        left: box.x,
        top: box.y,
        width: box.w,
        height: box.h,
        display: "block",
      }}
      aria-hidden
    >
      <C size={box.w} color={color} strokeWidth={1.75} />
    </span>
  );
}

function Table({ el }: { el: TableEl }) {
  let y = el.box.y;
  const out: ReactNode[] = [];
  el.rows.forEach((row, ri) => {
    let x = el.box.x;
    row.cells.forEach((c, ci) => {
      const w = el.cols[ci] ?? 0;
      const h = c.lines.length * (c.size * 1.2);
      out.push(
        <div
          key={`${ri}:${ci}`}
          style={{
            ...TEXT,
            position: "absolute",
            left: x,
            top: y,
            width: w,
            height: row.h,
            background: c.fill,
            color: c.color,
            fontSize: c.size,
            lineHeight: `${+(c.size * 1.2).toFixed(2)}px`,
            textAlign: c.align,
            padding: `${(row.h - h) / 2}px ${el.pad}px 0`,
            boxSizing: "border-box",
          }}
        >
          {c.lines.map((l, li) => (
            <div key={li} style={{ whiteSpace: "pre" }}>
              <Runs runs={l.runs} />
            </div>
          ))}
        </div>
      );
      x += w;
    });
    y += row.h;
    out.push(
      <div
        key={`rule:${ri}`}
        style={{
          position: "absolute",
          left: el.box.x,
          top: y - row.rule.width / 2,
          width: el.box.w,
          height: row.rule.width,
          background: row.rule.color,
        }}
      />
    );
  });
  return <>{out}</>;
}

/** Elements in order: consecutive vector marks share one SVG layer; text, icons and tables sit between. */
function Layer({ els }: { els: El[] }) {
  const marker = `mkdes${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const out: ReactNode[] = [];
  let run: DrawEl[] = [];
  const flush = () => {
    if (run.length) out.push(<Vector key={`v${out.length}`} els={run} marker={marker} />);
    run = [];
  };
  for (const e of els) {
    if (e.kind === "text") {
      flush();
      out.push(<Text key={`t${out.length}`} el={e} />);
    } else if (e.kind === "icon") {
      flush();
      out.push(<Icon key={`i${out.length}`} name={e.name} box={e.box} color={e.color} />);
    } else if (e.kind === "table") {
      flush();
      out.push(<Table key={`b${out.length}`} el={e} />);
    } else if (e.kind === "chart") {
      flush();
      out.push(<Layer key={`c${out.length}`} els={e.marks} />);
    } else run.push(e);
  }
  flush();
  return <>{out}</>;
}

/** One designed slide at design size. */
export function DesignedSlide({ layout, paper }: { layout: SlideLayout; paper: string }) {
  return (
    <div
      className="mks-slide"
      data-testid="designed-slide"
      style={{
        ...TEXT,
        fontFamily: slideFontFamily(layout.font),
        position: "relative",
        width: SLIDE_W,
        height: SLIDE_H,
        overflow: "hidden",
        background: layout.paper ?? paper,
        fontSize: 11,
      }}
    >
      <Layer els={layout.elements} />
    </div>
  );
}
