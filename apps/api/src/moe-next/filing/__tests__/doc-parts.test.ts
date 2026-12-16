import { describe, expect, it } from "vitest";
import { FILING_ATTR } from "@simplesurface/simpledoc";
import { filingDocParts } from "../doc-parts.js";
import { MAX_RICH_FIELD_BYTES, capField } from "../../trace.js";
import { FILING_SNAPSHOT_MAX_BYTES } from "@simplesurface/shared";

type N = { type: string; attrs?: Record<string, unknown>; content?: N[]; text?: string };
const h = (sid: string, level: number, text: string): N => ({
  type: "heading",
  attrs: { level, sid },
  content: [{ type: "text", text }],
});
const p = (text: string, filing?: string): N => ({
  type: "paragraph",
  ...(filing ? { attrs: { [FILING_ATTR]: filing } } : {}),
  content: [{ type: "text", text }],
});
const doc = (...content: N[]) => ({ type: "doc", content });

const BEFORE = doc(
  h("t", 1, "Maternity hospitals"),
  h("a", 2, "Part one"),
  p("One."),
  h("b", 2, "Part two"),
  p("Two."),
  h("c", 2, "Old part"),
  p("Gone soon.")
);

describe("filingDocParts", () => {
  it("names the parts added, changed and removed, with each before and after, and counts the filing's blocks", () => {
    const after = doc(
      h("t", 1, "Maternity hospitals"),
      h("a", 2, "Part one"),
      p("One."),
      h("b", 2, "Part two"),
      p("Two."),
      p("Shortlist: three hospitals.", "fil-x"),
      h("d", 2, "Cost"),
      p("Packages run high.", "fil-x")
    );
    const r = filingDocParts({ documentId: "doc", filingId: "fil-x", before: BEFORE, after })!;
    expect(r.parts).toEqual({
      documentId: "doc",
      added: ["d"],
      changed: ["b"],
      removed: ["c"],
      blocks: 2,
    });
    const b = r.snapshot.parts.find((x) => x.sid === "b")!;
    expect(b.number).toBe("2");
    expect(b.before).toContain("Two.");
    expect(b.before).not.toContain("Shortlist");
    expect(b.after).toContain("Shortlist: three hospitals.");
    expect(r.snapshot.parts.find((x) => x.sid === "d")).toMatchObject({
      change: "added",
      before: null,
      title: "Cost",
    });
    expect(r.snapshot.parts.find((x) => x.sid === "c")).toMatchObject({
      change: "removed",
      after: null,
    });
    // The untouched part and the title are not in the snapshot.
    expect(r.snapshot.parts.map((x) => x.sid).sort()).toEqual(["b", "c", "d"]);
    expect(r.snapshot.cutChars).toBeUndefined();
  });

  it("is null when nothing changed", () => {
    expect(filingDocParts({ documentId: "d", filingId: "f", before: BEFORE, after: BEFORE })).toBe(
      null
    );
  });

  it("cuts long parts to the cap, head and tail kept, and says how much went", () => {
    const long = "word ".repeat(4_000).trim();
    const after = doc(h("a", 2, "Part one"), p("One."), p(`START ${long} END`, "f"));
    const r = filingDocParts({
      documentId: "d",
      filingId: "f",
      before: doc(h("a", 2, "Part one"), p("One.")),
      after,
      maxBytes: 2_000,
    })!;
    const a = r.snapshot.parts[0]!;
    expect(Buffer.byteLength(JSON.stringify(r.snapshot))).toBeLessThanOrEqual(2_000);
    expect(a.after).toContain("START");
    expect(a.after).toContain("END");
    expect(a.after).toMatch(/characters cut/);
    expect(r.snapshot.cutChars).toBeGreaterThan(15_000);
  });

  it("a large non-Latin, escape-heavy filing still keeps its row: the snapshot is cut by stored bytes, not characters", () => {
    // Devanagari and CJK are 3 bytes a character in UTF-8; quotes, backslashes and newlines double when escaped.
    const hindi = 'हिन्दी में "उद्धरण" \\ पंक्ति\t'.repeat(6_000);
    const cjk = '中文報告「引用」\\"\t'.repeat(8_000);
    const after = doc(
      h("a", 2, "Part one"),
      p("One."),
      p(hindi, "f"),
      h("z", 2, "部分二"),
      p(cjk, "f")
    );
    const r = filingDocParts({
      documentId: "d",
      filingId: "f",
      before: doc(h("a", 2, "Part one"), p("One.")),
      after,
    })!;
    expect(r.parts.added).toEqual(["z"]);
    expect(r.parts.changed).toEqual(["a"]);
    const stored = { parts: r.parts, toolResult: r.snapshot };
    const bytes = Buffer.byteLength(JSON.stringify(stored));
    expect(bytes).toBeLessThanOrEqual(FILING_SNAPSHOT_MAX_BYTES + 1_024);
    // The row as the trace store writes it: not replaced by a cut preview, so the part ids survive.
    const kept = capField(stored, MAX_RICH_FIELD_BYTES) as typeof stored & { cut?: boolean };
    expect(kept.cut).toBeUndefined();
    expect(kept.parts.added).toEqual(["z"]);
    // Heads and tails kept, with the marker, and the cut counted.
    const a = r.snapshot.parts.find((x) => x.sid === "a")!.after!;
    expect(a.startsWith("## Part one")).toBe(true);
    expect(a).toMatch(/characters cut/);
    expect(a).toContain("पंक्ति");
    expect(r.snapshot.cutChars).toBeGreaterThan(50_000);
  });
});
