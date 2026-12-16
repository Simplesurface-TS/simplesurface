// Series choice (CEO ruling 2026-09-25): the best group wins, then one source per series among
// the pages the model already picked for it.
import { describe, expect, it } from "vitest";
import {
  chooseSeriesValues,
  seriesKey,
  seriesOf,
  type AcceptedRef,
  type SeriesMember,
} from "../series.js";
import { loadPlanById } from "../plan.js";
import type { SourceGroup } from "../sources.js";

const KEN = "https://www.kenresearch.com/industry-reports/global-packaging-paper-market";
const IRB = "https://www.industryresearch.biz/market-reports/containerboard-market-100550";
const STATISTA = "https://www.statista.com/statistics/1090439/global-containerboard-demand/";
const LNG = "https://www.tradingpedia.com/lng-outlook";

const ref = (candidateId: string, source: string, group: SourceGroup): AcceptedRef => ({
  candidateId,
  source,
  group,
});
const member = (
  fieldId: string,
  settled: AcceptedRef | null,
  accepted: AcceptedRef[]
): SeriesMember => ({
  fieldId,
  settled,
  accepted: settled && !accepted.includes(settled) ? [settled, ...accepted] : accepted,
});
const moved = (members: SeriesMember[]) =>
  Object.fromEntries(
    chooseSeriesValues(members).map((m) => [m.fieldId, `${m.to.candidateId} (${m.rule})`])
  );

describe("seriesKey / seriesOf: fields that differ only in period", () => {
  it("makes section A's demand 2021-2027 one series, forecast years included, and keeps other fields apart", () => {
    const series = seriesOf(loadPlanById("section-a").fields).map((s) => s.map((f) => f.id));
    expect(series).toContainEqual(
      ["2021", "2022", "2023", "2024", "2025", "2026", "2027"].map(
        (y) => `market.demand:demand:${y}`
      )
    );
    expect(series).toContainEqual(
      ["Q2 2025", "Q3 2025", "Q4 2025", "Q1 2026", "Q2 2026", "Q3 2026"].map(
        (q) => `market.energy:gas:${q}`
      )
    );
    expect(series).toContainEqual(["market.cost_structure:fibre:europe"]); // another region is another series
    expect(series).toContainEqual(["market.trade:eu_asia:volume"]); // a level and its change are two series
    expect(series.flat()).toHaveLength(45);
  });

  it("joins section B's retail changes 2021-2025 but not the 2025 retail level, and pairs a share across two targets", () => {
    const plan = loadPlanById("section-b");
    const byId = new Map(plan.fields.map((f) => [f.id, f]));
    const key = (id: string) => seriesKey(byId.get(id)!);
    expect(key("market.segments:retail:change_2021")).toBe(
      key("market.segments:retail:change_2025")
    );
    expect(key("market.segments:retail:change_2025")).not.toBe(
      key("market.segments:retail:sales_2025")
    );
    expect(key("market.financing:social_security:2024")).toBe(
      key("market.financing:social_security:2023")
    ); // T4 and T5
    expect(key("market.financing:social_security:2024")).not.toBe(
      key("market.financing:households:2024")
    );
  });
});

