// The CEO page (PROBE-0-BRIEF-2026-09-24.md §11 "CEO page: audit/review.html"). A pure function
// of AuditItem[] -> one static HTML string -- no filesystem access here, so it is unit-testable
// without a run folder. audit.ts's writeAuditPack() is the only caller that writes the result to
// disk. No external scripts or fonts (everything below is inlined); no server; works offline.
//
// Wording (§11): plain words only, no jargon; never "deck", "verified", "hallucination" or
// "defensible" anywhere on this page (checked directly in review-html.test.ts).
//
// splitCells (cut.ts) is the one non-pure-string import: it is itself a pure string function
// (no filesystem access), reused here to turn a saved table row's raw markdown text back into
// its cells for the small real table §11's CEO page renders (rather than re-implementing the
// same "|a|b|" split a second time).
import { splitCells } from "./cut.js";
import { GROUP_WORDS, type SourceGroup } from "./sources.js";

/** One field's own review card, everything the page can show without re-reading the run folder
 *  (audit.ts's buildAuditItems() fills this in once, from results.json/pages/*). Never carries
 *  the pick's note, alsoSeen, the model or the stage (§11) -- those stay out of the whole audit
 *  pack, not just this page. */
export type AuditItem = {
  fieldId: string;
  fieldLabel: string;
  final: "confirmed" | "amber" | "gap" | "not_researched";
  // Confirmed/amber only:
  sourceValueText?: string;
  value?: number;
  unit?: string;
  currency?: string;
  sourceUnit?: string;
  conversion?: string;
  passageText?: string;
  locator?: string;
  // Set only when passageText is a table row (§11 defect fix, 2026-09-24): the caption line
  // above the table and its header row, so a table passage can be rendered as a small real
  // table -- caption, headers, then the row -- instead of a bare "| Q1 2026 | at 101.2 |" that
  // names no column or unit. Undefined for a prose passage, which renders as before.
  caption?: string;
  headers?: string[];
  pageTitle?: string;
  pageDate?: string | null;
  url?: string;
  pageFile?: string;
  dimsPlain?: string[];
  /** The trust group of the value's page (sources.ts), shown in plain words (GROUP_WORDS). */
  sourceGroup?: SourceGroup;
  /** A report seller's value: it waits for a suggested method (a later sprint builds it). */
  needsMethod?: boolean;
  // Gap only:
  nearestReason?: string;
  nearestPassageText?: string;
  nearestHighlight?: string;
  nearestLocator?: string;
  nearestCaption?: string;
  nearestHeaders?: string[];
  nearestPageTitle?: string;
  nearestPageDate?: string | null;
  nearestUrl?: string;
  nearestPageFile?: string;
  savedPageFiles?: string[];
};

const SEED = 20260924; // the plan's own asOf date -- fixed, and documented as such (§11)
const SAMPLE_SIZE = 10;

/** A tiny seeded PRNG (mulberry32) so "10 values sampled with a fixed seed" (§11) is
 *  reproducible without pulling in a dependency. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function random() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function exhibitOf(fieldId: string): string {
  return fieldId.split(":")[0]!;
}

/** At least one accepted value per exhibit, then the rest seeded-random, no duplicates (§11:
 *  "10 values sampled with a fixed seed from accepted values, at least one per exhibit"). */
export function sampleTop(
  items: readonly AuditItem[],
  seed: number = SEED,
  count: number = SAMPLE_SIZE
): AuditItem[] {
  const accepted = items.filter((i) => i.final === "confirmed" || i.final === "amber");
  const rand = mulberry32(seed);
  const byExhibit = new Map<string, AuditItem[]>();
  for (const item of accepted) {
    const ex = exhibitOf(item.fieldId);
    const group = byExhibit.get(ex);
    if (group) group.push(item);
    else byExhibit.set(ex, [item]);
  }
  const chosen: AuditItem[] = [];
  const chosenIds = new Set<string>();
  for (const ex of [...byExhibit.keys()].sort()) {
    const group = byExhibit.get(ex)!;
    const pick = group[Math.floor(rand() * group.length)]!;
    chosen.push(pick);
    chosenIds.add(pick.fieldId);
  }
  const rest = accepted
    .filter((i) => !chosenIds.has(i.fieldId))
    .sort((a, b) => a.fieldId.localeCompare(b.fieldId));
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [rest[i], rest[j]] = [rest[j]!, rest[i]!];
  }
  for (const item of rest) {
    if (chosen.length >= count) break;
    chosen.push(item);
  }
  return chosen;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Wraps the first occurrence of `needle` inside `text` in <mark>, both HTML-escaped first (so
 *  the highlight lines up even though escaping can change string length before the wrap). */
