import type { FredTagRow } from "./types.js";

/**
 * FRED series carry no geography column (types.ts) — country lives only in
 * freeform lowercase tags, and mapping those to ISO3 is what lets a FRED row
 * bind `indicators.dimensions.iso3` the same way a World Bank row's PK does
 * (Gate 1 review, required change 2). Getting this wrong is a silent
 * ranking bug, not a missing-data one: an unbound or wrongly-bound FRED row
 * sorts into the wrong place for every country-scoped search, with nothing
 * to flag it.
 *
 * Design, per Gate 1/2 review (2026-08-21):
 *
 * 1. This table is EXPLICIT and CHECKED IN, not fuzzy-matched at sync time.
 *    Every key here is a FRED tag string, spot-verified live against
 *    https://fred.stlouisfed.org/tags/series?t=<tag> during Gate 2 — a page
 *    titled e.g. "India - Economic Data Series" confirms the exact string;
 *    a fallback to the untitled all-series page means the string is not a
 *    real tag. That live check covered ~15 representative entries (major
 *    economies + the specific collision cases below), not all ~190 — the
 *    rest follow the same confirmed convention (plain lowercase common
 *    English name) but are UNVERIFIED individually.
 *
 * 2. `resolveGeography` cross-validates every table entry against the live
 *    `/fred/tags?tag_group_id=geo` vocabulary (fetched once per sync run,
 *    not per series) before trusting it — an entry whose key does not
 *    appear in that live list is dropped for that run, not silently kept.
 *    This is exact-string validation, not fuzzy matching: it can only
 *    remove a table entry that turned out to be wrong, never add a guessed
 *    one. `syncFredCatalog`'s result reports which table entries were
 *    dropped this way, so a wrong entry here surfaces on the very first
 *    real run instead of silently mis-binding geography forever.
 *
 * 3. `t=georgia` was FIRST believed to be an unambiguous country tag — a
 *    Gate 2 review pass (2026-08-21) corrected this. FRED has a SECOND geo
 *    tag group, `geot` (geography TYPE — "nation"/"state"/...), invisible
 *    from the public website's `t=` search but visible via
 *    `/fred/series/tags`. The website's `t=georgia` search matches BOTH the
 *    real country tag `"georgia"` AND the actual US-state tag `"ga"` (the
 *    website's fuzzy search surfaced the country's page; it did not prove
 *    the state uses a different tag string — checking `/fred/tags?tag_group_id=geo&search_text=georgia`
 *    directly shows `ga` alone carries 21,352 series, and `tag_names=georgia`
 *    itself returns BOTH `GAMFG` "...in Georgia" (the US state) and
 *    `FPCPITOTLZGGEO`/`SIPOVGINIGEO` (the country) — one tag, two referents.
 *    `georgia` is therefore NOT in this table; nothing here maps it. It is
 *    caught in practice by the `tag_names: nation` filter `syncFredCatalog`
 *    applies before ever reaching this map (a `geot=state` series like
 *    `GAMFG` is excluded at the release-series-fetch level, before tags are
 *    even fetched) — that filter is the actual fix; this table simply
 *    never asserts an opinion the corpus scope has already ruled out.
 *
 *    `korea` (verified live via `/fred/tags/series?tag_names=korea`, 2,866
 *    series, no `south korea` tag exists) really is unambiguous — only
 *    `korea` (South) and the separately-tagged `north korea` (54 series)
 *    match. That entry stands.
 *
 * 4. `congo` is not an ambiguous name — it is a SUPERSET covering both
 *    Congos (`tag_names=congo` returns `FPCPITOTLZGCOG`, Republic of the
 *    Congo, AND `CODFCBODCKNUM`, DR Congo). Mapping it to either ISO3 would
 *    mis-stamp the other country's series, so `congo` is listed in
 *    `FRED_NEVER_MAP_GEO_TAGS` below rather than the main table — an
 *    explicit "known, deliberately unmapped" entry, not a silent gap.
 *    `dr congo` (verified live, DR Congo only) is mapped normally.
 *
 * 5. A series carrying tags for MORE than one distinct mapped country
 *    (e.g. a bilateral series like "US Imports from India", which the
 *    live `india` tag page shows co-occurring with `usa` on ~42 series) is
 *    NOT resolved to either one — `resolveGeography` returns no binding
 *    rather than picking arbitrarily. Same "gap stays a gap" principle as
 *    `parseObservationValue` and `normalizeFrequency`. The ONE exception is
 *    `FRED_TERRITORY_SOVEREIGN_ISO3` below: a resolved pair that is a
 *    verified territory/sovereign relation (Puerto Rico+USA, Hong
 *    Kong+China, ...) is not ambiguity, it is one place with two
 *    geographies on it, and resolves to the territory. This was found
 *    incomplete on the first Gate 2 review pass — adding "puerto rico" to
 *    the table alone turned PRLF's wrong binding (USA) into no binding,
 *    which reads as fixed but is a different wrong answer, not a right one.
 *
 * 6. Every entry below is additionally checked by `validateGeoTableAgainstIso3Suffixes`
 *    (geo-table-validation.ts) against real FRED data: many series ids carry
 *    their country's ISO3 as a prefix or suffix (`FPCPITOTLZGGEO`,
 *    `CODFCBODCKNUM`) — not universal (a couple of id conventions produce
 *    coincidental false positives, excluded by name there; Penn World Table
 *    ids carry no signal at all), but consistent enough to catch a superset
 *    or mis-mapping automatically. This is exactly what caught `vietnam`
 *    being the wrong tag string (the real one is `viet nam`) on the first
 *    live run — a mistake the website spot-check had no way to surface.
 */
