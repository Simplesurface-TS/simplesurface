// Passages from running text: cut into paragraphs, and picked by the words they share with a focus. Used by the read
// tool (tools.ts) and the gather tool (deep-research/gather.ts).

/** Splits running text into passages of roughly 300–1,200 characters on paragraph boundaries. */
export function toParagraphs(text: string): string[] {
  const raw = text
    .replace(/\r/g, "")
    .split(/\n\s*\n/)
    .map((s) => s.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);
  const out: string[] = [];
  let buf = "";
  for (const p of raw) {
    if (p.length > 1200) {
      if (buf) {
        out.push(buf);
        buf = "";
      }
      const sentences = p.match(/[^.!?]+[.!?]+[\])'"]*\s*|[^.!?]+$/g) || [p];
      let chunk = "";
      for (const s of sentences) {
        if ((chunk + s).length > 1000 && chunk) {
          out.push(chunk.trim());
          chunk = "";
        }
        chunk += s;
      }
      if (chunk.trim()) out.push(chunk.trim());
    } else if ((buf + "\n" + p).length < 300 || !buf) {
      buf = buf ? `${buf}\n${p}` : p;
      if (buf.length >= 300) {
        out.push(buf);
        buf = "";
      }
    } else {
      out.push(buf);
      buf = p;
    }
  }
  if (buf) out.push(buf);
  return out;
}

/** Up to `max` passages, those sharing the most words with `focus`, in reading order. */
export function pickByWords(passages: string[], focus: string, max: number): string[] {
  if (passages.length <= max) return passages;
  const words = new Set(
    focus
      .toLowerCase()
      .split(/[^\p{L}\p{N}%$€£]+/u)
      .filter((w) => w.length > 2)
  );
  const score = (p: string) => {
    const t = p.toLowerCase();
    let n = 0;
    for (const w of words) if (t.includes(w)) n++;
    return n;
  };
  return passages
    .map((p, i) => ({ i, s: score(p) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, max)
    .sort((a, b) => a.i - b.i)
    .map((x) => passages[x.i]!);
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
const keyOf = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 60).toLowerCase();

/**
 * The whole paragraphs of a page that hold its highlights (Exa's passages for a query), in highlight order, so a
 * citation opens real page text; a highlight found in no paragraph stands as it is. Added to `into` (passages already
 * chosen, never repeated) until it holds `max` (checked after each); each clipped to `chars`.
 */
export function highlightParagraphs(
  paras: readonly string[],
  highlights: readonly string[],
  o: { max: number; chars: number; into?: string[] }
): string[] {
  const chosen = o.into ?? [];
  for (const h of highlights) {
    const k = keyOf(h);
    const para = paras.find((p) => p.replace(/\s+/g, " ").toLowerCase().includes(k));
    const text = clip(para || h, o.chars);
    if (!chosen.includes(text)) chosen.push(text);
    // Checked after adding, as the read tool always did: one highlight's paragraph joins a PDF's chosen pages.
    if (chosen.length >= o.max) break;
  }
  return chosen;
}