function highlight(text: string, needle: string | undefined): string {
  const esc = escapeHtml(text);
  if (!needle) return esc;
  const escNeedle = escapeHtml(needle);
  const idx = esc.indexOf(escNeedle);
  if (idx === -1) return esc;
  return `${esc.slice(0, idx)}<mark>${esc.slice(idx, idx + escNeedle.length)}</mark>${esc.slice(idx + escNeedle.length)}`;
}

// A price unit is already written with its currency in it ("EUR/t"), so appending the currency
// again read "101.2 EUR/t EUR" (§11 defect, CEO 2026-09-24). Checked by code, not the currency
// symbol table: the field's own currency code, or its common symbol, showing up inside the unit.
const CURRENCY_SYMBOLS: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", INR: "₹" };

function unitAlreadyNamesCurrency(unit: string | undefined, currency: string | undefined): boolean {
  if (!unit || !currency) return false;
  if (unit.toUpperCase().includes(currency.toUpperCase())) return true;
  const symbol = CURRENCY_SYMBOLS[currency.toUpperCase()];
  return symbol ? unit.includes(symbol) : false;
}

/** F1: the value with its OWN unit. Converted by code (within a unit family) -> the source's figure
 *  and unit as written, then "= value unit"; otherwise the source's figure in the unit it was
 *  recorded in (which for a price names its currency, e.g. "11.87 USD/MMBtu"). */
function valueLine(item: AuditItem): string {
  if (item.conversion && item.sourceUnit && item.value !== undefined) {
    return `${[item.sourceValueText, item.sourceUnit].filter(Boolean).join(" ")} (= ${item.value} ${item.unit ?? ""})`.trim();
  }
  const currency = unitAlreadyNamesCurrency(item.unit, item.currency) ? undefined : item.currency;
  const bits = [item.sourceValueText, item.unit, currency].filter(Boolean).join(" ");
  return bits || (item.value !== undefined ? String(item.value) : "");
}

/** A table-row passage rendered as a small real HTML table (§11 defect, CEO 2026-09-24): a bare
 *  "| Q1 2026 | at 101.2 |" names no column or unit, so neither the CEO nor the Opus checker
 *  (who reads the same items.jsonl) can tell what the number means. `rowText` is the passage's
 *  own raw markdown row ("| Q1 2026 | at 101.2 |"); `splitCells` (cut.ts, the same function that
 *  cut it in the first place) turns it back into cells. The picked/near-miss number's own cell
 *  gets <mark> via the same `highlight()` prose uses, so a partial match (the number inside "at
 *  101.2") is marked precisely, not the whole cell. */
function tableRowHtml(
  caption: string | undefined,
  headers: string[] | undefined,
  rowText: string,
  needle: string | undefined
): string {
  const cells = splitCells(rowText);
  const heads = headers ?? [];
  const captionHtml = caption ? `<caption>${escapeHtml(caption)}</caption>` : "";
  const headHtml = cells.map((_, i) => `<th>${escapeHtml(heads[i] ?? "")}</th>`).join("");
  const bodyHtml = cells.map((c) => `<td>${highlight(c, needle)}</td>`).join("");
  return `<table class="passage-table">${captionHtml}<thead><tr>${headHtml}</tr></thead><tbody><tr>${bodyHtml}</tr></tbody></table>`;
}

/** "2025-11-18T12:00:00.000Z" -> "18 Nov 2025"; free-text dates ("November 2023") pass through. */
function plainDate(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(date)) return date;
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function pageMeta(
  title: string | undefined,
  date: string | null | undefined,
  url: string | undefined
): string {
  const parts: string[] = [];
  if (title) parts.push(escapeHtml(title));
  parts.push(date ? escapeHtml(plainDate(date)) : "date unknown");
  const link = url
    ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">Open the page</a>`
    : "";
  return `<div class="page-meta">${parts.join(" — ")}${link ? ` · ${link}` : ""}</div>`;
}

/** One field's own card. Confirmed/amber values get the full §11 layout (value, source
 *  sentence, page link, what code checked, the three answer buttons); a gap shows why nothing
 *  was taken instead, with the same near-miss detail buildAuditItems() worked out, and no
 *  right/wrong buttons -- there is no taken value to judge (§11's card list is written for a
 *  value that WAS taken; a gap is shown for context, not scored). A field never reached this run
 *  ("not_researched") gets a one-line placeholder. */
