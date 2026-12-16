/**
 * A web source's clean title and publisher, captured once when the source is stored (F2, 18 Nov; moe_sources
 * `clean_title`, `publisher`). The reference is the HTML deck's display-time cleaning
 * (apps/api/src/simpleslides/assemble.ts `sourceName`, `hostName`, 17 Nov), ported here unchanged in what it does; the
 * deck keeps its own copy until it reads the stored values (the PR says how).
 *
 * The word lists are Bench content (`rule:sources.*`): the API hands in the live lists; the defaults below are today's.
 * What code can prove stays code: a domain's shape, a file's extension, a slug, the separators of a page title.
 *
 * Pure: no I/O.
 */

/** The word lists the cleaning reads (Bench `rule:sources.*`). */
export type SourceWords = {
  /** A title part that names no document: a search page's, a site's own ("Search for All Records", "Home"). */
  genericTitle: RegExp;
  /**
   * A label before a document's name ("[PDF] ", "Review Article "). Taken off when a word follows it, or when the
   * label is in brackets.
   */
  leadLabel: RegExp;
  /** Text that opens a page's boilerplate, not a title (a disclaimer, a cookie notice). One pattern a line. */
  boilerplate: readonly RegExp[];
  /** A second language's small words, which mark a title given twice ("de", "la", "und"). */
  secondLanguage: readonly string[];
  /** A label under a country code that is not the site's own name ("gov" in gov.uk, "co" in co.uk). */
  secondLevel: readonly string[];
};

/** Today's lists (assemble.ts, 17 Nov). */
export const SOURCE_WORDS_DEFAULT: SourceWords = {
  genericTitle:
    /^(?:search\b.*|.*\brecords?|home(?:page)?|pdf|full[- ]text|abstract|log ?in|sign ?in|untitled|document)$/i,
  leadLabel: /^(?:\[pdf\]\s*|(?:(?:review|research|original|feature|news)\s+)?article\s+)/i,
  boilerplate: [
    /^disclaimer\b/i,
    /^legal notice\b/i,
    /^copyright\s*(?:©|\(c\)|(?:19|20)\d{2}\b)/i,
    /^©/i,
    /^all rights reserved\b/i,
    /^terms (?:of|and) (?:use|service|conditions)\s*$/i,
    /^privacy (?:policy|notice|statement)\s*$/i,
    /^cookies? (?:policy|notice|settings|preferences)\s*$/i,
    /^(?:we use|this (?:site|website) uses|accept (?:all )?) cookies\b/i,
    /^this (?:report|document|paper|work|publication|material) (?:was|is|has been) (?:prepared|produced|funded|sponsored|provided)\b/i,
    /^neither the (?:united states|government|authors?|publishers?)\b/i,
    /^the views (?:and opinions )?expressed (?:in|here)/i,
  ],
  secondLanguage:
    "y de del la las el los en para por et le les des du und der die das di della e à em com una un une".split(
      " "
    ),
  secondLevel: "co com gov ac org net edu nhs govt".split(" "),
};

/** A cleaned name longer than this is cut at a word. */
const MAX_SOURCE_NAME = 110;
/** A title longer than this many words is text, not a title. */
const MAX_SOURCE_TITLE_WORDS = 30;
/** A host standing for a title: "osti.gov", "www.ehpa.org", "OSTI.GOV". */
const DOMAIN = /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i;
/** A name that is one run of letters, a file's slug: "Heatpumpmanufacturerinvestments". */
const SLUG = /^[A-Za-z][a-z]{11,}$/;
const FILE_EXT = /\.(?:pdf|docx?|xlsx?|pptx?|html?|txt|csv)$/i;
/** A page title's site name after its last separator: "… - European Heat Pump Association", "… | OSTI.GOV". */
const SITE_SUFFIX = /\s[|\-–—]\s+((?:(?!\s[|\-–—]\s).)+?)\s*$/;

const isWord = (list: readonly string[], w: string): boolean => {
  const l = w.toLowerCase();
  return list.some((x) => x.toLowerCase() === l);
};
const testOne = (re: RegExp, s: string): boolean => {
  re.lastIndex = 0;
  return re.test(s);
};

/** A name that is one run of letters, a file's slug. */
export const isSlug = (name: string): boolean =>
  SLUG.test(name.replace(/[-_]/g, "")) && !/\s/.test(name);

