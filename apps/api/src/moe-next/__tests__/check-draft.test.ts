/**
 * The claim check under the one rule for a simpledoc's passages (tools.ts draftPassages, staging 12 Nov, thread
 * a44793f8 step 2): a claim cited to the annual report through the simpledoc's sentence is read against the report
 * itself when the turn read it, and is never "supported" on the simpledoc's say-so alone. Scripted checker: it calls
 * every claim supported, as the record's checker did (round e241579c, seq 19).
 */
import { describe, expect, it, vi } from "vitest";
import type { CallOpts } from "../llm.js";
import { judge } from "../check.js";
import { extractClaims } from "../cite.js";
import { fileSource, newEvidence, webSource } from "../evidence.js";
import { draftPassages } from "../tools.js";
import { ATLAS_DOC, REPORT_URL, STEP2_F1_4 } from "../filing/__tests__/answer-sourcing-record.js";

const llm = vi.hoisted(() => ({ calls: [] as CallOpts[] }));
vi.mock("../llm.js", () => ({
  chatJSON: vi.fn(async (o: CallOpts) => {
    llm.calls.push(o);
    const n = (String(o.messages[1]?.content).match(/### Claim \d+/g) ?? []).length;
    return {
      data: { results: Array.from({ length: n }, (_, i) => ({ i, verdict: "supported" })) },
      calls: [],
    };
  }),
}));

const CLAIM =
  "Vacuum Technique’s organic order growth was 2% in 2024, with structural changes contributing +2% and currency effects −1%";

function step2(readTheReport: boolean) {
  const ev = newEvidence();
  const draft = fileSource(
    ev,
    "doc-5926dab6",
    "Atlas Copco’s 2024 Annual Report",
    ATLAS_DOC,
    "simpledoc"
  );
  const [p] = draftPassages(ev, draft, STEP2_F1_4, STEP2_F1_4, []).passages;
  if (readTheReport) {
    const report = webSource(ev, { url: REPORT_URL });
    report.depth = "page";
    ev.setPage(
      report.id,
      "Page 25: Vacuum Technique. Orders received increased 3% to MSEK 36 629 (35 723), corresponding to an organic order growth of 2%. Structural changes +2%, currency −1%.",
      { state: "full", how: "read" }
    );
  }
  return { ev, cite: p!.id };
}

describe("the claim check reads a simpledoc's sentence for what it is", () => {
  it("the report not read: the checker is told it is the simpledoc's sentence, and the claim is at most partly supported", async () => {
    llm.calls.length = 0;
    const { ev, cite } = step2(false);
    const claims = extractClaims(`${CLAIM} [${cite}].`, ev);
    await judge(claims, ev, "everyday" as never, () => undefined);
    expect(String(llm.calls[0]!.messages[1]!.content)).toContain(
      "(a simpledoc's sentence citing this page; the page itself was not read)"
    );
    expect(claims[0]!.verdict).toBe("partial");
    expect(claims[0]!.reason).toBe("as the simpledoc states it; the page itself was not read");
  });

  it("the report read this turn: the claim is read against the report's own words", async () => {
    llm.calls.length = 0;
    const { ev, cite } = step2(true);
    const claims = extractClaims(`${CLAIM} [${cite}].`, ev);
    await judge(claims, ev, "everyday" as never, () => undefined);
    const input = String(llm.calls[0]!.messages[1]!.content);
    expect(input).toContain("organic order growth of 2%");
    expect(input).not.toContain("simpledoc's sentence");
    expect(claims[0]!.verdict).toBe("supported");
  });
});
