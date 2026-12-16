// Reads a PowerPoint the way an analyst sees it: slides in presentation order, each with its title, text boxes,
// tables and the numbers behind its charts (charts live in separate parts of the file, not in the slide's own XML).
import { strFromU8, unzipSync } from "fflate";

export type DeckChart = {
  title: string;
  type: string;
  series: { name: string; points: [string, string][] }[];
};
export type DeckSlide = {
  n: number;
  path: string;
  title: string;
  texts: string[];
  tables: string[][][];
  charts: DeckChart[];
};

const unescape = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
// Icon fonts (Wingdings arrows, Harvey balls) use private-use characters that mean nothing as text.
const clean = (s: string) =>
  s
    .replace(/[\uE000-\uF8FF\u200B\v]/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();

/** The text of each paragraph (a:p) in a fragment, one string per non-empty paragraph. */
export function paragraphs(xml: string): string[] {
  return [...xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>|<a:p [^>]*>([\s\S]*?)<\/a:p>/g)]
    .map((m) =>
      clean(
        unescape(
          [...(m[1] ?? m[2]).matchAll(/<a:t>([\s\S]*?)<\/a:t>|<a:t [^>]*>([\s\S]*?)<\/a:t>/g)]
            .map((t) => t[1] ?? t[2])
            .join("")
        )
      )
    )
    .filter(Boolean);
}

export function relTargets(relsXml: string): Map<string, { type: string; target: string }> {
  const out = new Map<string, { type: string; target: string }>();
  for (const m of relsXml.matchAll(/<Relationship ([^>]*)\/?>/g)) {
    const id = /Id="([^"]+)"/.exec(m[1])?.[1];
    const type = /Type="([^"]+)"/.exec(m[1])?.[1] || "";
    const target = /Target="([^"]+)"/.exec(m[1])?.[1] || "";
    if (id) out.set(id, { type, target });
  }
  return out;
}

/** `ppt/slides/slide3.xml` + `../charts/chart2.xml` → `ppt/charts/chart2.xml` */
export function resolvePath(from: string, target: string) {
  if (target.startsWith("/")) return target.slice(1);
  const parts = from.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

const excelDate = (serial: number) =>
  new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000).toISOString().slice(0, 7);

function points(block: string): string[] {
  const isDate = /<c:formatCode>[^<]*(yy|mmm|m\/d|d-m)[^<]*<\/c:formatCode>/i.test(block);
  const pts: string[] = [];
  for (const m of block.matchAll(/<c:pt idx="(\d+)"[^>]*>\s*<c:v>([\s\S]*?)<\/c:v>/g)) {
    let v = unescape(m[2]).trim();
    if (/^-?\d+\.\d{7,}$/.test(v)) v = String(Number(Number(v).toPrecision(6))); // 0.14000000000000001 → 0.14
    pts[Number(m[1])] = isDate && /^\d{4,6}(\.\d+)?$/.test(v) ? excelDate(Number(v)) : v;
  }
  return pts;
}

function parseChart(xml: string): DeckChart {
  const titleXml = /<c:title>([\s\S]*?)<\/c:title>/.exec(xml)?.[1] || "";
  const type = /<c:(\w+?)Chart>/.exec(xml)?.[1] || "chart";
  const series = [...xml.matchAll(/<c:ser>([\s\S]*?)<\/c:ser>/g)].map((s) => {
    const name = unescape(/<c:tx>[\s\S]*?<c:v>([\s\S]*?)<\/c:v>/.exec(s[1])?.[1] || "").trim();
    const cats = points(/<c:(?:cat|xVal)>([\s\S]*?)<\/c:(?:cat|xVal)>/.exec(s[1])?.[1] || "");
    const vals = points(/<c:(?:val|yVal)>([\s\S]*?)<\/c:(?:val|yVal)>/.exec(s[1])?.[1] || "");
    const n = Math.max(cats.length, vals.length);
    const pts: [string, string][] = [];
    for (let i = 0; i < n; i++)
      if (vals[i] !== undefined) pts.push([cats[i] ?? String(i + 1), vals[i]]);
    return { name, points: pts };
  });
  return { title: clean(paragraphs(titleXml).join(" ")), type, series };
}

