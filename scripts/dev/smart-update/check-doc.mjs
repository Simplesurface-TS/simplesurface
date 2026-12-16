#!/usr/bin/env node
/**
 * Looks inside a local simple.doc so the walk can say "identical" or "only 1.1 changed" without
 * anyone comparing pages by eye. Read-only: it reads the stored snapshot (simple_docs.content_json).
 *
 *   node scripts/dev/smart-update/check-doc.mjs save  <docId> [label]   remember how the doc looks now
 *   node scripts/dev/smart-update/check-doc.mjs diff  <docId> [label]   what changed since that save
 *   node scripts/dev/smart-update/check-doc.mjs check <docId>           is the doc well formed?
 *   node scripts/dev/smart-update/check-doc.mjs show  <docId>           outline, sources, counts
 *
 * Options: --env <path to the local apps/api/.env>, --md <file.md> (read a Markdown file instead of the
 * database; <docId> is then just a name; for rehearsals), --phrases "a|b" (chat talk that must not be in
 * the doc; default: the follow-up answer fixture's list).
 *
 * The app saves the stored snapshot a couple of seconds after the last keystroke. Wait about five
 * seconds after a change before running this; the script says so when the snapshot is younger.
 * Saves go to .scratch/su-snapshots/ (git-ignored).
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describeError, fail, openLocalSql } from "./db.mjs";
import { PACKAGES_ROOT, ROOT, loadAnswer, loadSimpledoc, parseArgs, storedDoc } from "./lib.mjs";

const args = parseArgs(process.argv.slice(2));
const [command, docId, label = "base"] = args._;
const SNAP_DIR = path.join(ROOT, ".scratch", "su-snapshots");

if (!["save", "diff", "check", "show"].includes(command) || !docId) {
  fail("usage: check-doc.mjs save|diff|check|show <docId> [label]");
}
if (!args.md && !/^[0-9a-f-]{36}$/i.test(docId)) fail("the document id must be a uuid.");
if (args.md && !/^[\w.-]+$/.test(docId))
  fail("with --md the id is just a name for the snapshot file.");
if (!/^[\w.-]+$/.test(label))
  fail("the label may only use letters, digits, dot, dash, underscore.");

const simpledoc = await loadSimpledoc();

/** The shared normUrl when built, else a close local copy (same host, no trailing slash/tracking). */
async function loadNormUrl() {
  const entry = path.join(PACKAGES_ROOT, "packages", "shared", "dist", "index.js");
  try {
    const mod = await import(pathToFileURL(entry).href);
    if (typeof mod.normUrl === "function") return mod.normUrl;
  } catch {
    // fall through
  }
  return (u) => {
    try {
      const url = new URL(u.trim());
      for (const k of [...url.searchParams.keys()]) {
        if (/^(utm_|fbclid$|gclid$)/i.test(k)) url.searchParams.delete(k);
      }
      url.hash = "";
      return `${url.hostname.replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "")}${url.search}`.toLowerCase();
    } catch {
      return u.trim().toLowerCase();
    }
  };
}
const normUrl = await loadNormUrl();

const sql = args.md ? null : openLocalSql(args.env);

async function load() {
  if (args.md) {
    // Offline: read a Markdown file instead of the database (rehearsals and self-tests).
    const json = storedDoc(simpledoc, fs.readFileSync(args.md, "utf8"));
    return {
      title: path.basename(args.md),
      content_json: json,
      updated_at: new Date(0),
      version: 0,
      word_count: simpledoc.wordCount(json),
    };
  }
  const rows = await sql`
    select d.title, s.content_json, s.updated_at, s.version, s.word_count
    from documents d join simple_docs s on s.document_id = d.id
    where d.id = ${docId}`;
  if (rows.length === 0) fail("no such simple.doc in the local database.");
  return rows[0];
}

function describe(row) {
  const json = row.content_json;
  const map = simpledoc.documentMap(json);
  const blocks = json.content ?? [];
  const headings = blocks.filter((b) => b.type === "heading");
  const text = simpledoc.docToPlainText(json);
  return {
    title: row.title,
    version: row.version,
    words: row.word_count,
    sections: map.sections.map((s) => ({
      sid: s.sid,
      number: s.number,
      title: s.title,
      hash: s.hash,
      words: s.words,
      tables: s.tables.length,
      charts: s.charts.length,
    })),
    sources: map.sources,
    h1: headings.filter((h) => h.attrs?.level === 1).length,
    sourcesHeadings: headings.filter((h) => simpledoc.isSourcesHeading(h)).length,
    markdown: simpledoc.docToMarkdown(json),
    text,
  };
}

function ageNote(row) {
  const age = (Date.now() - new Date(row.updated_at).getTime()) / 1000;
  if (age < 4)
    console.log(`note: saved only ${age.toFixed(1)} s ago; wait a few seconds and run again.`);
}

const lines = (xs) => xs.forEach((x) => console.log(x));
const fileOf = () => path.join(SNAP_DIR, `${docId}-${label}.json`);

