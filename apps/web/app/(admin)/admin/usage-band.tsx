/**
 * "How it's used" on /admin (Today): sign-ups, how many of them asked Moe a first question,
 * edited a document and exported a file, files made and money
 * added, for the page's window, each with a small per-day line where there is one. Numbers from GET /admin/overview
 * (`usage`, apps/api/src/routes/admin/overview.ts fetchUsage); "people chatted" is the page's active-people count.
 */
import { toFiniteNumber } from "@/lib/num";
import { DaySpark } from "./day-spark";

export interface UsageData {
  signups: number;
  signupsAsked: number;
  /** Of those sign-ups, how many saved an edit of their own / downloaded a file (optional: an older API has neither). */
  signupsEdited?: number;
  signupsExported?: number;
  filesMade: number;
  filesByFormat: Array<{ format: string; count: number }>;
  topUps: number;
  topUpsUsd: number;
  rupeeTopUps: number;
  usdInrRate: number;
  daily: Array<{ date: string; signups: number; filesMade: number; topUps: number }>;
}

/** What a format is called on the file card (components/moe/files/card-words.ts), as a count. */
const FORMAT_WORDS: Record<string, [string, string]> = {
  pptx: ["deck", "decks"],
  xlsx: ["XLSX sheet", "XLSX sheets"],
  docx: ["DOCX file", "DOCX files"],
  pdf: ["PDF", "PDFs"],
};

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

/** "3 decks · 1 XLSX sheet", most first (the API's order). */
function formatsLine(byFormat: UsageData["filesByFormat"]): string {
  return byFormat
    .map(({ format, count }) => {
      const [one, many] = FORMAT_WORDS[format] ?? [
        `${format.toUpperCase()} file`,
        `${format.toUpperCase()} files`,
      ];
      return plural(count, one, many);
    })
    .join(" · ");
}

function formatUsd(value: number): string {
  return `$${toFiniteNumber(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function UsageCard({
  label,
  value,
  sub,
  spark,
}: {
  label: string;
  value: string;
  sub?: string;
  spark?: { label: string; points: Array<{ date: string; count: number }> };
}) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-wider text-gray-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-gray-900">{value}</div>
      {sub ? <div className="mt-0.5 text-xs text-gray-500">{sub}</div> : null}
      {spark && spark.points.length > 1 ? (
        <DaySpark label={spark.label} points={spark.points} />
      ) : null}
    </div>
  );
}

export function UsageBand({ usage, activeUsers }: { usage: UsageData; activeUsers: number }) {
  const day = (pick: (d: UsageData["daily"][number]) => number) =>
    usage.daily.map((d) => ({ date: d.date, count: pick(d) }));
  const moneySub = [
    `from ${plural(usage.topUps, "top-up", "top-ups")}`,
    usage.rupeeTopUps > 0
      ? `${usage.rupeeTopUps.toLocaleString()} paid in rupees, counted at ${usage.usdInrRate} to the dollar`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <section aria-label="How it's used" className="space-y-3">
      <h2 className="text-sm font-semibold text-gray-900">How it&apos;s used</h2>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        <UsageCard
          label="Sign-ups"
          value={usage.signups.toLocaleString()}
          sub="new accounts"
          spark={{ label: "Sign-ups", points: day((d) => d.signups) }}
        />
        <UsageCard
          label="Asked a first question"
          value={usage.signupsAsked.toLocaleString()}
          sub={`of ${usage.signups.toLocaleString()} sign-ups · ${plural(activeUsers, "person", "people")} chatted in all`}
        />
        <UsageCard
          label="Edited a document"
          value={(usage.signupsEdited ?? 0).toLocaleString()}
          sub={`of ${usage.signups.toLocaleString()} sign-ups`}
        />
        <UsageCard
          label="Exported a file"
          value={(usage.signupsExported ?? 0).toLocaleString()}
          sub={`of ${usage.signups.toLocaleString()} sign-ups`}
        />
        <UsageCard
          label="Files made"
          value={usage.filesMade.toLocaleString()}
          sub={usage.filesMade > 0 ? formatsLine(usage.filesByFormat) : undefined}
          spark={{ label: "Files made", points: day((d) => d.filesMade) }}
        />
        <UsageCard
          label="Money added"
          value={formatUsd(usage.topUpsUsd)}
          sub={moneySub}
          spark={{ label: "Top-ups", points: day((d) => d.topUps) }}
        />
      </div>
      <p className="text-xs text-gray-500">Everyone is counted, our own accounts included.</p>
    </section>
  );
}
