/**
 * before-live-1 (S1, review-1409): a scatter's point names reach the PPTX in the chart's own label text. PptxGenJS
 * writes each point's `<c:dLbl>` with an empty `<a:defRPr/>`, so the chart's `dataLabelColor` never reached them and
 * LibreOffice and PowerPoint drew the names black: unreadable on Noir's black page and on any Style's dark page. The
 * finish pass (pptx-draw.ts withChartXml, ChartXml `pointLabels`) gives each the chart's own label run properties.
 * No database, no browser, no model.
 */
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import "../../moe-content/all-sites.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";
import { withChartXml } from "../pptx-draw.js";
import { chartDeck, GALLERY, GALLERY_KIT } from "./fixtures/chart-gallery.js";

const nul = async () => null;
const htmlOnly = {
  layout: nul as unknown as DeckPptxOptions["layout"],
  render: nul as unknown as DeckPptxOptions["render"],
  measure: nul as unknown as DeckPptxOptions["measure"],
};

/** Each scatter chart part of a deck's HTML-only PPTX: its chart-level label colour and each point label's. */
async function scatterLabels(look: string) {
  const kit = { ...GALLERY_KIT, look };
  const { deck } = chartDeck(kit, {
    scatter: GALLERY.scatter!,
    dark: { ...GALLERY.scatter!, dark: true },
  });
  const parts = unzipSync(new Uint8Array(await deckPptx(deck, { ...htmlOnly, kit })));
  return Object.keys(parts)
    .filter((p) => /^ppt\/charts\/chart\d+\.xml$/.test(p))
    .sort()
    .map((p) => {
      const xml = strFromU8(parts[p]!);
      const own = /<c:txPr>[\s\S]*?<a:srgbClr val="([0-9A-F]{6})"/.exec(xml)?.[1];
      const points = [...xml.matchAll(/<c:dLbl>[\s\S]*?<\/c:dLbl>/g)].map((m) => m[0]);
      const named = points.filter((l) => /<a:t>[^<]+<\/a:t>/.test(l));
      return { own, points, named };
    });
}

describe("a scatter's point names in the PPTX take the chart's label colour (S1)", () => {
  it.each(["noir", "classic", "atlas"])(
    "%s: every point label on the light page and the dark page carries the chart's own",
    async (look) => {
      const charts = await scatterLabels(look);
      expect(charts).toHaveLength(2);
      for (const c of charts) {
        expect(c.own).toBeTruthy();
        expect(c.named.length).toBe(5);
        for (const l of c.points) {
          expect(l).not.toContain("<a:defRPr/>");
          expect(l).toContain(`<a:solidFill><a:srgbClr val="${c.own}"/></a:solidFill>`);
        }
      }
      // The light page's and the dark page's names differ (each its ground's label ink).
      expect(charts[0]!.own).not.toBe(charts[1]!.own);
    }
  );

  it("Noir's names are its warm light ink on the black, and its black on the red", async () => {
    const [black, red] = await scatterLabels("noir");
    expect(black!.own).toBe("D6D3CB");
    expect(red!.own).toBe("0E0E0E");
  });

  it("a part with no point labels to colour is left as it is", () => {
    const xml =
      "<c:scatterChart><c:ser><c:dLbls><c:dLbl><c:tx><c:rich><a:p><a:pPr><a:defRPr/></a:pPr></a:p></c:rich></c:tx></c:dLbl></c:dLbls></c:ser></c:scatterChart>";
    expect(withChartXml(xml, {})).toBe(xml);
    // Asked, but the chart names no label text of its own: nothing to copy, nothing changed.
    expect(withChartXml(xml, { pointLabels: true })).toBe(xml);
  });

  it("an empty label setting of a series is never taken for the chart's own (review of before-live-1)", () => {
    const xml =
      "<c:scatterChart><c:ser><c:dLbls><c:dLbl><c:tx><c:rich><a:p><a:pPr><a:defRPr/></a:pPr></a:p></c:rich></c:tx></c:dLbl><c:txPr><a:p><a:pPr><a:defRPr/></a:pPr></a:p></c:txPr></c:dLbls></c:ser>" +
      '<c:dLbls><c:txPr><a:p><a:pPr><a:defRPr sz="1050"><a:solidFill><a:srgbClr val="D6D3CB"/></a:solidFill></a:defRPr></a:pPr></a:p></c:txPr></c:dLbls></c:scatterChart>';
    const out = withChartXml(xml, { pointLabels: true });
    expect(out).toContain(
      '<c:dLbl><c:tx><c:rich><a:p><a:pPr><a:defRPr sz="1050"><a:solidFill><a:srgbClr val="D6D3CB"/></a:solidFill></a:defRPr></a:pPr>'
    );
    expect(out.match(/<c:dLbls>/g)).toHaveLength(2);
  });
});
