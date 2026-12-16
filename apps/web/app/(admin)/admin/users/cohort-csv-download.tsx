"use client";

/**
 * Admin → Users → "Cohort CSV": accounts that joined in a date range, with whether their email is confirmed, where
 * they came from and their first question, edit and export (GET /admin/users/cohort.csv,
 * apps/api/src/lib/admin/cohort-csv.ts). The (admin) layout already gates the page; the API checks again.
 */
import { useState } from "react";
import { API_URL, getActiveClerkToken } from "@/lib/api";

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function CohortCsvDownload() {
  const [from, setFrom] = useState(() => isoDay(Date.now() - 29 * 86_400_000));
  const [to, setTo] = useState(() => isoDay(Date.now()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const token = (await getActiveClerkToken()) ?? "";
      const qs = new URLSearchParams({ from, to }).toString();
      const res = await fetch(`${API_URL}/admin/users/cohort.csv?${qs}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok)
        throw new Error(
          res.status === 400 ? "Pick a range of a year or less." : `HTTP ${res.status}`
        );
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `cohort-${from}-to-${to}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The CSV could not be made.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" aria-label="Cohort CSV">
      <label className="flex items-center gap-1 text-gray-600">
        Joined from
        <input
          type="date"
          value={from}
          max={to}
          onChange={(e) => setFrom(e.target.value)}
          className="rounded border border-gray-300 px-2 py-1"
        />
      </label>
      <label className="flex items-center gap-1 text-gray-600">
        to
        <input
          type="date"
          value={to}
          min={from}
          onChange={(e) => setTo(e.target.value)}
          className="rounded border border-gray-300 px-2 py-1"
        />
      </label>
      <button
        type="button"
        onClick={() => void download()}
        disabled={busy || !from || !to}
        className="rounded border border-gray-300 bg-white px-3 py-1 font-medium hover:bg-gray-50 disabled:opacity-50"
      >
        {busy ? "Making CSV…" : "Cohort CSV"}
      </button>
      {error ? <span className="text-red-700">{error}</span> : null}
    </div>
  );
}
