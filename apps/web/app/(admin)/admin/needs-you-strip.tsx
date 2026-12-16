/**
 * The "Needs you" strip at the top of /admin (Today): each thing that may need the founder, as a count, one line
 * and a link to where it shows. Nothing to show: "Nothing needs you."
 *
 * `needsYouItems` turns GET /admin/overview's `needsYou` block into the strip's items; only items with a count
 * above zero are kept.
 */
import Link from "next/link";
import { toFiniteNumber } from "@/lib/num";

export interface NeedsYouData {
  failedChats: { errored: number; stopped: number; latestRunId: string | null };
  failedPayments: { count: number };
  failedFileBuilds: { count: number; latestChatId: string | null };
  /** Absent from an API older than the feedback page. */
  newFeedback?: { count: number };
  spendAlerts: { lineUsd: number; day: string; over: Array<{ userId: string; usd: number }> };
}

interface NeedsYouItem {
  key: string;
  count: number;
  line: string;
  href: string;
  linkLabel: string;
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

function windowPhrase(days: number): string {
  return days === 1 ? "today" : `in the last ${days} days`;
}

export function needsYouItems(needs: NeedsYouData, days: number): NeedsYouItem[] {
  const items: NeedsYouItem[] = [];
  const when = windowPhrase(days);

  const { errored, stopped, latestRunId } = needs.failedChats;
  const failedChats = errored + stopped;
  if (failedChats > 0) {
    const parts = [
      errored > 0 ? `${plural(errored, "chat", "chats")} ended in an error` : null,
      stopped > 0 ? `${plural(stopped, "chat was", "chats were")} stopped` : null,
    ].filter(Boolean);
    items.push({
      key: "failed-chats",
      count: failedChats,
      line: `${parts.join(" and ")} ${when}.`,
      href: failedChats === 1 && latestRunId ? `/admin/runs/${latestRunId}` : "/admin/runs",
      linkLabel: failedChats === 1 ? "Open the chat" : "See chats",
    });
  }

  if (needs.failedPayments.count > 0) {
    const n = needs.failedPayments.count;
    items.push({
      key: "failed-payments",
      count: n,
      line: `${plural(n, "payment", "payments")} failed ${when}.`,
      href: "/admin/payments",
      linkLabel: "See payments",
    });
  }

  if (needs.failedFileBuilds.count > 0) {
    const n = needs.failedFileBuilds.count;
    const { latestChatId } = needs.failedFileBuilds;
    items.push({
      key: "failed-file-builds",
      count: n,
      line: `${plural(n, "file", "files")} failed to build ${when}.`,
      // No admin page lists file builds; the chat a build came from shows it.
      href: latestChatId ? `/admin/runs/${latestChatId}` : "/admin/runs",
      linkLabel: n === 1 ? "Open its chat" : "Open the latest chat",
    });
  }

  const newFeedback = needs.newFeedback?.count ?? 0;
  if (newFeedback > 0) {
    items.push({
      key: "new-feedback",
      count: newFeedback,
      line: `${plural(newFeedback, "piece of feedback is", "pieces of feedback are")} waiting for a reply.`,
      href: "/admin/feedback",
      linkLabel: "See feedback",
    });
  }

  const over = needs.spendAlerts.over;
  if (over.length > 0) {
    const line = `$${toFiniteNumber(needs.spendAlerts.lineUsd).toLocaleString()}`;
    items.push({
      key: "spend-alerts",
      count: over.length,
      line: `${plural(over.length, "team account is", "team accounts are")} over ${line} of AI cost today.`,
      href: over.length === 1 ? `/admin/users/${over[0]!.userId}` : "/admin/users",
      linkLabel: over.length === 1 ? "See who" : "See users",
    });
  }

  return items;
}

export function NeedsYouStrip({ items }: { items: ReadonlyArray<NeedsYouItem> }) {
  return (
    <section
      aria-label="Needs you"
      className="rounded-lg border border-gray-200 bg-white shadow-sm"
    >
      <header className="border-b border-gray-100 px-4 py-3">
        <h2 className="text-sm font-semibold text-gray-900">Needs you</h2>
      </header>
      {items.length === 0 ? (
        <p className="px-4 py-4 text-sm text-gray-500">Nothing needs you.</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {items.map((item) => (
            <li key={item.key} className="flex items-center gap-4 px-4 py-3">
              <span className="min-w-[2.5rem] rounded-md bg-red-50 px-2 py-1 text-center text-base font-semibold text-red-700">
                {item.count.toLocaleString()}
              </span>
              <span className="flex-1 text-sm text-gray-800">{item.line}</span>
              <Link
                href={item.href}
                className="whitespace-nowrap text-sm font-medium text-red-700 hover:underline"
              >
                {item.linkLabel}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