function cardHtml(item: AuditItem, idPrefix: string): string {
  const domId = `${idPrefix}-${item.fieldId}`;
  const header = `<h3>${escapeHtml(item.fieldLabel)}</h3>`;

  if (item.final === "confirmed" || item.final === "amber") {
    const checks = (item.dimsPlain ?? []).map((c) => `<li>${escapeHtml(c)}</li>`).join("");
    // A table row (item.headers set) renders as a small real table -- caption, header row, the
    // row, the picked cell marked -- so the column and unit are visible; prose stays a
    // highlighted blockquote, unchanged (§11 defect, CEO 2026-09-24).
    const passageHtml = item.headers
      ? tableRowHtml(item.caption, item.headers, item.passageText ?? "", item.sourceValueText)
      : item.passageText
        ? `<blockquote class="passage">${highlight(item.passageText, item.sourceValueText)}</blockquote>`
        : "";
    return `
<article class="card" data-field="${escapeHtml(item.fieldId)}" id="${escapeHtml(domId)}">
  ${header}
  <div class="value">Value taken: <strong>${escapeHtml(valueLine(item))}</strong></div>
  ${item.sourceGroup ? `<div class="source-group group-${item.sourceGroup}">${escapeHtml(GROUP_WORDS[item.sourceGroup])}</div>` : ""}
  ${passageHtml}
  ${item.locator ? `<div class="locator">${escapeHtml(item.locator)}</div>` : ""}
  ${pageMeta(item.pageTitle, item.pageDate, item.url)}
  ${checks ? `<div class="checked"><span class="checked-label">What we checked:</span><ul>${checks}</ul></div>` : ""}
  <div class="answer" role="group" aria-label="Your answer">
    <button type="button" class="ans" data-verdict="right">Right</button>
    <button type="button" class="ans" data-verdict="wrong">Wrong</button>
    <button type="button" class="ans" data-verdict="cant_tell">Can't tell</button>
  </div>
  <textarea class="note" placeholder="Add a short note (optional)"></textarea>
  <div class="saved-note" aria-live="polite"></div>
</article>`;
  }

  if (item.final === "gap") {
    const hasNearest = Boolean(item.nearestPassageText);
    const nearestPassageHtml = hasNearest
      ? item.nearestHeaders
        ? tableRowHtml(
            item.nearestCaption,
            item.nearestHeaders,
            item.nearestPassageText!,
            item.nearestHighlight
          )
        : `<blockquote class="passage">${highlight(item.nearestPassageText!, item.nearestHighlight)}</blockquote>`
      : "";
    return `
<article class="card gap" data-field="${escapeHtml(item.fieldId)}" id="${escapeHtml(domId)}">
  ${header}
  <div class="value">No value was taken for this one.</div>
  ${item.nearestReason ? `<div class="why">Why nothing was used: ${escapeHtml(item.nearestReason)}</div>` : ""}
  ${
    hasNearest
      ? `${nearestPassageHtml}
  ${item.nearestLocator ? `<div class="locator">${escapeHtml(item.nearestLocator)}</div>` : ""}
  ${pageMeta(item.nearestPageTitle, item.nearestPageDate, item.nearestUrl)}`
      : `<div class="why">No candidate number was found on the pages read.</div>`
  }
</article>`;
  }

  return `
<article class="card not-researched" data-field="${escapeHtml(item.fieldId)}" id="${escapeHtml(domId)}">
  ${header}
  <div class="value">This value was not reached in this run.</div>
</article>`;
}

