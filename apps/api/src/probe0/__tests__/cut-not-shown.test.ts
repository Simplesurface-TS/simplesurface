// The 2026-09-25 section B run's right numbers that were on saved pages but never shown
// ("cutNotShown"): OCR's letter-O zeros, tables flattened onto one line, empty first cells, and the
// customs "Pharmacie" row among twenty product rows. Text copied from that run's pages.
import { describe, expect, it } from "vitest";
import { cutPage, parseFlatTable } from "../cut.js";
import { fixOcrZeros } from "../numbers.js";
import { loadPlanById, loadRegistryById } from "../plan.js";
import { assembleCandidates } from "../bind.js";
import { checkCandidate } from "../check.js";
import { rankPassages, type RankInput } from "../rank.js";
import type { Source } from "../types.js";

const plan = loadPlanById("section-b");
const registry = loadRegistryById("section-b");
const field = (id: string) => plan.fields.find((f) => f.id === id)!;
const source = (id: string): Source => ({
  id,
  url: `https://www.douane.gouv.fr/${id}`,
  title: "Le chiffre du commerce extérieur",
  host: "www.douane.gouv.fr",
  tier: 1,
  format: "pdf",
  exaPublished: null,
  textDate: null,
  pageDate: "2026-02-06",
  pageDateFrom: "text",
  chars: 0,
  readInFull: true,
  convention: "comma-decimal",
  contentSha256: "",
  via: "lap1",
  readMs: 0,
  fetchedAt: "",
});
const inputs = (id: string, text: string): RankInput[] =>
  cutPage(id, text).map((passage) => ({
    passage,
    source: source(id),
    candidates: assembleCandidates(passage, "comma-decimal", registry, { title: "" }),
  }));
const outcome = (fieldId: string, input: RankInput, raw: string) => {
  const c = input.candidates.find((x) => x.raw === raw)!;
  const draft = {
    raw: c.raw,
    value: c.value,
    start: c.start,
    end: c.end,
    qualifier: c.qualifier,
    ambiguousNumber: c.ambiguousNumber,
  };
  return checkCandidate(
    field(fieldId),
    draft,
    c.bind,
    input.passage,
    input.source,
    registry,
    input.passage.text
  );
};

const CUSTOMS =
  "5. CONTRIBUTIONS (*) PAR PRODUIT À L’ÉVOLUTION DES EXPORTATIONS EN 2025\n\n" +
  "Exportations 2023/2022 2024/2023 2025/2024 2025 en Md€ Chimie -5,4% -3,3% -6,8% 48,3 Hydrocarbures -7,2% -38,4% -39,7% 3,8 Parfums, cosmétiques 8,3% 5,3% -0,1% 24,8 Automobiles 16,6% -8,0% -1,8% 51,0 Pharmacie -2,7% 1,3% 8,7% 41,0 Aéronautique 16,3% 3,2% 18,3% 67,9\n";
const DREES =
  "Tableau 3 Répartition des dépenses de médicaments en ambulatoire par financeur en 2024\n\n" +
  "Dépenses (en millions d’euros) Part (en %) Sécurité sociale 26 282 76,1 État 168 0,5 Organismes complémentaires 3 757 10,9 Ménages 4 333 12,5 Ensemble 34 540 100,0 Source > DREES, comptes de la santé.\n";

