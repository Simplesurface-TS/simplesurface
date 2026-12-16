// The citation check: a model from a DIFFERENT lab reads each cited claim next to the exact passages it cites and says
// whether the passages support it. Failing claims get one rewrite by the research model; whatever still fails is labelled
// on the answer. Nothing here ever blocks the answer.
import { chatJSON, type CallResult } from "./llm.js";
import { getSource, resolveCitation, type EvidenceStore, type Passage } from "./evidence.js";
import { extractClaims, cleanCitations, type Claim, type Verdict } from "./cite.js";
import { readFigures } from "./numbers.js";
import { figureWindow, passageForClaim, SPAN_CHARS } from "./claim-span.js";
import type { ModelKey } from "./models.js";
import { defineNumber, defineText, fill } from "../moe-content/store.js";

const BATCH = 8;
// content/quickwins: claims a judge call takes, and the two calls' output allowances.
const batchSize = defineNumber("setting:check.batch", BATCH);
const judgeMaxTokens = defineNumber("setting:check.judge_max_tokens", 4000);
const repairMaxTokens = defineNumber("setting:check.repair_max_tokens", 6000);
/**
 * The longest one check (its batches, side by side) waits on the checker. A batch not back by then is given up and
 * stays unchecked, as a failed one does. Round 107588a0 (10 Nov, In-depth): the answer was written at 104 s, then two
 * batches took 172 and 175 s on the checker's fallback host, a reply that only the 240 s call limit would have cut.
 */
export const JUDGE_TIMEOUT_MS = 60_000;
const judgeTimeoutMs = defineNumber("setting:check.judge_timeout_ms", JUDGE_TIMEOUT_MS);

/**
 * The passages a claim cites, as the checker reads them. A passage of a document page that lacks the claim's figures
 * while its page holds them is read as the span of that page around them (claim-span.ts), under the id Moe wrote and
 * no longer than a passage: the page a document reader cut into several passages is judged as the one page it is.
 */
function evidenceFor(claim: Claim, ev: EvidenceStore) {
  return claim.cites
    .map((id) => {
      const r = resolveCitation(ev, id);
      if (!r) return "";
      // Two passages of one page widen to the same span: it is read once.
      const seen = new Set<string>();
      return r.passages
        .map((p) => ({
          id: p.id,
          text: p.via ? viaText(ev, p, claim.text) : passageForClaim(ev, p, claim.text, SPAN_CHARS),
        }))
        .filter((x) => !seen.has(x.text) && !!seen.add(x.text))
        .map((x) => `[${x.id}] ${x.text}`)
        .join("\n");
    })
    .filter(Boolean)
    .join("\n");
}

/** What a simpledoc's sentence given under the page it links says to the checker when the page itself was not read. */
const VIA_UNREAD = "(a simpledoc's sentence citing this page; the page itself was not read)";

/**
 * A simpledoc's sentence given under the page it cites (tools.ts readWorkspaceFile) is checked against that page: the
 * span of it around the claim's figures when this turn read the page, else the sentence, said to be only that.
 */
function viaText(ev: EvidenceStore, p: Passage, claim: string): string {
  const page = pageRead(ev, p.sourceId);
  const at = page ? figureWindow(page, claim, SPAN_CHARS) : null;
  return page && at ? page.slice(at.start, at.end).trim() : `${VIA_UNREAD} ${p.text}`;
}

/** The page a source stands for, when this turn read it (a web page read, not only its search passages). */
const pageRead = (ev: EvidenceStore, sourceId: string): string | null =>
  getSource(ev, sourceId)?.depth === "page" ? (ev.pages[sourceId]?.text ?? null) : null;

/**
 * A claim whose every cited passage is a simpledoc's sentence about a page this turn did not read rests on the
 * simpledoc's say-so alone: never "supported" (the same rule as the filing's: a simpledoc is never its own source).
 */
function onlyTheDraft(claim: Claim, ev: EvidenceStore): boolean {
  const passages = claim.cites.flatMap((id) => resolveCitation(ev, id)?.passages ?? []);
  return passages.length > 0 && passages.every((p) => !!p.via && pageRead(ev, p.sourceId) === null);
}

/** For answers that review a document: tells the checker that F passages are the document being quoted. */
export const QUOTING_NOTE = `Passages with ids starting with F are the document under review. A claim may quote it and then contrast it with other
sources ("the slide says X; sources show Y"): the quoted part counts as supported when the F passage contains it, even if
other passages contradict it. Judge the rest of the claim against the other passages.`;

export const quotingNote = defineText("prompt:check.QUOTING_NOTE", QUOTING_NOTE);