/** A word before a full stop that does not end a sentence: an abbreviation ("Inc.", "U.S.", "Vol."). */
const ABBREVIATION =
  /^(?:\p{L}\.)+$|^(?:inc|ltd|co|corp|plc|llc|bv|ag|etc|no|nos|vol|vols|vs|jr|sr|st|dr|mr|mrs|ms|prof|dept|govt|fig|al|ed|eds|rev|approx|est)\.$/iu;
/** A quote mark that opens a quoted run, and the marks that close it. */
const QUOTES: Record<string, string> = { '"': '"', "“": '”"', "„": '“”"', "«": "»", "‘": "’" };
/** A sentence or quoted run shorter than this many words may still be a title ("Annual Report 2024.", '"Net zero"'). */
const MIN_SENTENCE_WORDS = 6;

const sentenceEnd = (w: string): boolean => /[^.]\.$/.test(w) && !ABBREVIATION.test(w);

/**
 * Text a page says rather than a document's name (19 Nov deck: a source line read as a quoted sentence from the page):
 * a quoted run that is the whole title, or all of it but a short attribution ('"Heat pumps cut bills by up to 40% for
 * most homes," says EHPA'); a sentence closed by a full stop ("Heat pump sales fell 5% across Europe in 2024."); or two
 * sentences ("… in 2024. Installers blame …"). A title rarely ends on a full stop; an abbreviation ("Inc.", "U.S.") or
 * an ellipsis is not one. Short runs stay titles. Shape only: what a title says is never read.
 */
export function isSentenceTitle(name: string): boolean {
  const whole = name.replace(/\s+/g, " ").trim();
  // A page title's site name after it ("… - European Heat Pump Association") is not the text's shape.
  const t = whole.replace(SITE_SUFFIX, "").trim() || whole;
  const close = QUOTES[t[0] ?? ""];
  if (close) {
    const end = Math.max(...[...close].map((q) => t.lastIndexOf(q)));
    if (end > 0) {
      const wordsIn = (x: string) => x.split(" ").filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
      if (wordsIn(t.slice(1, end)) >= MIN_SENTENCE_WORDS && wordsIn(t.slice(end + 1)) <= 3)
        return true;
    }
  }
  const ws = t.split(" ");
  if (ws.length < MIN_SENTENCE_WORDS) return false;
  if (sentenceEnd(ws[ws.length - 1]!)) return true;
  // A full stop inside, a capital after it and three words or more either side: two sentences.
  return ws.some(
    (w, i) => i >= 2 && i <= ws.length - 4 && sentenceEnd(w) && /^\p{Lu}/u.test(ws[i + 1]!)
  );
}

/**
 * Text that is no document's name: a bare domain, a page's boilerplate, a run too long to be a title (a first
 * paragraph read as the title), or a sentence or quote from the page (isSentenceTitle).
 */
export function isJunkName(name: string, words: SourceWords = SOURCE_WORDS_DEFAULT): boolean {
  const t = name.replace(/\s+/g, " ").trim();
  return (
    !t ||
    DOMAIN.test(t) ||
    words.boilerplate.some((re) => testOne(re, t)) ||
    t.split(" ").length > MAX_SOURCE_TITLE_WORDS ||
    isSentenceTitle(t)
  );
}

/**
 * A domain written as a name: its own label, in capitals when it is four letters or fewer, an acronym ("osti.gov" →
 * "OSTI"); a longer label stays the domain, which is honest where a guessed name is not.
 */
export function domainAsName(domain: string, words: SourceWords = SOURCE_WORDS_DEFAULT): string {
  const labels = domain.replace(/^www\./i, "").split(".");
  const at =
    labels.length >= 3 && isWord(words.secondLevel, labels[labels.length - 2] ?? "")
      ? labels.length - 3
      : labels.length - 2;
  const own = labels[Math.max(0, at)] ?? "";
  return /^[a-z]{2,4}$/i.test(own) ? own.toUpperCase() : labels.join(".");
}

/**
 * A file's name as words: its extension off, its underscores read as the file's separators. A short last piece ("EHPA
 * 2025") is the publisher and year, shown after the title in brackets; any other underscore is a space.
 */