export function readDeck(buf: Uint8Array): DeckSlide[] {
  const files = unzipSync(buf);
  const read = (p: string) => (files[p] ? strFromU8(files[p]) : "");
  const pres = read("ppt/presentation.xml");
  const presRels = relTargets(read("ppt/_rels/presentation.xml.rels"));
  // Presentation order comes from the slide id list, not from the file names.
  const order = [...pres.matchAll(/<p:sldId [^>]*r:id="([^"]+)"/g)]
    .map((m) => presRels.get(m[1])?.target)
    .filter((t): t is string => !!t)
    .map((t) => resolvePath("ppt/presentation.xml", t));
  return order.map((path, i) => {
    const xml = read(path);
    const rels = relTargets(read(path.replace(/slides\/(slide\d+\.xml)$/, "slides/_rels/$1.rels")));
    const tables = [...xml.matchAll(/<a:tbl>([\s\S]*?)<\/a:tbl>/g)].map((t) =>
      [...t[1].matchAll(/<a:tr[ >]([\s\S]*?)<\/a:tr>/g)].map((r) =>
        [...r[1].matchAll(/<a:tc[ >]([\s\S]*?)<\/a:tc>|<a:tc\/>/g)].map((c) =>
          clean(paragraphs(c[1] || "").join(" "))
        )
      )
    );
    let title = "";
    const texts: string[] = [];
    for (const sp of xml
      .replace(/<a:tbl>[\s\S]*?<\/a:tbl>/g, "")
      .matchAll(/<p:sp>([\s\S]*?)<\/p:sp>/g)) {
      const ph = /<p:ph [^>]*type="(\w+)"/.exec(sp[1])?.[1];
      if (ph && ["sldNum", "dt", "ftr"].includes(ph)) continue;
      const text = paragraphs(sp[1]).join("\n");
      if (!text) continue;
      if (!title && (ph === "title" || ph === "ctrTitle")) title = text.replace(/\n/g, " ");
      else texts.push(text);
    }
    const charts: DeckChart[] = [];
    for (const m of xml.matchAll(/<c:chart [^>]*r:id="([^"]+)"/g)) {
      const rel = rels.get(m[1]);
      if (rel?.type.endsWith("/chart"))
        charts.push(parseChart(read(resolvePath(path, rel.target))));
    }
    return {
      n: i + 1,
      path,
      title: title || (texts[0] || "").split("\n")[0].slice(0, 120),
      texts,
      tables,
      charts,
    };
  });
}

export const chartText = (c: DeckChart) =>
  `Chart${c.title ? ` "${c.title}"` : ""} (${c.type}): ${c.series.map((s) => `${s.name ? `${s.name}: ` : ""}${s.points.map(([k, v]) => `${k} ${v}`).join("; ")}`).join(" | ")}`;

const tableText = (t: string[][]) => `Table:\n${t.map((r) => r.join(" | ")).join("\n")}`;

/** A slide as short passages an agent can quote and cite: title + text boxes, then each table and chart. */
export function slidePassages(s: DeckSlide): string[] {
  const out: string[] = [];
  let buf = `Slide ${s.n} title: ${s.title}`;
  for (const t of s.texts) {
    if (buf.length + t.length > 700 && buf) {
      out.push(buf);
      buf = "";
    }
    buf = buf ? `${buf}\n${t}` : t;
  }
  if (buf) out.push(buf);
  for (const t of s.tables) out.push(tableText(t).slice(0, 2000));
  for (const c of s.charts) out.push(chartText(c).slice(0, 2000));
  return out;
}

/** One block of plain text per slide (for whole-deck checks). */
export const slideBlock = (s: DeckSlide) => `Slide ${s.n}: ${slidePassages(s).join("\n")}`;

/** Words on a slide, tables and charts included — used to skip dividers and near-empty slides. */
export const slideWords = (s: DeckSlide) =>
  slidePassages(s).join(" ").split(/\s+/).filter(Boolean).length;