describe("chooseSeriesValues", () => {
  // The 2026-09-25 run's demand series as delivered, with the candidates the checks accepted in
  // the passages the pointer was shown (Ken's table rows cover every year).
  const demand = (): SeriesMember[] => [
    member("2021", ref("S8-p12#n3", KEN, "seller"), []),
    member("2022", ref("S8-p13#n3", KEN, "seller"), []),
    member("2023", ref("S7-p3#n1", IRB, "seller"), [
      ref("S7-p4#n11", IRB, "seller"),
      ref("S8-p14#n3", KEN, "seller"),
    ]),
    member("2024", ref("S21-p1#n2", STATISTA, "trusted"), [ref("S8-p15#n3", KEN, "seller")]),
    member("2025", ref("S8-p16#n3", KEN, "seller"), []),
    member("2026", ref("S8-p17#n3", KEN, "seller"), []),
    member("2027", ref("S8-p18#n3", KEN, "seller"), []),
  ];

  it("reads the 2026-09-25 demand series from Ken's table, except 2024, which keeps Statista's better group", () => {
    expect(moved(demand())).toEqual({ "2023": "S8-p14#n3 (series)" });
    const [move] = chooseSeriesValues(demand());
    expect(move!.from).toEqual(ref("S7-p3#n1", IRB, "seller"));
  });

  it("moves a field to a better group's accepted candidate on a page the model picked for the series", () => {
    const members = [
      member("2021", ref("O-p1#n1", "https://ec.europa.eu/eurostat/x", "official"), []),
      member("2022", ref("K-p2#n1", KEN, "seller"), [
        ref("O-p2#n1", "https://ec.europa.eu/eurostat/x", "official"),
      ]),
    ];
    expect(moved(members)).toEqual({ "2022": "O-p2#n1 (group)" });
  });

  it("never moves to a page no pick in the series came from, however good its group (the LNG-supply row)", () => {
    const members = [
      member("2025", ref("S8-p16#n3", KEN, "seller"), [ref("S85-p8#n1", LNG, "unknown")]),
      member("2026", ref("S8-p17#n3", KEN, "seller"), [ref("S85-p9#n1", LNG, "unknown")]),
    ];
    expect(chooseSeriesValues(members)).toEqual([]);
  });

  it("needs the series source to cover at least half the settled fields", () => {
    const page = (x: string) => `https://${x}.example/1`;
    const u = (id: string, x: string) => ref(id, page(x), "unknown");
    // a covers fields 1 and 2 of 4 settled -- exactly half -- so field 2 moves to a's value.
    const half = [
      member("1", u("a#1", "a"), []),
      member("2", u("b#2", "b"), [u("a#2", "a")]),
      member("3", u("c#3", "c"), []),
      member("4", u("d#4", "d"), []),
    ];
    expect(moved(half)).toEqual({ "2": "a#2 (series)" });
    // Without a's value for field 2, no page covers two fields: nothing moves.
    const none = [
      member("1", u("a#1", "a"), []),
      member("2", u("b#2", "b"), []),
      member("3", u("c#3", "c"), []),
      member("4", u("d#4", "d"), []),
    ];
    expect(moved(none)).toEqual({});
  });

  it("tries the best group first, and a lower group's source never takes a field from a better one", () => {
    const t = "https://www.statista.com/s";
    const members = [
      member("1", ref("T#1", t, "trusted"), [ref("K#1", KEN, "seller")]),
      member("2", ref("K#2", KEN, "seller"), [ref("T#2", t, "trusted")]),
      member("3", ref("I#3", IRB, "seller"), [ref("K#3", KEN, "seller")]),
      member("4", ref("K#4", KEN, "seller"), []),
    ];
    // Statista covers 2 of 4 (half): it is the series source, and field 2 moves to it (a better
    // group). Fields 3 and 4 have no Statista value and keep their sellers' -- a trusted source
    // anchoring the series does not also make the sellers consistent with each other.
    expect(moved(members)).toEqual({ "2": "T#2 (group)" });
    // With Statista covering only 1 of 4, Ken (4 of 4) is the series source: 3 moves to Ken, 1 keeps Statista.
    const fewer = [
      member("1", ref("T#1", t, "trusted"), [ref("K#1", KEN, "seller")]),
      ...members.slice(2),
      member("2", ref("K#2", KEN, "seller"), []),
    ];
    expect(moved(fewer)).toEqual({ "3": "K#3 (series)" });
  });

  it("breaks a tie in coverage by the values a page already holds, then by first seen", () => {
    const a = "https://a.example/1";
    const b = "https://b.example/1";
    const heldMore = [
      member("1", ref("A#1", a, "unknown"), [ref("B#1", b, "unknown")]),
      member("2", ref("B#2", b, "unknown"), [ref("A#2", a, "unknown")]),
      member("3", ref("B#3", b, "unknown"), [ref("A#3", a, "unknown")]),
    ];
    expect(moved(heldMore)).toEqual({ "1": "B#1 (series)" });
    const even = [
      member("1", ref("A#1", a, "unknown"), [ref("B#1", b, "unknown")]),
      member("2", ref("B#2", b, "unknown"), [ref("A#2", a, "unknown")]),
    ];
    expect(moved(even)).toEqual({ "2": "A#2 (series)" });
  });

  it("leaves unsettled fields alone: the rules choose among values, they never fill a gap", () => {
    const members = [
      member("2021", ref("S8-p12#n3", KEN, "seller"), []),
      member("2022", null, [ref("S8-p13#n3", KEN, "seller")]),
    ];
    expect(chooseSeriesValues(members)).toEqual([]);
  });

  it("changes nothing for a series of one, or one already read from one page", () => {
    expect(
      chooseSeriesValues([member("x", ref("A#1", KEN, "seller"), [ref("A#2", KEN, "seller")])])
    ).toEqual([]);
    expect(chooseSeriesValues(demand().filter((m) => m.settled!.source === KEN))).toEqual([]);
    expect(chooseSeriesValues([])).toEqual([]);
  });
});