function fileWords(name: string): string {
  const t = name.replace(FILE_EXT, "").trim();
  if (!t.includes("_")) return t;
  const pieces = t
    .split(/\s*_+\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  const last = pieces[pieces.length - 1] ?? "";
  if (
    pieces.length >= 2 &&
    /\s/.test(pieces.slice(0, -1).join(" ")) &&
    last.split(/\s+/).length <= 4 &&
    (/\p{Lu}{2,}|\b(?:19|20)\d{2}\b/u.test(last) ||
      (last.split(/\s+/).length >= 2 && last.split(/\s+/).every((w) => /^\p{Lu}/u.test(w))))
  )
    return `${pieces.slice(0, -1).join(" ")} (${last})`;
  return pieces.join(" ");
}

/** A cited file's name as words, from the last piece of its address: only a file whose name is at least three words. */
export function urlFileWords(
  url: string | null | undefined,
  words: SourceWords = SOURCE_WORDS_DEFAULT
): string | null {
  if (!url) return null;
  let last = "";
  try {
    last = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? "");
  } catch {
    return null;
  }
  if (!FILE_EXT.test(last)) return null;
  const w = withoutLeadNoise(fileWords(last.replace(/-+/g, " ")).replace(/\s+/g, " ").trim());
  return w.split(" ").filter((x) => /\p{L}{2,}/u.test(x)).length >= 3 && !isJunkName(w, words)
    ? w
    : null;
}

/**
 * A date stamp a capture put before a title: a file's or a feed's "20260325 Pump it up", "2026-03-25_Pump it up". Eight
 * digits that are a real year, month and day, or the three written apart, then a separator and a letter. A year alone
 * ("2024 Annual Report") is the title's own.
 */
const DATE_STAMP =
  /^(?:19|20)\d{2}([-_./]?)(?:0[1-9]|1[0-2])\1(?:0[1-9]|[12]\d|3[01])(?:[\s_]*[-–—:][\s_]*|[\s_]+)(?=\p{L})/u;
/** A list's number a capture kept before a title: "7. Energy Transition…", "8) Actividad…". */
const LIST_NUMBER = /^\d{1,2}[.)]\s+(?=\p{Lu})/u;
/** After such a number, words that make it an ordinal, the title's own: "2. Quartal 2024", "15. November 2024". */
const ORDINAL_REST = /^\p{Lu}[\p{L}-]*\.?\s+(?:(?:19|20)\d{2}|\d{1,2}\b)/u;
/** The separators between a page title's parts ("… | MRS Communications | Springer Nature Link"). */
const PART_SEPARATOR = /(\s+\|\s+|\s+::\s+)/;