export const FRED_GEO_TAG_TO_ISO3: Readonly<Record<string, string>> = {
  usa: "USA", // NOT "united states of america" — verified live; the display
  // label and the tag string differ for this one entry specifically.
  india: "IND", // verified live
  china: "CHN", // verified live
  japan: "JPN",
  "united kingdom": "GBR", // verified live
  germany: "DEU",
  france: "FRA",
  italy: "ITA",
  canada: "CAN",
  // "south korea" is NOT a real tag (verified live — falls back to the
  // untitled all-series page). Bare "korea" is South Korea in FRED's own
  // vocabulary, confirmed live; North Korea is the separately-tagged
  // "north korea", also confirmed live.
  korea: "KOR",
  "north korea": "PRK",
  // "georgia" is deliberately absent — see class doc point 3. The country
  // shares the tag with the US state; do not add it back without a real
  // per-series geot=nation check, not a website search.
  russia: "RUS", // verified live
  brazil: "BRA",
  mexico: "MEX",
  australia: "AUS",
  spain: "ESP",
  indonesia: "IDN",
  netherlands: "NLD",
  "saudi arabia": "SAU",
  turkey: "TUR",
  switzerland: "CHE",
  poland: "POL",
  sweden: "SWE",
  belgium: "BEL",
  ireland: "IRL",
  norway: "NOR",
  austria: "AUT",
  "south africa": "ZAF", // verified live
  denmark: "DNK",
  singapore: "SGP",
  malaysia: "MYS",
  philippines: "PHL",
  thailand: "THA",
  "viet nam": "VNM", // NOT "vietnam" — caught by validateGeoTableAgainstIso3Suffixes live, not the website spot-check; "vietnam" is not a real tag
  bangladesh: "BGD",
  pakistan: "PAK",
  "sri lanka": "LKA",
  nepal: "NPL",
  egypt: "EGY",
  nigeria: "NGA",
  kenya: "KEN",
  israel: "ISR",
  "united arab emirates": "ARE",
  qatar: "QAT",
  kuwait: "KWT",
  "new zealand": "NZL",
  argentina: "ARG",
  chile: "CHL",
  colombia: "COL",
  peru: "PER",
  "czech republic": "CZE",
  hungary: "HUN",
  portugal: "PRT",
  greece: "GRC",
  finland: "FIN",
  ukraine: "UKR",
  romania: "ROU",
  iceland: "ISL",
  luxembourg: "LUX",
  "hong kong": "HKG",
  taiwan: "TWN",
  "dr congo": "COD", // verified live: DR Congo only, no Republic-of-Congo bleed
  // US territories — a THIRD class of geography error, found live mid-walk
  // (2026-08-21): PRLF/PRUR (Puerto Rico labor force/unemployment) carry
  // BOTH "puerto rico" and "usa" tags, and with "puerto rico" absent from
  // this table, resolveGeography saw only one recognised match and silently
  // bound them to USA instead of Puerto Rico's own ISO3 — not a table
  // mis-mapping like georgia/congo, but a table OMISSION with the same
  // corrupting effect. Adding these three (verified live: distinct real
  // tags, 962/24/16 series respectively) makes the co-occurring "usa" tag
  // register as a SECOND match, so the existing two-distinct-countries rule
  // now correctly resolves these to no binding instead of a wrong one.
  // "u.s. virgin islands" and "northern mariana islands" were checked too
  // and are NOT real tag strings (confirmed live) — left out rather than
  // guessed at a different spelling.
  "puerto rico": "PRI",
  guam: "GUM",
  "american samoa": "ASM",
  // "macao" (verified live, 2026-08-21: 244 series, distinct from the
  // already-mapped "hong kong") — the second sovereign-containment case
  // below, added alongside it rather than left as an unmapped long-tail
  // entry the review would flag next.
  macao: "MAC",

  // Generated by `src/cli/generate-fred-geo-table.ts` (Gate 3 review,
  // 2026-08-21: "stop curating the table by hand — generate it"), not typed
  // in by hand: every WB country name that exact-string-matches a live FRED
  // geo tag, run through `auditGeoTableCandidates` — the SAME two checks
  // the rest of this table is validated with (cross-type-collision sample,
  // ISO3-suffix sample) — before being trusted. 117 of 123 name-matched
  // candidates cleared both checks; the other 6 are hand-classified
  // immediately below this block, not silently dropped. This is exact
  // string matching against `countries.name` (same source as WB's own
  // sync), never fuzzy — a WB country with no matching FRED tag string
  // stays a real gap, not a guess.
  afghanistan: "AFG",
  albania: "ALB",
  algeria: "DZA",
  andorra: "AND",
  // angola, grenada, lebanon, panama: flagged `needs-review` by the
  // generator's collision check (each has a real, narrow US place sharing
  // the name — Angola, IN; Grenada, MS; Lebanon County, PA; Panama City,
  // FL — found in the bare-tag residue). Cleared by hand (2026-08-21) only
  // after the stronger check the review's own "assert what it resolves to"
  // standard calls for: every one of these US collision series is
  // `geot=msa`/`county` (never `nation`), so the corpus's `tag_names:
  // nation` release-level filter already excludes it before
  // `resolveGeography` ever runs — same actual protection as georgia's.
  // Then, live, ran `resolveGeography` against EVERY real nation-scoped
  // series for all four with these mappings applied: 1,002 series total,
  // zero wrong binds (angola 257/266 correct + 9 correctly null on
  // bilateral trade/exchange-rate co-tags with "usa"; grenada 175/179+4;
  // lebanon 285/294+9; panama 253/263+10) — not just "the wrong answer is
  // gone", the right one confirmed present.
  angola: "AGO",
  "antigua and barbuda": "ATG",
  armenia: "ARM",
  aruba: "ABW",
  azerbaijan: "AZE",
  bahrain: "BHR",
  barbados: "BRB",
  belarus: "BLR",
  belize: "BLZ",
  benin: "BEN",
  bermuda: "BMU",
  bhutan: "BTN",
  bolivia: "BOL",
  "bosnia and herzegovina": "BIH",
  botswana: "BWA",
  bulgaria: "BGR",
  burundi: "BDI",
  cambodia: "KHM",
  cameroon: "CMR",
  "cayman islands": "CYM",
  "central african republic": "CAF",
  chad: "TCD",
  "channel islands": "CHI",
  comoros: "COM",
  "costa rica": "CRI",
  "cote d'ivoire": "CIV",
  croatia: "HRV",
  cuba: "CUB",
  curacao: "CUW",
  cyprus: "CYP",
  djibouti: "DJI",
  dominica: "DMA",
  "dominican republic": "DOM",
  ecuador: "ECU",
  "el salvador": "SLV",
  "equatorial guinea": "GNQ",
  eritrea: "ERI",
  estonia: "EST",
  ethiopia: "ETH",
  "faroe islands": "FRO",
  fiji: "FJI",
  "french polynesia": "PYF",
  gabon: "GAB",
  ghana: "GHA",
  gibraltar: "GIB",
  greenland: "GRL",
  grenada: "GRD", // see the angola/grenada/lebanon/panama note above andorra
  guatemala: "GTM",
  guinea: "GIN",
  "guinea-bissau": "GNB",
  guyana: "GUY",
  haiti: "HTI",
  honduras: "HND",
  iraq: "IRQ",
  jamaica: "JAM",
  jordan: "JOR",
  kazakhstan: "KAZ",
  kiribati: "KIR",
  kosovo: "XKX",
  latvia: "LVA",
  lebanon: "LBN", // see the angola/grenada/lebanon/panama note above andorra
  lesotho: "LSO",
  liberia: "LBR",
  libya: "LBY",
  liechtenstein: "LIE",
  lithuania: "LTU",
  madagascar: "MDG",
  malawi: "MWI",
  maldives: "MDV",
  mali: "MLI",
  malta: "MLT",
  "marshall islands": "MHL",
  mauritania: "MRT",
  mauritius: "MUS",
  moldova: "MDA",
  monaco: "MCO",
  mongolia: "MNG",
  montenegro: "MNE",
  morocco: "MAR",
  mozambique: "MOZ",
  myanmar: "MMR",
  namibia: "NAM",
  "new caledonia": "NCL",
  nicaragua: "NIC",
  niger: "NER",
  oman: "OMN",
  palau: "PLW",
  panama: "PAN", // see the angola/grenada/lebanon/panama note above andorra
  "papua new guinea": "PNG",
  paraguay: "PRY",
  rwanda: "RWA",
  samoa: "WSM",
  "sao tome and principe": "STP",
  senegal: "SEN",
  serbia: "SRB",
  seychelles: "SYC",
  "sierra leone": "SLE",
  slovenia: "SVN",
  "solomon islands": "SLB",
  "south sudan": "SSD",
  "st. lucia": "LCA",
  sudan: "SDN",
  suriname: "SUR",
  tajikistan: "TJK",
  tanzania: "TZA",
  togo: "TGO",
  tonga: "TON",
  tunisia: "TUN",
  turkmenistan: "TKM",
  "turks and caicos islands": "TCA",
  tuvalu: "TUV",
  uganda: "UGA",
  uruguay: "URY",
  uzbekistan: "UZB",
  vanuatu: "VUT",
  zambia: "ZMB",
  zimbabwe: "ZWE",
  // These 2 were flagged `needs-review` by the FIRST run of the generator's
  // collision check, then cleared by hand after live investigation
  // (2026-08-21) found the flag itself was a false positive: `SKNPPPSH`/
  // `TTOPPPSH` are Penn World Table multi-country PPP-share series
  // (`geot=transnational`, co-tagged with the aggregate "world" tag, not a
  // competing place) — the SAME "Penn World Table ids carry no id signal"
  // convention already documented in geo-table-validation.ts. Fixed at the
  // source: the collision detector now excludes "world" from its
  // co-occurrence check, so a later re-run auto-approves these directly.
  "st. kitts and nevis": "KNA",
  "trinidad and tobago": "TTO",
};