const STYLE = `
:root {
  --bg: #f7f7f5; --fg: #1c1c1a; --card-bg: #ffffff; --border: #ddd8ce;
  --muted: #6b6a63; --accent: #2f6f4f; --mark-bg: #fff1a8; --mark-fg: #1c1c1a;
  --btn-bg: #efeee8; --btn-fg: #1c1c1a; --btn-active-bg: #2f6f4f; --btn-active-fg: #ffffff;
  --link: #1a5fb4; --warn: #8a5300;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #17181a; --fg: #eceae4; --card-bg: #1f2023; --border: #34363a;
    --muted: #9a9990; --accent: #6fcf97; --mark-bg: #5b4b12; --mark-fg: #fff3c4;
    --btn-bg: #2a2c30; --btn-fg: #eceae4; --btn-active-bg: #3f9e6b; --btn-active-fg: #0d0e0f;
    --link: #7fb1e8; --warn: #e3b25c;
  }
}
:root[data-theme="dark"] {
  --bg: #17181a; --fg: #eceae4; --card-bg: #1f2023; --border: #34363a;
  --muted: #9a9990; --accent: #6fcf97; --mark-bg: #5b4b12; --mark-fg: #fff3c4;
  --btn-bg: #2a2c30; --btn-fg: #eceae4; --btn-active-bg: #3f9e6b; --btn-active-fg: #0d0e0f;
  --link: #7fb1e8; --warn: #e3b25c;
}
* { box-sizing: border-box; }
body {
  background: var(--bg); color: var(--fg); margin: 0; padding: 16px;
  font: 16px/1.5 -apple-system, Segoe UI, Roboto, Arial, sans-serif;
}
h1 { font-size: 1.3rem; margin: 0 0 4px; }
h2 { font-size: 1.05rem; color: var(--muted); margin: 28px 0 12px; }
h3 { font-size: 1.05rem; margin: 0 0 8px; }
p.lede { color: var(--muted); max-width: 60ch; margin: 0 0 20px; }
.card {
  background: var(--card-bg); border: 1px solid var(--border); border-radius: 10px;
  padding: 14px 16px; margin: 0 0 14px; max-width: 640px;
}
.value { margin: 4px 0 8px; }
.source-group { font-size: 0.9rem; color: var(--muted); margin: 0 0 8px; }
.source-group.group-seller { color: var(--warn); font-weight: 600; }
blockquote.passage {
  margin: 8px 0; padding: 8px 10px; border-left: 3px solid var(--accent);
  background: transparent; font-size: 0.97rem;
}
table.passage-table {
  margin: 8px 0; border-collapse: collapse; font-size: 0.92rem; max-width: 100%;
}
table.passage-table caption {
  caption-side: top; text-align: left; color: var(--muted); font-size: 0.85rem;
  padding-bottom: 6px; font-style: normal;
}
table.passage-table th, table.passage-table td {
  border: 1px solid var(--border); padding: 4px 10px; text-align: left;
}
table.passage-table th { color: var(--muted); font-weight: 600; }
mark { background: var(--mark-bg); color: var(--mark-fg); padding: 0 2px; border-radius: 3px; }
.locator { color: var(--muted); font-size: 0.85rem; margin: 0 0 6px; }
.page-meta { color: var(--muted); font-size: 0.9rem; margin: 4px 0 10px; }
.page-meta a { color: var(--link); }
.checked-label { font-size: 0.85rem; color: var(--muted); }
.checked ul { margin: 2px 0 10px; padding-left: 20px; font-size: 0.92rem; }
.why { color: var(--muted); font-size: 0.92rem; margin: 4px 0 8px; }
.answer { display: flex; gap: 8px; flex-wrap: wrap; margin: 10px 0 8px; }
button.ans, #copy-answers, #theme-toggle {
  font: inherit; padding: 10px 14px; border-radius: 8px; border: 1px solid var(--border);
  background: var(--btn-bg); color: var(--btn-fg); cursor: pointer; min-height: 44px;
}
button.ans.active { background: var(--btn-active-bg); color: var(--btn-active-fg); border-color: transparent; }
.note {
  width: 100%; min-height: 44px; font: inherit; padding: 8px 10px; border-radius: 8px;
  border: 1px solid var(--border); background: var(--bg); color: var(--fg); resize: vertical;
}
.saved-note { font-size: 0.85rem; color: var(--accent); min-height: 1.1em; margin-top: 4px; }
.toolbar { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin: 12px 0 20px; }
#copy-output {
  width: 100%; max-width: 640px; min-height: 120px; font: 13px/1.4 ui-monospace, monospace;
  margin-top: 8px; display: none; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--border);
  background: var(--card-bg); color: var(--fg);
}
@media (max-width: 480px) {
  body { padding: 12px; }
  .card { padding: 12px; }
  .answer { gap: 6px; }
}
`;

