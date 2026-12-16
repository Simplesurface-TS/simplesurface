"use client";

/**
 * /admin/notices (cm-alert) — post, edit and end what people see in the app: product news (the bell) and service
 * problems (one line under the top bar). A serious notice asks "Also email everyone?" in our own dialog, and only a
 * yes there sends email; it goes once per notice.
 *
 * A row's state (Scheduled, Showing, Ended) is the server's word, and a Post, Save or End puts the server's answer in
 * the row straight away: the browser's own clock never decides it (a second behind, it called a just-posted notice
 * "Scheduled" and a just-ended one "Showing" until a reload).
 */

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

interface AdminNotice {
  id: string;
  kind: "news" | "problem";
  title: string;
  body: string;
  audience: string;
  severity: "normal" | "serious";
  startsAt: string;
  endsAt: string | null;
  /** Worked out by the server, by the clock the app's notices use. */
  state: "scheduled" | "showing" | "ended";
  emailedAt: string | null;
  createdAt: string;
  updatedAt: string;
  recipients: number;
}

interface Draft {
  kind: "news" | "problem";
  title: string;
  body: string;
  /** Empty = everyone. */
  email: string;
  serious: boolean;
  /** datetime-local value; empty = until ended. */
  endsAt: string;
}

const EMPTY: Draft = { kind: "news", title: "", body: "", email: "", serious: false, endsAt: "" };

const KIND_LABEL = { news: "News", problem: "Problem" } as const;

const STATE_LABEL = { scheduled: "Scheduled", showing: "Showing", ended: "Ended" } as const;

/** A local datetime-local value from an ISO time. */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function canEmail(n: AdminNotice): boolean {
  return n.severity === "serious" && !n.emailedAt && n.state === "showing";
}

function emailQuestion(n: AdminNotice): string {
  return n.audience === "everyone" ? "Also email everyone?" : `Also email ${n.audience}?`;
}

