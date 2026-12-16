import { FredClient } from "../fred/client.js";
import { auditGeoTableCandidates, fetchLiveGeoTags } from "../fred/geo-table-validation.js";
import { matchGeoCandidates } from "../fred/geography.js";
import { WbClient } from "../wb/client.js";

/**
 * Report-only tool (Gate 3 review, 2026-08-21: "stop curating the table by
 * hand — generate it"). Matches FRED's live geo-tag vocabulary against World
 * Bank's own country names, live-checks every candidate the same way the
 * checked-in table is checked, and prints a ready-to-paste block for the
 * clean ones plus a review list for everything else. Never writes to
 * geography.ts itself — incorporating the output is a deliberate, reviewed
 * edit, same posture as any other table change (class doc point 1).
 */
async function main() {
  const apiKey = process.env.FRED_API_KEY;
  if (!apiKey) {
    throw new Error("FRED_API_KEY is not set (Secret Manager, or your local .env for a dry run)");
  }
  const fred = new FredClient({ apiKey, concurrency: 10 });
  const wb = new WbClient();

  const wbCountries = await wb.fetchCountries();
  const realCountries = wbCountries.filter((c) => c.region.id !== "NA");

  // Targeted per-country lookups, not a full vocabulary walk — the walk is
  // reproducibly lossy over FRED's own pagination (Gate 3 review,
  // 2026-08-21; see fetchLiveGeoTags's doc comment).
  const liveGeoTags = await fetchLiveGeoTags(
    fred,
    realCountries.map((c) => c.name.toLowerCase())
  );

  const candidates = matchGeoCandidates(
    realCountries.map((c) => ({ iso3: c.id, name: c.name })),
    liveGeoTags
  );
  console.log(
    `${realCountries.length} WB countries, ${liveGeoTags.length} live FRED geo tags, ` +
      `${candidates.length} new name-matched candidates to check`
  );

  const results = await auditGeoTableCandidates(fred, candidates);
  const autoApproved = results.filter((r) => r.status === "auto-approved");
  const needsReview = results.filter((r) => r.status === "needs-review");

  console.log(`\n// ${autoApproved.length} auto-approved — paste into FRED_GEO_TAG_TO_ISO3:`);
  for (const r of autoApproved.sort((a, b) => a.tag.localeCompare(b.tag))) {
    const note = r.reason
      ? ` // ${r.reason}`
      : ` // verified live, ${r.confirmed}/${r.sampled} id-matched`;
    console.log(`  "${r.tag}": "${r.iso3}",${note}`);
  }

  console.log(`\n${needsReview.length} need hand review:`);
  for (const r of needsReview.sort((a, b) => a.tag.localeCompare(b.tag))) {
    console.log(`  ${r.tag} (${r.countryName}, expected ${r.iso3}): ${r.reason}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