/** One part of a title without what a capture put before it. */
function withoutLeadNoise(part: string): string {
  let out = part;
  for (let k = 0; k < 2; k++) {
    const dated = out.replace(DATE_STAMP, "");
    const m = LIST_NUMBER.exec(dated);
    const rest = m ? dated.slice(m[0].length) : dated;
    // A number is a list's only before a title of its own: two words or more, and no ordinal ("2. Quartal 2024").
    const next =
      m && rest.trim().split(/\s+/).length >= 2 && !ORDINAL_REST.test(rest) ? rest : dated;
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * A title without the noise a capture put before it (19 Nov decks: "20260325 Pump it up…", "7. Energy Transition…",
 * "8. Actividad…" in footers and on the Sources page): a leading date stamp and a leading list number, off each part
 * of the title. Everything after them is the title as written; a title with neither is returned as it is. Shape only.
 */
export function withoutCaptureNoise(title: string): string {
  if (!/^\s*\d|[|:]\s+\d/.test(title)) return title;
  return title
    .split(PART_SEPARATOR)
    .map((p, i) => (i % 2 ? p : withoutLeadNoise(p.trimStart())))
    .join("");
}

/** A title that is one acronym and nothing else ("INE", "EHPA"): a publisher's name, not a document's. */
const ACRONYM = /^\p{Lu}{2,6}$/u;

/** The last piece of a page's address as words, when it is a slug of two words or more ("labour-force-survey"). */
function urlPageWords(url: string | null | undefined): string | null {
  if (!url) return null;
  let last = "";
  try {
    last = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? "");
  } catch {
    return null;
  }
  // A locale ("en-us", "de_DE") is the site's language, not the page's name.
  if (/^\p{L}{2}[-_]\p{L}{2}$/u.test(last)) return null;
  const ws = last
    .replace(FILE_EXT, "")
    .split(/[-_]+/)
    .filter((w) => /^\p{L}{2,}$/u.test(w));
  if (
    ws.length < 2 ||
    ws.join("").length !== last.replace(FILE_EXT, "").replace(/[-_]+/g, "").length
  )
    return null;
  const said = ws.join(" ");
  return said[0]!.toUpperCase() + said.slice(1);
}

/**
 * A title that is only an acronym ("INE", 19 Nov deck) names its publisher, not the page: the publisher and the page's
 * title instead ("INE: Encuesta de población activa"). The page's title is another part of the title as captured ("INE
 * | Encuesta de población activa"), else the page's address as words; with neither, the publisher's name when the
 * batch knows a fuller one, else the title as it is. Any other title is returned as it is.
 */
export function acronymTitle(
  title: string,
  url: string | null | undefined,
  publisher: string | null | undefined,
  words: SourceWords = SOURCE_WORDS_DEFAULT
): string {
  const parts = title
    .split(PART_SEPARATOR)
    .filter((_, i) => i % 2 === 0)
    .map((p) => p.trim())
    .filter(Boolean);
  const doc = parts.find((p) => !testOne(words.genericTitle, p)) ?? "";
  if (!ACRONYM.test(doc)) return title;
  // The acronym is the publisher's only when the page's own address says so ("INE" on ine.es) or the batch already
  // names the publisher by it. On any other site it is the page's subject ("GDP | U.S. Bureau of Economic Analysis",
  // "AI | MIT Technology Review"), and the title stands as captured.
  const name = doc.toLowerCase();
  const onOwnSite = hostOf(url).toLowerCase().split(".").includes(name);
  if (!onOwnSite && publisher?.trim().toLowerCase() !== name) return title;
  const page =
    parts.find((p) => p !== doc && !testOne(words.genericTitle, p) && !isJunkName(p, words)) ??
    urlPageWords(url);
  const by = publisher?.trim() || doc;
  if (page) return `${by}: ${page}`;
  return by.toLowerCase() === doc.toLowerCase() ? title : by;
}

/**
 * A batch of titles as captured, each without its capture noise and, when it is only an acronym, with its publisher and
 * page title (withoutCaptureNoise, acronymTitle). For a reader that cleans titles itself at display time (the HTML
 * deck, from the citations of the answers it is made from): the same two rules the stored labels are captured with.
 */
export function captureTitles<R extends { title: string; url?: string | null | undefined }>(
  rows: readonly R[],
  words: SourceWords = SOURCE_WORDS_DEFAULT
): R[] {
  const publishers = publishersByHost(
    rows.map((r) => ({ title: r.title, url: r.url ?? "" })),
    words
  );
  return rows.map((r) => {
    const host = hostOf(r.url);
    const title = acronymTitle(
      withoutCaptureNoise(r.title),
      r.url,
      host ? publishers.get(host) : null,
      words
    );
    return title === r.title ? r : { ...r, title };
  });
}

/** A title given in two languages, the second after the first: the first (assemble.ts `oneLanguage`, unchanged). */
function oneLanguage(name: string, words: SourceWords): string {
  const ws = name.split(" ");
  const accented = (w: string) => /[À-ÖØ-öø-ÿĀ-ž]/.test(w);
  const j = ws.findIndex((w, i) => i >= 3 && accented(w));
  if (j < 0) return name;
  let i = j;
  while (i > 3 && !/^\p{Lu}/u.test(ws[i]!)) i--;
  const head = ws.slice(0, i);
  const rest = ws.slice(i);
  if (
    !/^\p{Lu}/u.test(ws[i]!) ||
    head.some(accented) ||
    rest.length < 3 ||
    rest.length < head.length * 0.8 ||
    rest.length > head.length * 1.6 ||
    rest.filter((w) => isWord(words.secondLanguage, w)).length < 2
  )
    return name;
  return head.join(" ").replace(/[\s,;:–—-]+$/, "");
}

/**
 * The label before a document's name, off: when a word follows it (a cased letter: the deck's own test, `\p{Lu}` read
 * without case), or when it is a bracketed label ("[PDF]").
 */
function withoutLeadLabel(doc: string, words: SourceWords): string {
  words.leadLabel.lastIndex = 0;
  const m = words.leadLabel.exec(doc);
  if (!m || m.index !== 0 || !m[0]) return doc;
  const rest = doc.slice(m[0].length);
  return /\]\s*$/.test(m[0]) || /^\p{Lu}/iu.test(rest) ? rest : doc;
}

/** A title's document part as words: no site suffix, no search page's words, no label before it, one language. */
export function titleDoc(name: string, words: SourceWords = SOURCE_WORDS_DEFAULT): string {
  const parts = [
    ...new Set(
      name
        .split(/\s+\|\s+|\s+::\s+/)
        .map((p) => p.trim())
        .filter(Boolean)
    ),
  ];
  const doc = parts.find((p) => !testOne(words.genericTitle, p)) ?? parts[parts.length - 1] ?? "";
  const named = withoutLeadLabel(withoutLeadNoise(doc), words).replace(/\s+/g, " ").trim();
  return oneLanguage(withoutLeadNoise(fileWords(named)), words);
}