export default function AdminNoticesPage() {
  const { isLoaded, isSignedIn } = useAuth();
  const [list, setList] = useState<AdminNotice[] | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const [askEmail, setAskEmail] = useState<AdminNotice | null>(null);
  const [askEnd, setAskEnd] = useState<AdminNotice | null>(null);

  /** The server's answer for one notice, in its row (a new one goes first: the list is newest first). */
  const put = useCallback((n: AdminNotice) => {
    setList((cur) =>
      cur?.some((x) => x.id === n.id)
        ? cur.map((x) => (x.id === n.id ? n : x))
        : [n, ...(cur ?? [])]
    );
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await apiFetch<{ notices: AdminNotice[] }>("/admin/notices");
      setList(r.notices);
    } catch {
      setLine("Notices could not be loaded.");
    }
  }, []);

  useEffect(() => {
    if (isLoaded && isSignedIn) void load();
  }, [isLoaded, isSignedIn, load]);

  async function save() {
    if (!draft.title.trim()) return;
    setBusy(true);
    setLine(null);
    const body = {
      kind: draft.kind,
      title: draft.title.trim(),
      body: draft.body.trim(),
      audience: draft.email.trim() || "everyone",
      severity: draft.serious ? "serious" : "normal",
      endsAt: draft.endsAt ? new Date(draft.endsAt).toISOString() : null,
    };
    try {
      const r = await apiFetch<{ notice: AdminNotice }>(
        editing ? `/admin/notices/${editing}` : "/admin/notices",
        { method: editing ? "PATCH" : "POST", body: JSON.stringify(body) }
      );
      setLine(editing ? "Saved." : "Posted.");
      setDraft(EMPTY);
      setEditing(null);
      put(r.notice);
      if (canEmail(r.notice)) setAskEmail(r.notice);
    } catch (err) {
      setLine(
        /unknown_person/.test(String(err))
          ? "No account has that email."
          : "The notice could not be saved. Check the fields and try again."
      );
    } finally {
      setBusy(false);
    }
  }

  async function email(n: AdminNotice) {
    setBusy(true);
    try {
      const r = await apiFetch<{
        recipients: number;
        sent: number;
        failed: number;
        noKey: boolean;
      }>(`/admin/notices/${n.id}/email`, { method: "POST" });
      setLine(
        r.noKey
          ? "Email is not set up here, so nothing was sent."
          : r.failed
            ? `Emailed ${r.sent} of ${r.recipients} people; ${r.failed} could not be sent.`
            : `Emailed ${r.sent} ${r.sent === 1 ? "person" : "people"}.`
      );
      await load();
    } catch {
      setLine("The email could not be sent (it may have gone already, or the notice has ended).");
    } finally {
      setBusy(false);
      setAskEmail(null);
    }
  }

  async function end(n: AdminNotice) {
    setBusy(true);
    try {
      const r = await apiFetch<{ notice: AdminNotice }>(`/admin/notices/${n.id}/end`, {
        method: "POST",
      });
      setLine("Ended.");
      put(r.notice);
    } catch {
      setLine("Could not end it. Try again.");
    } finally {
      setBusy(false);
      setAskEnd(null);
    }
  }

  function edit(n: AdminNotice) {
    setEditing(n.id);
    setDraft({
      kind: n.kind,
      title: n.title,
      body: n.body,
      email: n.audience === "everyone" ? "" : n.audience,
      serious: n.severity === "serious",
      endsAt: toLocalInput(n.endsAt),
    });
  }

  const input = "mt-1 block w-full rounded border border-gray-300 px-2 py-1.5 text-sm font-normal";
  return (
    <div className="p-6">
      <h1 className="text-xl font-semibold">Notices</h1>
      <p className="mt-1 text-sm text-gray-500">
        News shows in everyone&apos;s bell. A problem shows as one line under the top bar until it
        ends. Nothing is emailed unless you say so.
      </p>

      <section
        aria-label={editing ? "Edit notice" : "Post a notice"}
        className="mt-4 max-w-2xl space-y-3 rounded-lg border border-gray-200 bg-white p-4 shadow-sm"
      >
        <h2 className="text-sm font-semibold text-gray-900">
          {editing ? "Edit notice" : "Post a notice"}
        </h2>
        <fieldset className="flex gap-4 text-sm">
          <legend className="sr-only">Kind</legend>
          {(["news", "problem"] as const).map((k) => (
            <label key={k} className="flex items-center gap-1.5">
              <input
                type="radio"
                name="kind"
                checked={draft.kind === k}
                onChange={() => setDraft({ ...draft, kind: k })}
              />
              {k === "news" ? "News (the bell)" : "Problem (the line under the top bar)"}
            </label>
          ))}
        </fieldset>
        <label className="block text-xs font-medium text-gray-700">
          Title
          <input
            value={draft.title}
            maxLength={120}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            className={input}
          />
        </label>
        <label className="block text-xs font-medium text-gray-700">
          Text (short)
          <textarea
            value={draft.body}
            rows={2}
            maxLength={1000}
            onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            className={input}
          />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-xs font-medium text-gray-700">
            For (leave empty for everyone, or one person&apos;s email)
            <input
              type="email"
              value={draft.email}
              onChange={(e) => setDraft({ ...draft, email: e.target.value })}
              placeholder="Everyone"
              className={input}
            />
          </label>
          <label className="block text-xs font-medium text-gray-700">
            Ends (leave empty to end it by hand)
            <input
              type="datetime-local"
              value={draft.endsAt}
              onChange={(e) => setDraft({ ...draft, endsAt: e.target.value })}
              className={input}
            />
          </label>
        </div>
        <label className="flex items-center gap-2 text-sm text-gray-800">
          <input
            type="checkbox"
            checked={draft.serious}
            onChange={(e) => setDraft({ ...draft, serious: e.target.checked })}
          />
          Serious (you will be asked whether to email it too)
        </label>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void save()}
            disabled={busy || !draft.title.trim()}
            className="rounded bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
          >
            {editing ? "Save" : "Post"}
          </button>
          {editing ? (
            <button
              type="button"
              onClick={() => {
                setEditing(null);
                setDraft(EMPTY);
              }}
              className="rounded px-3 py-1.5 text-sm text-gray-700 ring-1 ring-gray-300 hover:bg-gray-50"
            >
              Cancel
            </button>
          ) : null}
        </div>
      </section>

      {line ? (
        <p role="status" className="mt-4 rounded bg-gray-50 px-3 py-2 text-sm text-gray-700">
          {line}
        </p>
      ) : null}

      {list === null ? null : list.length === 0 ? (
        <p className="mt-6 text-sm text-gray-500">No notices yet.</p>
      ) : (
        <ul className="mt-6 space-y-2">
          {list.map((n) => (
            <li
              key={n.id}
              data-testid="admin-notice"
              className="rounded-lg border border-gray-200 bg-white p-3 text-sm shadow-sm"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium text-gray-900">{n.title}</span>
                <span className="text-xs text-gray-500">
                  {KIND_LABEL[n.kind]}
                  {n.severity === "serious" ? " · Serious" : ""} · {STATE_LABEL[n.state]} · for{" "}
                  {n.audience}
                  {n.emailedAt ? ` · emailed ${new Date(n.emailedAt).toLocaleString()}` : ""}
                </span>
              </div>
              {n.body ? <p className="mt-1 text-xs text-gray-700">{n.body}</p> : null}
              <div className="mt-2 flex gap-3 text-xs">
                <button
                  type="button"
                  onClick={() => edit(n)}
                  className="text-red-700 hover:underline"
                >
                  Edit
                </button>
                {n.state !== "ended" ? (
                  <button
                    type="button"
                    onClick={() => setAskEnd(n)}
                    className="text-red-700 hover:underline"
                  >
                    End now
                  </button>
                ) : null}
                {canEmail(n) ? (
                  <button
                    type="button"
                    onClick={() => setAskEmail(n)}
                    className="text-red-700 hover:underline"
                  >
                    Email it
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={askEmail !== null}
        title={askEmail ? emailQuestion(askEmail) : ""}
        description={
          askEmail
            ? `This emails “${askEmail.title}” to ${askEmail.recipients} ${
                askEmail.recipients === 1 ? "person" : "people"
              }. It can be sent once and cannot be taken back.`
            : undefined
        }
        confirmLabel="Send email"
        cancelLabel="Not now"
        destructive={false}
        busy={busy}
        onConfirm={() => askEmail && void email(askEmail)}
        onCancel={() => setAskEmail(null)}
        testId="notice-email-dialog"
      />
      <ConfirmDialog
        open={askEnd !== null}
        title="End this notice?"
        description="It stops showing in the app now."
        confirmLabel="End now"
        busy={busy}
        onConfirm={() => askEnd && void end(askEnd)}
        onCancel={() => setAskEnd(null)}
        testId="notice-end-dialog"
      />
    </div>
  );
}