/**
 * Territory -> sovereign, in ISO3 space, for the SPECIFIC pairs where a
 * FRED series' tag set co-occurs the two geographies of one place, not two
 * different places (Gate 2 review follow-up, 2026-08-21: the Puerto Rico
 * fix was incomplete on its first pass — adding "puerto rico" to the main
 * table turned PRLF's wrong binding, USA, into no binding at all, which
 * looks like it fixed the bug but just traded one wrong answer for a
 * missing one). `resolveGeography`'s plain ambiguity rule cannot tell this
 * apart from a genuinely bilateral series ("US Imports from India" carries
 * "india" and "usa" and belongs to neither) from the tag data alone — both
 * shapes look like "exactly two distinct countries resolved". This map is
 * the one place that distinction is recorded, and only for pairs confirmed
 * live to be territory-of-sovereign, not merely co-occurring:
 *
 *   PRI+USA: 292 of "puerto rico"'s ~906 series also carry "usa"
 *   GUM+USA, ASM+USA: same shape (US territories)
 *   HKG+CHN: 28 of "hong kong"'s series also carry "china"
 *   MAC+CHN: 34 of "macao"'s series also carry "china"
 *
 * A pair NOT listed here (india+usa, or any other two-country resolution)
 * still falls through to no binding — the safe default for both a real
 * bilateral series and any containment relation not yet verified live.
 */
