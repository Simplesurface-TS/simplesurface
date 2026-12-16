/**
 * A workspace file a deck draws on (a deck, a simpledoc, a PDF, a workbook) is cited by its document:// address. Its
 * Sources row and the slide's foot name it by its title; an internal id is never printed (staging 21 Nov: a deck made
 * from a Moe-made deck printed "34e63501-…" twice, as the row's publisher and its domain). No model, no spend.
 */
import { describe, expect, it } from "vitest";
import { readFacts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { assemblePage, sourcesPages } from "../assemble.js";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const FILES = [
  { id: "34e63501-fa27-47c8-b148-c561ee98d98d", title: "Atlas Copco 2024 results update" },
  { id: "5b0c1d2e-3f40-4a51-8b62-7c83d94ea5f6", title: "Compressor market simpledoc" },
  { id: "6c1d2e3f-4051-4b62-9c73-8d94ea5fb607", title: "Atlas Copco annual report 2024" },
  { id: "7d2e3f40-5162-4c73-ad84-9ea5fb60c718", title: "Segment model workbook" },
];

describe("a workspace file as a deck's source", () => {
  it("is named by its title on the Sources page and the foot, never by its document id", () => {
    const f = readFacts({
      title: "Atlas Copco 2024",
      sources: [
        {
          id: "P1",
          title: "Atlas Copco notes",
          publisher: "",
          text: "Revenue was SEK 176.8bn [1]. Operating cash flow was SEK 34.0bn [2]. Margin was 21.6% [3]. Orders were SEK 170.6bn [4].",
        },
      ],
      citations: FILES.map((d, i) => ({ n: i + 1, title: d.title, url: `document://${d.id}` })),
    });
    const refs = [...f.figures.values()].map((x) => x.key);
    const p = assemblePage(
      { title: "Results", label: "2024", html: `<p>${refs.map((r) => `{${r}}`).join(", ")}.</p>` },
      { facts: f, palette: paletteOf("classic"), rowTitle: "Results", sources: ["P1"] }
    );
    expect(p.source).not.toMatch(UUID);
    expect(p.sourceList).toHaveLength(FILES.length);
    const body = sourcesPages([p.sourceList], paletteOf("classic"))
      .map((s) => s.body)
      .join("");
    for (const d of FILES) expect(body).toContain(d.title);
    expect(body).not.toMatch(UUID);
    expect(body).not.toContain("document:");
  });

  it("a web citation keeps its domain on the Sources page", () => {
    const f = readFacts({
      title: "t",
      sources: [{ id: "P1", title: "x", publisher: "", text: "Revenue was SEK 176.8bn [1]." }],
      citations: [{ n: 1, title: "Annual report 2024", url: "https://www.atlascopcogroup.com/ar" }],
    });
    const refs = [...f.figures.values()].map((x) => x.key);
    const p = assemblePage(
      { title: "R", label: "L", html: `<p>{${refs[0]}}</p>` },
      { facts: f, palette: paletteOf("classic"), rowTitle: "R", sources: ["P1"] }
    );
    const [page] = sourcesPages([p.sourceList], paletteOf("classic"));
    expect(page!.body).toMatch(/<div class="ss-ref-meta">.*atlascopcogroup\.com/);
  });
});