try {
  const row = await load();
  const now = describe(row);
  ageNote(row);

  if (command === "save") {
    fs.mkdirSync(SNAP_DIR, { recursive: true });
    fs.writeFileSync(fileOf(), JSON.stringify(now));
    console.log(
      `saved "${label}": ${now.sections.length} sections, ${now.sources.length} sources, ${now.words} words, version ${now.version}`
    );
  }

  if (command === "show") {
    console.log(`${now.title}  (version ${now.version}, ${now.words} words)`);
    for (const s of now.sections) {
      console.log(
        `  ${(s.number || "-").padEnd(6)} ${s.title.slice(0, 60).padEnd(60)} ${String(s.words).padStart(6)} w  ${s.hash}${s.tables ? `  ${s.tables} table(s)` : ""}${s.charts ? `  ${s.charts} chart(s)` : ""}`
      );
    }
    console.log(`  sources: ${now.sources.map((e) => e.n).join(", ")}`);
  }

  if (command === "diff") {
    if (!fs.existsSync(fileOf()))
      fail(`nothing saved as "${label}" for this document. Run save first.`);
    const was = JSON.parse(fs.readFileSync(fileOf(), "utf8"));
    // Real documents: sections are matched by their stable id. With --md every load makes new ids,
    // so sections are matched by number and heading instead.
    const keyOf = (s) => (args.md ? `${s.number}|${s.title}` : s.sid);
    const bySid = (d) => new Map(d.sections.map((s) => [keyOf(s), s]));
    const a = bySid(was);
    const b = bySid(now);
    const changed = [];
    const added = [];
    const removed = [];
    for (const [sid, s] of b) {
      const old = a.get(sid);
      if (!old) added.push(s);
      else if (old.hash !== s.hash) changed.push([old, s]);
    }
    for (const [sid, s] of a) if (!b.has(sid)) removed.push(s);

    // Sources: an entry that kept its url must keep its number.
    const wasByUrl = new Map(was.sources.map((e) => [normUrl(e.url), e]));
    const renumbered = [];
    const newSources = [];
    for (const e of now.sources) {
      const old = wasByUrl.get(normUrl(e.url));
      if (!old) newSources.push(e);
      else if (old.n !== e.n) renumbered.push([old, e]);
    }
    const lostSources = was.sources.filter(
      (e) => !now.sources.some((n) => normUrl(n.url) === normUrl(e.url))
    );

    const identical =
      changed.length + added.length + removed.length === 0 &&
      was.markdown === now.markdown &&
      renumbered.length + newSources.length + lostSources.length === 0;
    console.log(`compared with "${label}" (version ${was.version} -> ${now.version})`);
    if (identical) {
      console.log(
        "IDENTICAL: every section, every source and the whole text match the saved copy."
      );
    } else {
      console.log(
        `sections: ${changed.length} changed, ${added.length} added, ${removed.length} removed (of ${was.sections.length} before)`
      );
      lines(
        changed.map(
          ([o, s]) =>
            `  changed  ${s.number || "-"} ${s.title.slice(0, 70)}  (${o.words} -> ${s.words} words)`
        )
      );
      lines(
        added.map(
          (s) => `  added    ${s.number || "-"} ${s.title.slice(0, 70)}  (${s.words} words)`
        )
      );
      lines(removed.map((s) => `  removed  ${s.number || "-"} ${s.title.slice(0, 70)}`));
      console.log(
        `sources: ${was.sources.length} -> ${now.sources.length}; ${newSources.length} new, ${renumbered.length} renumbered, ${lostSources.length} gone`
      );
      lines(newSources.map((e) => `  new      [${e.n}] ${e.title.slice(0, 60)}`));
      lines(
        renumbered.map(([o, e]) => `  RENUMBERED [${o.n}] -> [${e.n}] ${e.title.slice(0, 50)}`)
      );
      lines(lostSources.map((e) => `  GONE     [${e.n}] ${e.title.slice(0, 60)}`));
      // Everything outside the changed sections must be word-for-word the same.
      const touched = new Set([...changed.map(([, s]) => s.number), ...added.map((s) => s.number)]);
      console.log(
        `sections touched: ${[...touched].map((n) => n || "title").join(", ") || "none"}   (the sources list changes too when sources were added)`
      );
    }
  }

  if (command === "check") {
    const phrases = (
      args.phrases ? args.phrases.split("|") : loadAnswer().expect.chatTalkThatMustNotLand
    ).filter(Boolean);
    const problems = [];
    if (now.h1 !== 1)
      problems.push(`${now.h1} top-level (H1) headings; a document title appears once`);
    if (now.sourcesHeadings !== 1)
      problems.push(`${now.sourcesHeadings} "Sources" headings; there must be exactly one`);
    for (const p of phrases)
      if (now.text.toLowerCase().includes(p.toLowerCase()))
        problems.push(`chat talk in the doc: "${p}"`);

    const known = new Set(now.sources.map((e) => e.n));
    const cited = new Set();
    const body = now.text.slice(
      0,
      now.text.lastIndexOf("Sources") >= 0 ? now.text.lastIndexOf("Sources") : undefined
    );
    for (const m of body.matchAll(/\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\]/g)) {
      for (const part of m[1].split(",")) cited.add(Number(part));
    }
    const dangling = [...cited].filter((n) => !known.has(n));
    if (dangling.length) problems.push(`citations with no Sources entry: ${dangling.join(", ")}`);
    const seen = new Map();
    for (const e of now.sources) {
      const k = normUrl(e.url);
      if (seen.has(k)) problems.push(`source ${e.n} repeats source ${seen.get(k)} (same link)`);
      else seen.set(k, e.n);
    }
    const numbers = now.sources.map((e) => e.n);
    const gaps = numbers.filter((n, i) => i > 0 && n !== numbers[i - 1] + 1);
    console.log(
      `${now.title}: ${now.sections.length} sections, ${now.sources.length} sources, ${now.h1} H1, ${now.sourcesHeadings} Sources heading(s)`
    );
    if (gaps.length)
      console.log(
        `note: the Sources list skips numbers before ${gaps.join(", ")} (allowed when some changes failed)`
      );
    console.log(
      problems.length
        ? `PROBLEMS:\n  ${problems.join("\n  ")}`
        : "OK: title once, one Sources list, no chat talk, every citation has an entry, no repeated links."
    );
  }
} catch (err) {
  fail(describeError(err));
} finally {
  await sql?.end({ timeout: 2 });
}
