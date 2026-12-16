import { describe, expect, it } from "vitest";
import {
  cleanSlideWords,
  cleanWords,
  doubledUnits,
  numberBook,
  plainOf,
  resolveSlide,
  Resolver,
  scopeOf,
  strayFigures,
  wordsOfSlide,
  type Slide,
} from "./index.js";

const book = numberBook([
  {
    sectionId: "s",
    numbers: [
      { fieldId: "s:n1", value: 14, written: "14%" },
      { fieldId: "s:n2", value: 5e9, written: "USD 5 bn" },
      { fieldId: "s:n3", value: 120, written: "120 units" },
    ],
  },
]);
const resolver = () => new Resolver({ section: "s", scope: scopeOf(book, "s"), tables: [] });
const text = (raw: string) => plainOf(resolver().text(cleanWords(raw), "Headline"));

describe("slide words never carry link syntax or citation debris (live 5 Nov, slide 4)", () => {
  it("takes the live fragments out whole", () => {
    expect(cleanWords("14% [[10]](https://www.")).toBe("14%");
    expect(cleanWords("[10]](https://www.")).toBe("");
    expect(cleanWords("Pathology grows 14% CAGR [10]](https://www.")).toBe(
      "Pathology grows 14% CAGR"
    );
    // What #991's fallback cleaner left of "14% [[10]](https://www.".
    expect(cleanWords("14% [](")).toBe("14%");
    expect(
      cleanWords("Grows 14% [[10]](https://www.ibef.org/industry/healthcare-india) to 2030.")
    ).toBe("Grows 14% to 2030.");
  });

  it("takes out every citation form, and a bare address", () => {
    expect(cleanWords("Sales rose [1, 2] and [[3]] then [^4] and [\\[5\\]](https://x.org).")).toBe(
      "Sales rose and then and."
    );
    expect(cleanWords("Labs grew [7](https://example.com/a) fast")).toBe("Labs grew fast");
    expect(cleanWords("See https://www.ibef.org/x for more")).toBe("See for more");
    expect(cleanWords("Grows fast [](")).toBe("Grows fast");
  });

  it("keeps a link's words, and a figure's ref inside them", () => {
    expect(cleanWords("[IBEF](https://www.ibef.org/x) puts growth at {s:n1}")).toBe(
      "IBEF puts growth at {s:n1}"
    );
    expect(cleanWords("Growth of [{s:n1}](https://www.ibef.org/x) a year")).toBe(
      "Growth of {s:n1} a year"
    );
    expect(cleanWords("[IBEF](https://www.")).toBe("IBEF");
  });

  it("leaves ids, years in brackets and plain words exactly as they were", () => {
    for (const t of [
      "Reached {s:n1} [R1:n4] per R1.p3",
      "Sales in [2024] rose",
      "He had had enough of the the plan",
      "Margins (after costs) improved",
      "  spaced  words  ",
    ])
      expect(cleanWords(t)).toBe(t);
  });
});

describe("a word said twice beside a figure is said once (live 5 Nov, slide 2)", () => {
  it("collapses the repeat after a typed figure or a ref", () => {
    expect(cleanWords("14% CAGR CAGR")).toBe("14% CAGR");
    expect(cleanWords("USD 5 bn bn")).toBe("USD 5 bn");
    expect(cleanWords("Grows at {s:n1} CAGR CAGR to 2030")).toBe("Grows at {s:n1} CAGR to 2030");
    expect(text("Grows at {s:n1} CAGR CAGR to 2030")).toBe("Grows at 14% CAGR to 2030");
  });

  it("drops the words that repeat a word the ref already prints", () => {
    expect(text("Worth {s:n2} bn bn")).toBe("Worth USD 5 bn");
    expect(text("Sold {s:n3} units a day")).toBe("Sold 120 units a day");
  });

  it("never touches a prose repeat away from a figure", () => {
    expect(cleanWords("The firm had had a good year")).toBe("The firm had had a good year");
    expect(text("The firm had had {s:n1} growth")).toBe("The firm had had 14% growth");
  });

  it("the doubled-unit check flags the same repeat, and nothing in prose", () => {
    expect(doubledUnits("grows 14% CAGR CAGR to 2030")).toEqual(["CAGR CAGR"]);
    expect(doubledUnits("USD 5 bn bn")).toEqual(["bn bn"]);
    expect(doubledUnits("3 million million")).toEqual(["million million"]);
    expect(doubledUnits("The firm had had 14% growth")).toEqual([]);
  });
});

describe("the one place all slide words pass before they are drawn", () => {
  const slide: Slide = {
    skeleton: "full",
    headline: "Diagnostics grows {s:n1} CAGR CAGR [[10]](https://www.ibef.org/x)",
    blocks: [
      {
        type: "points",
        title: "What [IBEF](https://www.ibef.org/x) says",
        items: [
          { heading: "Growth [10]](https://www.", text: "Grows {s:n1} CAGR [[10]](https://www." },
          { heading: "Scale", text: "Worth {s:n2} today [](" },
        ],
      },
    ],
    from: ["s.p1"],
  };

  it("resolveSlide draws every word cleaned, refs kept", () => {
    const r = resolver();
    const out = resolveSlide(r, slide);
    expect(r.failures).toEqual([]);
    expect(plainOf(out.headline)).toBe("Diagnostics grows 14% CAGR");
    const b = out.blocks[0]!;
    expect(b.type).toBe("points");
    if (b.type !== "points") return;
    expect(b.title).toBe("What IBEF says");
    expect(b.items.map((i) => [i.heading, plainOf(i.text)])).toEqual([
      ["Growth", "Grows 14% CAGR"],
      ["Scale", "Worth USD 5 bn today"],
    ]);
    // The source refs the checks and the source line read are all still there.
    expect(out.headline.some((s) => s.kind === "num" && s.num.key === "s:n1")).toBe(true);
  });

  it("the stray-figure check reads the cleaned words: a citation's number is not a typed figure", () => {
    expect(wordsOfSlide(slide).flatMap((w) => strayFigures(w.text))).toEqual([]);
  });

  it("a slide with nothing to clean is the same object", () => {
    const plain: Slide = { ...slide, headline: "Diagnostics grows {s:n1}", blocks: [] };
    expect(cleanSlideWords(plain)).toBe(plain);
  });
});