export const FRED_TERRITORY_SOVEREIGN_ISO3: Readonly<Record<string, string>> = {
  PRI: "USA",
  GUM: "USA",
  ASM: "USA",
  HKG: "CHN",
  MAC: "CHN",
};

/**
 * FRED tags KNOWN to be geography tags that must NEVER be mapped, with why
 * — distinct from simply not being in the table (an unrecognised tag), this
 * is a tag that WAS considered and rejected. The module-init check just
 * below asserts this list and `FRED_GEO_TAG_TO_ISO3` never share a key, so a
 * future edit can't accidentally reintroduce one without deleting this list
 * first. `auditNeverMapGeoTags` (geo-table-validation.ts) separately checks
 * that real FRED data backs each entry's stated reason.
 */
export const FRED_NEVER_MAP_GEO_TAGS: Readonly<Record<string, string>> = {
  congo:
    "superset of Republic of the Congo (COG) and DR Congo (COD) — verified live via tag_names=congo returning both",
  georgia: "shared with the US state — see FRED_GEO_TAG_TO_ISO3's class doc point 3",
};

// Fires at import time, in every context (a live sync, a unit test, a
// typecheck run's module graph) — a future edit that adds a mapped entry
// for something also listed as never-map is a contradiction, not a value
// worth silently picking one side of.
for (const tag of Object.keys(FRED_NEVER_MAP_GEO_TAGS)) {
  if (tag in FRED_GEO_TAG_TO_ISO3) {
    throw new Error(
      `geography.ts: "${tag}" is in both FRED_GEO_TAG_TO_ISO3 and FRED_NEVER_MAP_GEO_TAGS — contradiction`
    );
  }
}