/** The judge's system prompt; `{{note}}` is the quoting note (a line of its own) or nothing. Its JSON line stays code. */
export const JUDGE_SYSTEM = `You check research citations. For each claim, decide from the cited passages ONLY:
- "supported": the passages state what the claim says (figures, entities, periods match; faithful paraphrase is fine).
- "partial": the passages support part of it, or a weaker version (e.g. the claim drops a qualifier like "up to", "estimated", or generalises).
- "unsupported": the passages do not say it, or contradict it.
An inference is "supported" when it follows directly from facts the passages state. Do not use outside knowledge.{{note}}
Also say what each claim is about and for when: "about" is the company, product, place or other entity the claim gives its figure for, in at most 6 words ("Atlas Copco", "India cold chain logistics"), and "period" is the year or period the claim states for it ("2025", "FY2024"), or "" when it states none. Copy them from the claim, not from the passages.`;
const judgeSystem = defineText("prompt:check.JUDGE_SYSTEM", JUDGE_SYSTEM);

/** The document under review is quoted, not claimed. A claim citing only that document is checked by code (its quotes
 *  must appear in the document), and figures the document itself states are not "missing" from web passages.
 *  Returns the claims settled here, which the model checker then skips. */
export function settleQuotes(claims: Claim[], ev: EvidenceStore): Claim[] {
  const docIds = new Set(
    ev.sources.filter((s) => s.kind === "file" && s.fileId?.startsWith("context-")).map((s) => s.id)
  );
  if (!docIds.size) return [];
  const norm = (s: string) =>
    s.toLowerCase().replace(/[“”]/g, '"').replace(/[‐-―]/g, "-").replace(/\s+/g, " ").trim();
  const docText = ev.passages
    .filter((p) => docIds.has(p.sourceId))
    .map((p) => p.text)
    .join("\n");
  const doc = norm(docText);
  // A figure the document states, as written (its number, grouping aside: "11,49,307" is "1,149,307"): the records
  // of its passages, else (a passage added without them) read on the spot.
  const docRecords = ev.figures.filter((f) => docIds.has(f.sourceId));
  const docNumbers = new Set(
    (docRecords.length ? docRecords : readFigures(docText, { every: true })).map((f) => f.shown)
  );
  const inDoc = (fig: string) => {
    const n = readFigures(fig, { every: true })[0]?.shown;
    return n !== undefined && docNumbers.has(n);
  };
  const settled: Claim[] = [];
  for (const c of claims) {
    c.missingNumbers = c.missingNumbers.filter((f) => !inDoc(f));
    c.uncitedNumbers = c.uncitedNumbers.filter((f) => !inDoc(f));
    if (!c.cites.length || !c.cites.every((id) => docIds.has(id.split(".")[0]))) continue;
    // Quotes are compared on letters and digits only (a colon or a table cell border is not a misquote), and a quote
    // shortened with an ellipsis must match piece by piece.
    const bare = (s: string) => s.replace(/[^a-z0-9]+/g, " ").trim();
    const docBare = bare(doc);
    const quotes = [...c.text.matchAll(/["“]([^"”]{3,})["”]/g)].map((m) => norm(m[1]));
    const missing = quotes.filter((q) =>
      q
        .split(/…|\.\.\./)
        .map(bare)
        .filter(Boolean)
        .some((part) => !docBare.includes(part))
    );
    c.verdict = missing.length ? "partial" : "supported";
    if (missing.length)
      c.reason = `quoted text not found in the document: "${missing[0].slice(0, 60)}"`;
    settled.push(c);
  }
  return settled;
}

export async function judge(
  claims: Claim[],
  ev: EvidenceStore,
  checker: ModelKey,
  onCall: (c: CallResult) => void,
  note?: string
): Promise<void> {
  const cited = claims.filter((c) => c.cites.length);
  const batches: Claim[][] = [];
  const size = batchSize();
  const maxTokens = judgeMaxTokens();
  for (let k = 0; k < cited.length; k += size) batches.push(cited.slice(k, k + size));
  const late = new AbortController();
  const timer = setTimeout(
    () => late.abort(new Error("the check ran out of time")),
    judgeTimeoutMs()
  );
  timer.unref?.();
  await Promise.all(
    batches.map(async (batch) => {
      const items = batch
        .map((c) => `### Claim ${c.i}\n${c.text}\nCited passages:\n${evidenceFor(c, ev)}`)
        .join("\n\n");
      try {
        const { data, calls } = await chatJSON<{
          results: {
            i: number;
            verdict: string;
            reason?: string;
            about?: string;
            period?: string;
          }[];
        }>({
          model: checker,
          effort: "low",
          maxTokens,
          signal: late.signal,
          messages: [
            {
              role: "system",
              content: `${fill(judgeSystem(), { note: note ? `\n${note}` : "" })}
Return JSON: {"results":[{"i":<claim number>,"verdict":"supported|partial|unsupported","reason":"<under 20 words, only when not supported>","about":"<the entity>","period":"<the period or empty>"}]}`,
            },
            { role: "user", content: items },
          ],
        });
        calls.forEach(onCall);
        for (const r of data.results || []) {
          const c = batch.find((x) => x.i === Number(r.i));
          if (c && ["supported", "partial", "unsupported"].includes(r.verdict)) {
            c.verdict = r.verdict as Verdict;
            c.reason = r.reason || undefined;
            // Compared by code against the records that back the claim (doubts.ts); never shown.
            if (typeof r.about === "string" && r.about.trim())
              c.about = r.about.trim().split(/\s+/).slice(0, 6).join(" ");
            if (typeof r.period === "string" && r.period.trim())
              c.period = r.period.trim().slice(0, 40);
          }
        }
      } catch {
        /* the batch stays unchecked (failed, or out of time) — labelled as such, never shown as checked */
      }
    })
  ).finally(() => clearTimeout(timer));
  for (const c of cited) {
    if (!c.verdict) c.verdict = "unchecked";
    // Code's figure check outranks the model: a figure absent from every cited passage is not "supported".
    if (c.missingNumbers.length && c.verdict === "supported") {
      c.verdict = "partial";
      c.reason = `${c.missingNumbers.join(", ")} not in the cited passage`;
    }
    if (c.verdict === "supported" && onlyTheDraft(c, ev)) {
      c.verdict = "partial";
      c.reason = "as the simpledoc states it; the page itself was not read";
    }
  }
}

/** The rewrite's system prompt, its JSON line aside (that stays code). */
export const REPAIR_SYSTEM = `You fix sentences in a research answer whose citations do not hold up. For each sentence:
- keep it only as far as its cited passages support it — soften, narrow or correct it to match them exactly (same figures, units, periods, qualifiers);
- or, if nothing supports it, rewrite it to say the point could not be confirmed, or mark it clearly as a judgement ("This suggests…") without a citation;
- keep the citation markers like [S3.1] for passages that do support the new wording; never invent ids.`;
const repairSystem = defineText("prompt:check.REPAIR_SYSTEM", REPAIR_SYSTEM);

const needsFix = (c: Claim) =>
  c.verdict === "partial" || c.verdict === "unsupported" || c.uncitedNumbers.length > 0;

/** One rewrite round for the claims that failed, then a re-check of just those. Returns the revised answer. */
export async function repair(
  answer: string,
  claims: Claim[],
  ev: EvidenceStore,
  writer: ModelKey,
  checker: ModelKey,
  onCall: (c: CallResult) => void,
  /** The analyst's own messages: their rates are theirs in the rewrite's claims too (cite.ts extractClaims). */
  said: readonly string[] = []
): Promise<{ answer: string; claims: Claim[] }> {
  const bad = claims.filter(needsFix);
  if (!bad.length) return { answer, claims };
  const items = bad
    .map((c) => {
      const why =
        c.uncitedNumbers.length && !c.cites.length
          ? `has figures (${c.uncitedNumbers.join(", ")}) but no citation`
          : `${c.verdict}: ${c.reason || "the cited passage does not state this"}`;
      return `### ${c.i}\nSentence: ${c.raw}\nProblem: ${why}\nCited passages:\n${evidenceFor(c, ev) || "(none)"}`;
    })
    .join("\n\n");
  try {
    const { data, calls } = await chatJSON<{ replacements: { i: number; text: string }[] }>({
      model: writer,
      effort: "low",
      maxTokens: repairMaxTokens(),
      messages: [
        {
          role: "system",
          content: `${repairSystem()}
Return JSON: {"replacements":[{"i":<number>,"text":"<the replacement sentence, markdown, with markers>"}]}`,
        },
        { role: "user", content: items },
      ],
    });
    calls.forEach(onCall);
    let revised = answer;
    for (const r of data.replacements || []) {
      const c = bad.find((x) => x.i === Number(r.i));
      if (!c || typeof r.text !== "string" || !r.text.trim()) continue;
      // Replace inside the original line so list bullets and table pipes survive.
      const body = c.raw.replace(/^[-*]\s+|^\d+\.\s+/, "");
      const next = r.text.trim().replace(/^[-*]\s+|^\d+\.\s+/, "");
      if (revised.includes(body)) revised = revised.replace(body, next);
    }
    revised = cleanCitations(revised, ev).answer;
    const fresh = extractClaims(revised, ev, said);
    // Carry verdicts over for claims that did not change; judge only the new ones. Unchanged means the same words read
    // against the same citations: a sentence whose covering mark the rewrite moved or dropped is judged again.
    const old = new Map(claims.map((c) => [c.raw, c]));
    const kept = (c: Claim): Claim | undefined => {
      const o = old.get(c.raw);
      return o && o.cites.join(",") === c.cites.join(",") ? o : undefined;
    };
    const changed = fresh.filter((c) => !kept(c));
    for (const c of fresh) {
      const o = kept(c);
      if (o) {
        c.verdict = o.verdict;
        c.reason = o.reason;
        c.about = o.about;
        c.period = o.period;
      } else c.revised = true;
    }
    await judge(changed, ev, checker, onCall);
    return { answer: revised, claims: fresh };
  } catch {
    return { answer, claims };
  }
}