const SCRIPT = `
(function () {
  var PREFIX = "probe0-review:";
  function safeGet(key) { try { return window.localStorage.getItem(key); } catch (e) { return null; } }
  function safeSet(key, value) { try { window.localStorage.setItem(key, value); } catch (e) { /* ignore */ } }
  function safeKeys() {
    try {
      var out = [];
      for (var i = 0; i < window.localStorage.length; i++) {
        var k = window.localStorage.key(i);
        if (k && k.indexOf(PREFIX) === 0) out.push(k);
      }
      return out;
    } catch (e) { return []; }
  }

  function load(fieldId) {
    var raw = safeGet(PREFIX + fieldId);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }
  function save(fieldId, data) { safeSet(PREFIX + fieldId, JSON.stringify(data)); }

  function applyState(fieldId, state) {
    var cards = document.querySelectorAll('[data-field="' + CSS.escape(fieldId) + '"]');
    cards.forEach(function (card) {
      var buttons = card.querySelectorAll("button.ans");
      buttons.forEach(function (b) {
        b.classList.toggle("active", !!state && b.getAttribute("data-verdict") === state.verdict);
      });
      var note = card.querySelector(".note");
      if (note && state && typeof state.note === "string" && note.value !== state.note) note.value = state.note;
      var saved = card.querySelector(".saved-note");
      if (saved) saved.textContent = state ? "Saved." : "";
    });
  }

  document.querySelectorAll(".card").forEach(function (card) {
    var fieldId = card.getAttribute("data-field");
    if (!fieldId) return;
    var existing = load(fieldId);
    if (existing) applyState(fieldId, existing);

    card.querySelectorAll("button.ans").forEach(function (button) {
      button.addEventListener("click", function () {
        var verdict = button.getAttribute("data-verdict");
        var note = card.querySelector(".note");
        var state = { verdict: verdict, note: note ? note.value : "", ts: new Date().toISOString() };
        save(fieldId, state);
        applyState(fieldId, state);
      });
    });
    var noteBox = card.querySelector(".note");
    if (noteBox) {
      noteBox.addEventListener("change", function () {
        var current = load(fieldId) || { verdict: null, note: "" };
        current.note = noteBox.value;
        current.ts = new Date().toISOString();
        save(fieldId, current);
      });
    }
  });

  var copyBtn = document.getElementById("copy-answers");
  var output = document.getElementById("copy-output");
  if (copyBtn && output) {
    copyBtn.addEventListener("click", function () {
      var lines = safeKeys().map(function (key) {
        var fieldId = key.slice(PREFIX.length);
        var state = load(fieldId);
        if (!state) return null;
        var note = state.note ? " -- " + state.note : "";
        return fieldId + ": " + (state.verdict || "(no answer)") + note;
      }).filter(Boolean);
      var text = lines.length ? lines.join("\\n") : "No answers saved yet.";
      output.value = text;
      output.style.display = "block";
      output.focus();
      output.select();
      var copied = false;
      try {
        document.execCommand("copy");
        copied = true;
      } catch (e) { /* fall through to the visible textarea below */ }
      var status = document.getElementById("copy-status");
      if (status) status.textContent = copied ? "Copied. You can also select the text below." : "Copy didn't work automatically -- select the text below and copy it by hand.";
    });
  }

  var themeToggle = document.getElementById("theme-toggle");
  if (themeToggle) {
    themeToggle.addEventListener("click", function () {
      var root = document.documentElement;
      var current = root.getAttribute("data-theme");
      var next = current === "dark" ? "light" : current === "light" ? "" : "dark";
      if (next) root.setAttribute("data-theme", next); else root.removeAttribute("data-theme");
    });
  }
})();
`;

export function buildReviewHtml(items: readonly AuditItem[]): string {
  const top = sampleTop(items);
  const topHtml = top.map((i) => cardHtml(i, "top")).join("\n");
  const allHtml = items.map((i) => cardHtml(i, "all")).join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Check 10 researched values</title>
<style>${STYLE}</style>
</head>
<body>
<h1>Check 10 researched values</h1>
<p class="lede">These are values a research run pulled from web pages, one per card, with the exact
sentence or table row it came from. Read each one and say whether it's right. It should take
about 15 minutes to get through the first 10.</p>
<div class="toolbar">
  <button type="button" id="copy-answers">Copy my answers</button>
  <button type="button" id="theme-toggle">Switch light / dark</button>
  <span id="copy-status" aria-live="polite"></span>
</div>
<textarea id="copy-output" readonly aria-label="Your answers, ready to copy"></textarea>
<h2>Start here: 10 values</h2>
${topHtml}
<h2>All ${items.length} values</h2>
${allHtml}
<script>${SCRIPT}</script>
</body>
</html>
`;
}