/**
 * Builds the effective tag->iso3 map for one sync run: every table entry
 * whose key is confirmed present in `liveGeoTags` (see class doc point 2).
 * Call once per sync, not per series.
 */
export function buildValidatedGeoMap(liveGeoTags: readonly FredTagRow[]): {
  map: ReadonlyMap<string, string>;
  droppedEntries: string[];
} {
  const liveNames = new Set(liveGeoTags.map((t) => t.name.toLowerCase()));
  const map = new Map<string, string>();
  const droppedEntries: string[] = [];
  for (const [tag, iso3] of Object.entries(FRED_GEO_TAG_TO_ISO3)) {
    if (liveNames.has(tag)) map.set(tag, iso3);
    else droppedEntries.push(tag);
  }
  return { map, droppedEntries };
}

export interface GeoTableCandidate {
  tag: string;
  iso3: string;
  countryName: string;
}

/**
 * Generates candidate table entries by matching FRED's live geo-tag
 * vocabulary against World Bank's country names — the SAME source
 * `countries` is synced from, not a second guess at spelling. Gate 3
 * review, 2026-08-21: the ~65-entry hand-curated table was itself the
 * unmapped-long-tail problem, one bug report at a time (georgia, congo,
 * puerto rico were all found this way). The naming conventions line up
 * well: FRED's "viet nam" tag is exactly WB's "Viet Nam" lowercased.
 *
 * This is exact-string matching after lowercasing ONLY — never fuzzy. A WB
 * country whose FRED tag spells its name differently, or that has no FRED
 * tag at all, is simply not generated; it stays a real gap to fill by hand,
 * same as today, rather than a guessed match (same principle as
 * `buildValidatedGeoMap`, which drops rather than guesses). Already-mapped
 * and deliberately-never-mapped tags are excluded here so a re-run only
 * ever surfaces genuinely new candidates, not the ~65 already-verified
 * entries or georgia/congo again. Every candidate this returns still needs
 * `auditGeoTableCandidates` (geo-table-validation.ts) before it's trusted —
 * name-matching alone would have generated `georgia -> GEO`, the exact
 * mistake this whole mechanism exists to stop repeating.
 */
export function matchGeoCandidates(
  wbCountries: readonly { iso3: string; name: string }[],
  liveGeoTags: readonly { name: string }[]
): GeoTableCandidate[] {
  const liveTagNames = new Set(liveGeoTags.map((t) => t.name.toLowerCase()));
  const candidates: GeoTableCandidate[] = [];
  for (const country of wbCountries) {
    const tag = country.name.toLowerCase();
    if (!liveTagNames.has(tag)) continue;
    if (tag in FRED_GEO_TAG_TO_ISO3) continue;
    if (tag in FRED_NEVER_MAP_GEO_TAGS) continue;
    candidates.push({ tag, iso3: country.iso3, countryName: country.name });
  }
  return candidates;
}

/**
 * Resolves one series' geography from its tags against an already-validated
 * map (see `buildValidatedGeoMap`). Returns null when zero, or more than one
 * unrelated, distinct country is bound — never a guess between them. The one
 * two-country case that DOES resolve is a verified territory/sovereign pair
 * (`FRED_TERRITORY_SOVEREIGN_ISO3`) — that isn't ambiguity, it's one place
 * described by two geographies, and the territory is the more specific,
 * correct answer.
 */
export function resolveGeography(
  tags: readonly FredTagRow[],
  validatedMap: ReadonlyMap<string, string>
): string | null {
  const matches = new Set<string>();
  for (const tag of tags) {
    const iso3 = validatedMap.get(tag.name.toLowerCase());
    if (iso3) matches.add(iso3);
  }
  if (matches.size === 1) return [...matches][0]!;
  if (matches.size === 2) {
    const [a, b] = [...matches] as [string, string];
    if (FRED_TERRITORY_SOVEREIGN_ISO3[a] === b) return a;
    if (FRED_TERRITORY_SOVEREIGN_ISO3[b] === a) return b;
  }
  return null;
}
