/**
 * F2 (18 Nov): a source's number style beyond German. The style is decided once per text, by how its numbers are
 * written, with the language as a hint ("139.500" alone is either reading; "46,5" and "1.234,5" are continental only).
 * The tables are Bench content (`rule:numbers.STYLES`); a drafted table changes what is read.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  NUMBER_STYLES_DEFAULT,
  NUMBER_STYLES_KEY,
  __clearBenchTablesForTests,
  continentalAsEnglish,
  extractFigures,
  isContinental,
  numberStyleOf,
  readFigures,
  scaleOf,
  SCALE_WORD,
  SCALES,
  useBenchTable,
  type Figure,
  type NumberStyles,
} from "./index.js";

const ex = (text: string): Figure[] => extractFigures(text, { sourceId: "s", how: "read" }).figures;
const show = (fs: readonly { raw: string; value: number; unit: string | null }[]) =>
  fs.map((f) => `${f.raw.replace(/[\u00a0\u202f]/g, " ")}=${f.value}${f.unit ? ` ${f.unit}` : ""}`);

afterEach(() => __clearBenchTablesForTests());

describe("number style per source (F2)", () => {
  it('reads a Spanish source\'s "139.500" as 139,500 and "46,5" as 46.5', () => {
    // Before F2: ["139.500=139.5", "5 %=5 %"] (German cue words only; the "46," was dropped as a list mark).
    const es =
      "Según la asociación del sector, en 2024 se instalaron 139.500 bombas de calor en España, un 46,5 % más que el año anterior.";
    expect(numberStyleOf(es)?.name).toBe("Spanish");
    expect(show(readFigures(es))).toEqual(["139.500=139500", "46,5 %=46.5 %"]);
    expect(show(ex(es))).toEqual(["139.500=139500", "46,5 %=46.5 %"]);
  });

  it("reads Italian, French, Dutch and Portuguese sources the continental way, with their own scale words", () => {
    const it_ =
      "Secondo il rapporto, nel 2024 sono state vendute 139.500 pompe di calore, il 46,5% in più rispetto al 2023, per un valore di 2,1 miliardi di euro.";
    expect(numberStyleOf(it_)?.name).toBe("Italian");
    expect(show(readFigures(it_))).toEqual([
      "139.500=139500",
      "46,5%=46.5 %",
      "2,1 miliardi=2100000000",
    ]);
    const fr =
      "Selon le rapport de la filière, les ventes ont atteint 139 500 unités en 2024, une baisse de 46,5 % sur un an et 2,1 milliards d'euros.";
    expect(numberStyleOf(fr)?.name).toBe("French");
    expect(show(readFigures(fr))).toEqual([
      "139 500=139500",
      "46,5 %=46.5 %",
      "2,1 milliards=2100000000",
    ]);
    const nl =
      "Volgens het rapport werden in 2024 ongeveer 139.500 warmtepompen verkocht, een daling van 46,5 procent, voor 1,2 miljard euro.";
    expect(numberStyleOf(nl)?.name).toBe("Dutch");
    expect(show(readFigures(nl))).toEqual([
      "139.500=139500",
      // "procent" is no per-cent word of the reader's yet (a follow-up); the number is read right.
      "46,5=46.5",
      "1,2 miljard euro=1200000000 €",
    ]);
    const pt =
      "Segundo a associação, foram vendidas 139.500 bombas de calor em 2024, uma queda de 46,5% e uma receita de R$ 2,1 bilhões.";
    expect(numberStyleOf(pt)?.name).toBe("Portuguese");
    expect(show(readFigures(pt))).toContain("139.500=139500");
    expect(show(readFigures(pt))).toContain("46,5%=46.5 %");
    expect(show(readFigures(pt))).toContain("2,1 bilhões=2100000000");
  });

  it("reads a false friend as its language means it, and only in that language", () => {
    expect(
      show(readFigures("Die Staatsschulden stiegen im Jahr 2024 auf rund 2,5 Billionen Euro an."))
    ).toEqual(["2,5 Billionen Euro=2500000000000 €"]);
    expect(
      show(readFigures("La deuda pública de los países alcanzó 1,2 billones de euros en 2024."))
    ).toEqual(["1,2 billones=1200000000000"]);
    // English stays English: a billion is a thousand million.
    expect(show(readFigures("Public debt reached 2.5 billion euros in 2024."))).toEqual([
      "2.5 billion euros=2500000000 €",
    ]);
  });

  it("lets the numbers decide over the language: a Mexican page writes the English way", () => {
    const mx =
      "Según la asociación, en 2024 se vendieron 139,500 unidades, un 46.5% más, y el precio medio fue de 12.75 dólares por unidad.";
    expect(numberStyleOf(mx)).toBeNull();
    expect(show(readFigures(mx))).toEqual(["139,500=139500", "46.5%=46.5 %", "12.75=12.75"]);
  });

  it("reads numbers alone as continental only when they lean by the margin, and leaves English text as it is", () => {
    // Two continental-only shapes, no language the table knows (Polish): continental.
    const pl =
      "Sprzedaż wyniosła 46,5 tys. sztuk, a udział rynkowy 12,3 procent, czyli 139.500 urządzeń.";
    expect(isContinental(pl)).toBe(true);
    expect(show(readFigures(pl))).toContain("139.500=139500");
    // One, in English: never.
    const en = "Sections 1,2 and 3 cover 139.500 units sold in Germany and 2.5% growth.";
    expect(isContinental(en)).toBe(false);
    expect(continentalAsEnglish("139.500 und 46,5")).toBe("139,500 und 46.5");
    // A citation mark is no number.
    expect(
      isContinental("Heat pumps sold 139.500 units [1,2] and [3,4] in the year to March.")
    ).toBe(false);
  });

  it("keeps the exported scale table and alternation as they were for code outside the reader", () => {
    expect(SCALES.mio).toBe(1e6);
    expect(SCALES.mrd).toBe(1e9);
    expect(SCALES.million).toBe(1e6);
    expect(Object.keys(SCALES).slice(0, 3)).toEqual(["lakh crore", "thousand crore", "thousand"]);
    const re = new RegExp(`^(?:${SCALE_WORD})$`, "i");
    for (const w of [
      "Mio.",
      "Mrd",
      "Tsd.",
      "Milliarden",
      "Millionen",
      "tausend",
      "million",
      "bn",
      "m",
    ])
      expect(re.test(w), w).toBe(true);
    // Another language's scale word is read only in its own text.
    expect(re.test("miliardi")).toBe(false);
    expect(scaleOf("miliardi")).toBeNull();
  });

  it("reads the Bench's table when one is handed in (a draft changes the read)", () => {
    const es = "Según la asociación, en 2024 se instalaron 139.500 bombas de calor en España.";
    expect(show(readFigures(es))).toEqual(["139.500=139500"]);
    const germanOnly: NumberStyles = {
      ...NUMBER_STYLES_DEFAULT,
      styles: NUMBER_STYLES_DEFAULT.styles.filter((s) => s.name === "German"),
    };
    useBenchTable(NUMBER_STYLES_KEY, () => germanOnly);
    expect(numberStyleOf(es)).toBeNull();
    expect(show(readFigures(es))).toEqual(["139.500=139.5"]);
    // A value that does not parse gives the default.
    useBenchTable(NUMBER_STYLES_KEY, () => ({ styles: "nonsense" }));
    expect(show(readFigures(es))).toEqual(["139.500=139500"]);
  });
});