describe("OCR's letter O for zero", () => {
  it("reads O as 0 inside digit groups, same length", () => {
    const row = "| | 2O19 | | 19 142 | 8 4OO | 3O O91 | 1 9OO | 2 O96 | 199O |";
    expect(fixOcrZeros(row)).toBe("| | 2019 | | 19 142 | 8 400 | 30 091 | 1 900 | 2 096 | 1990 |");
    expect(fixOcrZeros(row)).toHaveLength(row.length);
  });
  it("leaves words alone", () => {
    expect(fixOcrZeros("CO2 emissions, OECD data, O2 sensors, Q1 2O25")).toBe(
      "CO2 emissions, OECD data, O2 sensors, Q1 2025"
    );
  });
  it("a scanned table row gets its year: the first cell with text is the row label", () => {
    const page =
      "CHIFFRE D’AFFAIRES DES MÉDICAMENTS (en M€)\n\n| | Année | | CA France entière |\n| --- | --- | --- | --- |\n| | 2O19 | | 29 920 |\n";
    const row = cutPage("S28", page).find((p) => p.kind === "table_row");
    expect(row).toMatchObject({
      kind: "table_row",
      rowLabel: "2019",
      text: "| | 2019 | | 29 920 |",
    });
  });
});

describe("a table flattened onto one line", () => {
  it("customs: one row per product, the value columns under their own headers", () => {
    const t = parseFlatTable(CUSTOMS.split("\n")[2]!)!;
    expect(t.headers).toEqual([
      "Exportations",
      "2023/2022",
      "2024/2023",
      "2025/2024",
      "2025 en Md€",
    ]);
    expect(t.rows.map((r) => r.label)).toEqual([
      "Chimie",
      "Hydrocarbures",
      "Parfums, cosmétiques",
      "Automobiles",
      "Pharmacie",
      "Aéronautique",
    ]);
    expect(t.rows.find((r) => r.label === "Pharmacie")!.values).toEqual([
      "-2,7%",
      "1,3%",
      "8,7%",
      "41,0",
    ]);
  });
  it("DREES: the header's words stay out of the first label, and '34 540 100,0' is two values", () => {
    const t = parseFlatTable(DREES.split("\n")[2]!)!;
    expect(t.headers).toEqual(["", "Dépenses (en millions d’euros)", "Part (en %)"]);
    expect(t.rows.map((r) => [r.label, ...r.values])).toEqual([
      ["Sécurité sociale", "26 282", "76,1"],
      ["État", "168", "0,5"],
      ["Organismes complémentaires", "3 757", "10,9"],
      ["Ménages", "4 333", "12,5"],
      ["Ensemble", "34 540", "100,0"],
    ]);
    expect(DREES.split("\n")[2]!.slice(t.rows[0]!.at)).toMatch(/^Sécurité sociale 26 282/);
  });
  it("is not prose: a sentence with a few numbers stays a sentence", () => {
    expect(
      parseFlatTable(
        "Les exportations rebondissent en 2025 (+2,5 %), après une année de baisse, et atteignent 614,7 milliards d’euros."
      )
    ).toBeNull();
  });
  it("the caption line above becomes the table's caption", () => {
    const rows = cutPage("S8", DREES).filter((p) => p.kind === "table_row");
    expect(rows).toHaveLength(5);
    expect(rows[3]).toMatchObject({
      rowLabel: "Ménages",
      caption:
        "Tableau 3 Répartition des dépenses de médicaments en ambulatoire par financeur en 2024",
      text: "| Ménages | 4 333 | 12,5 |",
    });
  });
});

describe("the customs Pharmacie row", () => {
  const all = inputs("S15", CUSTOMS);
  const row = (label: string) => all.find((i) => i.passage.rowLabel === label)!;

  it("is accepted for pharma exports 2025; a row naming another product is not", () => {
    expect(outcome("market.trade:exports:2025", row("Pharmacie"), "41,0").outcome).not.toBe(
      "rejected"
    );
    const chimie = outcome("market.trade:exports:2025", row("Chimie"), "48,3");
    expect(chimie.outcome).toBe("rejected");
    expect(chimie.reasons.join(" ")).toMatch(/row label 'Chimie' names a different product/);
  });

  it("ranks first among the product rows (it names the field's own product)", () => {
    const ranked = rankPassages(all, [field("market.trade:exports:2025")], registry, 3);
    expect(ranked[0]!.passage.rowLabel).toBe("Pharmacie");
  });
});
