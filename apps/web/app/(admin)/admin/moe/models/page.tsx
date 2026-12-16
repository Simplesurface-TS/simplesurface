"use client";

/**
 * /admin/moe/models — "Models allowed": the model registry, read only (A4, 28 Oct 2026).
 *
 * The Bench is the only owner of Moe's models (content keys `model:<step>.<tier>`, versioned and published), so this
 * page edits nothing: it lists each registry model, its provider, what it can do, what it is allowed for, and its price
 * per 1M tokens. Reads GET /admin/moe/models.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";

interface ModelRow {
  id: string;
  modelId: string;
  provider: string;
  displayName: string;
  kind: string;
  pricePer1mInputUsd: string;
  pricePer1mOutputUsd: string;
  supportsToolCalling: boolean;
  supportsVision: boolean;
  webGrounded: boolean;
  enabled: boolean;
  /** Offered to Studio agents' model picker. */
  userVisible: boolean;
  /** Provider has a real chat client in this codebase. */
  chatWired: boolean;
  /** The provider's platform API key is configured on the server. */
  keyConfigured: boolean;
}

function fmtPrice(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return "—";
  return `$${n.toFixed(2)}`;
}

/** What the model can do, in words: "text · vision · tools". */
function canDo(m: ModelRow): string {
  return [
    m.kind === "image" ? "images" : "text",
    m.supportsVision ? "vision" : null,
    m.webGrounded ? "web" : null,
    m.supportsToolCalling ? "tools" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What the model is allowed for: off, or on (and offered to Studio agents when shown to them). */
function allowedFor(m: ModelRow): string {
  if (!m.enabled) return "Off";
  return m.userVisible ? "On · Studio agents" : "On";
}

const PROVIDER_TONE: Record<string, string> = {
  anthropic: "bg-orange-100 text-orange-700",
  openai: "bg-green-100 text-green-700",
  gemini: "bg-blue-100 text-blue-700",
  groq: "bg-purple-100 text-purple-700",
  fireworks: "bg-pink-100 text-pink-700",
  perplexity: "bg-teal-100 text-teal-700",
};

export default function AdminMoeModelsPage() {
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [rows, setRows] = useState<ModelRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    apiFetch<{ rows: ModelRow[] }>("/admin/moe/models")
      .then((res) => {
        if (!cancelled) setRows(res.rows);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message ?? "Could not load the models.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [clerkLoaded, isSignedIn]);

  return (
    <div className="p-6">
      <div className="mb-4">
        <h1 className="text-xl font-semibold text-gray-900">Models allowed</h1>
        <p className="mt-1 text-sm text-gray-500">
          Moe&apos;s model picks are made on the{" "}
          <Link href="/admin/moe/bench" className="font-medium text-gray-900 underline">
            Bench
          </Link>
          . Prices are per 1M tokens.
        </p>
      </div>

      {error ? (
        <div className="mb-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      ) : null}

      {loading ? (
        <div className="rounded border border-gray-200 bg-white p-8 text-sm text-gray-500">
          Loading models…
        </div>
      ) : (
        <div className="overflow-hidden rounded border border-gray-200 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs uppercase tracking-wider text-gray-600">
              <tr>
                <th className="px-4 py-2 font-medium">Model</th>
                <th className="px-4 py-2 font-medium">Provider</th>
                <th className="px-4 py-2 font-medium">Can do</th>
                <th className="px-4 py-2 font-medium">Allowed for</th>
                <th className="px-4 py-2 font-medium text-right">In</th>
                <th className="px-4 py-2 font-medium text-right">Out</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-gray-500">
                    No models yet.
                  </td>
                </tr>
              ) : (
                rows.map((m) => (
                  <tr key={m.id} className={m.enabled ? "" : "opacity-50"}>
                    <td className="px-4 py-2">
                      <div className="font-medium text-gray-900">{m.displayName}</div>
                      <div className="font-mono text-[11px] text-gray-400">{m.modelId}</div>
                    </td>
                    <td className="px-4 py-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                          PROVIDER_TONE[m.provider] ?? "bg-gray-100 text-gray-600"
                        }`}
                      >
                        {m.provider}
                      </span>
                      {!(m.chatWired && m.keyConfigured) ? (
                        <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-700">
                          {m.chatWired ? "key missing" : "no client"}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-2 text-[11px] text-gray-500">{canDo(m)}</td>
                    <td className="px-4 py-2 text-gray-700">{allowedFor(m)}</td>
                    <td className="px-4 py-2 text-right text-gray-700">
                      {fmtPrice(m.pricePer1mInputUsd)}
                    </td>
                    <td className="px-4 py-2 text-right text-gray-700">
                      {fmtPrice(m.pricePer1mOutputUsd)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