/**
 * A source's name as a source line shows it (assemble.ts `sourceName`): the document's own name, without a site
 * suffix, a label before it or a search page's words; a file's name as words; one language of a title given in two;
 * for a slug, `named` (the page's file or publisher) when known; for junk, `named`, else the domain as a name.
 */
export function cleanSourceTitle(
  name: string,
  named?: string | null,
  clash = false,
  words: SourceWords = SOURCE_WORDS_DEFAULT
): string {
  let out = titleDoc(name, words);
  const given = named?.trim() ?? "";
  if (isSlug(out)) {
    const slug = out.replace(/[-_]+/g, " ");
    out = given ? (clash ? `${given} (${slug})` : given) : slug;
  } else if (isJunkName(out, words)) {
    out = given || (DOMAIN.test(out) ? domainAsName(out, words) : "");
  }
  if (out.length > MAX_SOURCE_NAME) {
    const cut = out.slice(0, MAX_SOURCE_NAME - 1);
    out = `${cut.slice(0, Math.max(cut.lastIndexOf(" "), MAX_SOURCE_NAME / 2)).replace(/[\s,;:–—-]+$/, "")}…`;
  }
  return out || (isJunkName(name, words) ? "" : name.trim());
}

/** A page's host as the deck reads it: no "www.". Empty when the URL does not parse. */
export function hostOf(url: string | null | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * Who publishes on each host, in its own words (assemble.ts `hostName`), from a set of titles: the site name two or more
 * titles on the host carry after their last separator ("… - European Heat Pump Association"; the host's own domain as
 * the suffix counts as two), else the domain as a name. A suffix one title carries alone may be a subtitle.
 */
export function publishersByHost(
  rows: readonly { title: string; url: string }[],
  words: SourceWords = SOURCE_WORDS_DEFAULT
): Map<string, string> {
  const counts = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const host = hostOf(r.url);
    if (!host) continue;
    const c = counts.get(host) ?? new Map<string, number>();
    counts.set(host, c);
    const site = SITE_SUFFIX.exec(r.title.replace(/\s+/g, " "))?.[1]?.trim() ?? "";
    if (!site || testOne(words.genericTitle, site) || site.split(/\s+/).length > 6) continue;
    if (!/^\p{Lu}/u.test(site)) continue;
    const name = DOMAIN.test(site) ? domainAsName(site, words) : site;
    c.set(name, (c.get(name) ?? 0) + (DOMAIN.test(site) ? 2 : 1));
  }
  const out = new Map<string, string>();
  for (const [host, c] of counts) {
    const best = [...c].filter(([, n]) => n >= 2).sort((a, z) => z[1] - a[1])[0];
    out.set(host, best?.[0] ?? domainAsName(host, words));
  }
  return out;
}

export type SourceLabel = {
  /** The title as a source line shows it; null when the title names nothing and there is no file or host to stand in. */
  cleanTitle: string | null;
  /** Who publishes on the source's host; null when its URL has no host. */
  publisher: string | null;
};

/**
 * Each source's clean title and publisher, captured once when a batch of sources is stored. The batch is the context
 * the deck's display-time cleaning had (the other citations on a host): a site name counts once two titles on its host
 * carry it, and two slug titles on one host keep their slugs beside the name. A title that is only an acronym is given
 * its publisher and page title first (acronymTitle); a date stamp or list number before a title comes off (titleDoc).
 */
export function sourceLabels(
  rows: readonly { title: string; url: string }[],
  words: SourceWords = SOURCE_WORDS_DEFAULT
): SourceLabel[] {
  const publishers = publishersByHost(rows, words);
  const slugs = new Map<string, Set<string>>();
  for (const r of rows) {
    const host = hostOf(r.url);
    if (host && isSlug(titleDoc(r.title, words)))
      slugs.set(host, new Set([...(slugs.get(host) ?? []), r.title]));
  }
  return rows.map((r) => {
    const host = hostOf(r.url);
    const publisher = host ? (publishers.get(host) ?? null) : null;
    const file = urlFileWords(r.url, words);
    const clash = !file && !!host && (slugs.get(host)?.size ?? 0) > 1;
    const clean = cleanSourceTitle(
      acronymTitle(r.title, r.url, publisher, words),
      file ?? publisher,
      clash,
      words
    );
    return { cleanTitle: clean || null, publisher };
  });
}
