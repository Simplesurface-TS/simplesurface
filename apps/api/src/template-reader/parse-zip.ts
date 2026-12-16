import { strFromU8, unzipSync } from "fflate";

export type ParsedTemplateZip = {
  files: Map<string, string>;
  skillMd: string;
  runtimeMd: string | null;
  manifest: {
    title?: string;
    description?: string;
    canvas?: { width: number; height: number };
    playlist: string[];
  } | null;
  stylesCss: string | null;
  slideHtml: { path: string; html: string }[];
  previewPaths: string[];
};

function norm(path: string) {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

function findFile(files: Map<string, string>, endsWith: string): string | null {
  const hit = [...files.keys()].find((k) => k.toLowerCase().endsWith(endsWith.toLowerCase()));
  return hit ? files.get(hit)! : null;
}

function findAll(files: Map<string, string>, re: RegExp): { path: string; text: string }[] {
  return [...files.entries()]
    .filter(([k]) => re.test(k))
    .map(([path, text]) => ({ path, text }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** Unpack a Genspark-style skill zip into UTF-8 text parts. */
export function parseTemplateZip(bytes: Uint8Array): ParsedTemplateZip {
  const raw = unzipSync(bytes);
  const files = new Map<string, string>();
  for (const [name, data] of Object.entries(raw)) {
    const path = norm(name);
    if (path.endsWith("/") || path.includes("__MACOSX")) continue;
    // Skip binary previews — keep paths only when we need names.
    if (/\.(png|jpe?g|gif|webp|pdf|pptx)$/i.test(path)) {
      files.set(path, "");
      continue;
    }
    try {
      files.set(path, strFromU8(data));
    } catch {
      files.set(path, "");
    }
  }

  const skillMd = findFile(files, "SKILL.md");
  if (!skillMd) throw new Error("zip_missing_skill_md");

  const runtimeMd =
    findFile(files, "agent-runtime.md") ?? findFile(files, "references/agent-runtime.md") ?? null;

  const manifestRaw = [...files.entries()].find(([k]) => k.endsWith("manifest.json"))?.[1] ?? null;
  let manifest: ParsedTemplateZip["manifest"] = null;
  if (manifestRaw) {
    try {
      const j = JSON.parse(manifestRaw) as {
        metadata?: { title?: string; description?: string };
        canvas?: { width: number; height: number };
        playlist?: string[];
      };
      manifest = {
        title: j.metadata?.title,
        description: j.metadata?.description,
        canvas: j.canvas,
        playlist: Array.isArray(j.playlist) ? j.playlist : [],
      };
    } catch {
      manifest = null;
    }
  }

  const stylesCss = [...files.entries()].find(([k]) => k.endsWith("styles.css"))?.[1] ?? null;
  const slideHtml = findAll(files, /\/slides\/[^/]+\.html$/i).map(({ path, text }) => ({
    path,
    html: text,
  }));
  const previewPaths = [...files.keys()].filter((k) => /\/previews\/[^/]+\.png$/i.test(k));

  return {
    files,
    skillMd,
    runtimeMd,
    manifest,
    stylesCss,
    slideHtml,
    previewPaths,
  };
}

/** Very small YAML-frontmatter + body split (no dependency). */
export function splitFrontmatter(md: string): { meta: Record<string, unknown>; body: string } {
  if (!md.startsWith("---")) return { meta: {}, body: md };
  const end = md.indexOf("\n---", 3);
  if (end < 0) return { meta: {}, body: md };
  const raw = md.slice(3, end).trim();
  const body = md.slice(end + 4).replace(/^\s*\n/, "");
  const meta: Record<string, unknown> = {};
  let key: string | null = null;
  let buf: string[] = [];
  const flush = () => {
    if (!key) return;
    const v = buf.join("\n").trim();
    if (v.startsWith("|")) meta[key] = v.replace(/^\|\s*/, "").trim();
    else if (v.startsWith("-")) {
      meta[key] = v
        .split("\n")
        .map((l) => l.replace(/^\s*-\s*/, "").trim())
        .filter(Boolean);
    } else meta[key] = v.replace(/^["']|["']$/g, "");
    key = null;
    buf = [];
  };
  for (const line of raw.split("\n")) {
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (m && !line.startsWith(" ") && !line.startsWith("\t")) {
      flush();
      key = m[1];
      buf = [m[2] ?? ""];
    } else if (key) {
      buf.push(line);
    }
  }
  flush();
  return { meta, body };
}

export function extractThemeTokens(css: string | null): Record<string, string> {
  if (!css) return {};
  const out: Record<string, string> = {};
  for (const m of css.matchAll(/--([a-zA-Z0-9_-]+)\s*:\s*(#[0-9A-Fa-f]{3,8})\b/g)) {
    out[m[1]] = m[2].toUpperCase();
  }
  // Also scrape common inline hexes from first slide if CSS empty of vars.
  return out;
}

export function scrapeHexFromHtml(htmls: string[]): Record<string, string> {
  const counts = new Map<string, number>();
  for (const html of htmls) {
    for (const m of html.matchAll(/#([0-9A-Fa-f]{6})\b/g)) {
      const hex = `#${m[1].toUpperCase()}`;
      counts.set(hex, (counts.get(hex) ?? 0) + 1);
    }
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  const out: Record<string, string> = {};
  ranked.forEach(([hex], i) => {
    out[`scraped_${i + 1}`] = hex;
  });
  return out;
}

export function bulletsFromRuntime(runtime: string | null): {
  corePrinciple: string | null;
  intake: string[];
  checks: string[];
  bans: string[];
  structureRows: { n: string; page: string; purpose: string; required: boolean }[];
} {
  if (!runtime) {
    return { corePrinciple: null, intake: [], checks: [], bans: [], structureRows: [] };
  }
  const core =
    /## Core principle\s*\n+([\s\S]*?)(?=\n## |\n$)/i
      .exec(runtime)?.[1]
      ?.trim()
      .replace(/\s+/g, " ") ?? null;

  const intakeBlock =
    /## Context the agent must establish[\s\S]*?(?=\n## )/i.exec(runtime)?.[0] ?? "";
  const intake = [...intakeBlock.matchAll(/^\d+\.\s+\*\*([^*]+)\*\*[^\n]*/gm)].map((m) =>
    m[0].replace(/^\d+\.\s+/, "").trim()
  );

  const checks = [...runtime.matchAll(/^- ✅\s+(.+)$/gm)].map((m) => m[1].trim());
  const bans = [...runtime.matchAll(/blocked|rejected|Banned|banned|must avoid|Forbidden/gi)].length
    ? [...runtime.matchAll(/^(?:- .*?(?:blocked|rejected|Banned|banned|must avoid).+)$/gim)].map(
        (m) => m[0].replace(/^-\s+/, "").trim()
      )
    : [];

  const structureRows: { n: string; page: string; purpose: string; required: boolean }[] = [];
  for (const m of runtime.matchAll(/^\|\s*([\d\-–]+)\s*\|\s*([^|]+)\|\s*([^|]+)\|\s*([^|]+)\|/gm)) {
    const n = m[1].trim();
    if (!/^\d/.test(n) && n !== "#") continue;
    if (n === "#") continue;
    structureRows.push({
      n,
      page: m[2].trim(),
      purpose: m[3].trim(),
      required: /\*\*yes\*\*|yes/i.test(m[4]),
    });
  }

  return { corePrinciple: core, intake, checks, bans, structureRows };
}

export function disciplinesFromSkillBody(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(/^\d+\.\s+\*\*([^*]+)\*\*[^\n]*/gm)) {
    out.push(m[0].replace(/^\d+\.\s+/, "").trim());
    if (out.length >= 6) break;
  }
  // Prefer the "What this skill produces" / non-negotiable list when present.
  const block = /non-negotiable disciplines[\s\S]*?(?=\n## Sources|\n## |$)/i.exec(body)?.[0] ?? "";
  if (block) {
    const fromBlock = [...block.matchAll(/^\d+\.\s+\*\*([^*]+)\*\*[^\n]*/gm)].map((m) =>
      m[0].replace(/^\d+\.\s+/, "").trim()
    );
    if (fromBlock.length) return fromBlock.slice(0, 6);
  }
  return out.slice(0, 6);
}

export function slideTitleFromHtml(html: string, fallback: string): string {
  const label = /data-screen-label="([^"]+)"/i.exec(html)?.[1];
  if (label) return label.replace(/^\d+\s*[—–-]\s*/, "").trim();
  const titleTag = /<title>([^<]+)<\/title>/i.exec(html)?.[1];
  if (titleTag) return titleTag.replace(/^\d+\s*[—–-]\s*/, "").trim();
  return fallback;
}

export function objectTypesInHtml(html: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of html.matchAll(/data-object-type="([^"]+)"/gi)) {
    const t = m[1].toLowerCase();
    out[t] = (out[t] ?? 0) + 1;
  }
  return out;
}
