"use client";

/**
 * /admin/feedback (cm-fb) — what people told us from inside the app, newest first. Each item: who, the workspace, the
 * page they were on, their words, the answer it is about (that answer's text only: the rest of a customer's chat
 * stays private, so there is no link to the whole chat), the picture, and Reply. A reply is saved, shown in the
 * person's bell and emailed to them.
 *
 * Where it came from is said by what was attached: an answer ("Something wrong?" under it) shows that answer; anything
 * else was sent with "Send feedback", in the workspace and on the page named, with the chat that was open if there was
 * one. The reply's line says "by email" only when the mail service took the email.
 */

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { API_URL, apiFetch } from "@/lib/api";
import { fetchAuthedImageUrl } from "@/lib/use-authed-image-url";

type Status = "new" | "replied" | "closed";
type Filter = Status | "all";

interface FeedbackItem {
  id: string;
  createdAt: string;
  status: Status;
  text: string;
  pagePath: string | null;
  user: { id: string; email: string; name: string | null };
  workspace: { id: string; name: string } | null;
  threadId: string | null;
  messageId: string | null;
  answerText: string | null;
  hasPicture: boolean;
  replyText: string | null;
  repliedAt: string | null;
}

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: "new", label: "New" },
  { key: "replied", label: "Replied" },
  { key: "closed", label: "Closed" },
  { key: "all", label: "All" },
];

const STATUS_LABEL: Record<Status, string> = { new: "New", replied: "Replied", closed: "Closed" };

function mailLine(r: { mailed: boolean; reason?: string }): string {
  // "by email" only on the server's word that the mail service took it (sendMail answered sent).
  if (r.mailed === true) return "Sent. They will see it in the app and by email.";
  if (r.reason === "no_key")
    return "Saved and shown in the app. Email is not set up here, so no email went.";
  if (r.reason === "no_account") return "Saved. Their account is gone, so no email went.";
  return "Saved and shown in the app, but the email could not be sent.";
}

/** Where a piece of feedback came from, in plain words: what was attached, the workspace and the page. */
function originLine(item: FeedbackItem): string {
  const where = [
    item.workspace ? `in ${item.workspace.name}` : null,
    item.pagePath ? `on ${item.pagePath}` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const at = where ? ` ${where}` : "";
  if (item.messageId) return `About one answer${at}.`;
  if (item.threadId) return `Sent with “Send feedback”${at}, with the chat that was open.`;
  return `Sent with “Send feedback”${at}. No chat or answer went with it.`;
}

function Picture({ id }: { id: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let made: string | null = null;
    fetchAuthedImageUrl(`${API_URL}/admin/feedback/${id}/picture`, controller.signal)
      .then((u) => {
        made = u;
        setUrl(u);
      })
      .catch(() => setFailed(true));
    return () => {
      controller.abort();
      if (made) URL.revokeObjectURL(made);
    };
  }, [id]);
  if (failed) return <p className="text-xs text-gray-500">The picture could not be loaded.</p>;
  if (!url) return <p className="text-xs text-gray-400">Loading the picture…</p>;
  return (
    <a href={url} target="_blank" rel="noreferrer" title="Open full size">
      {/* eslint-disable-next-line @next/next/no-img-element -- an authed blob URL */}
      <img
        src={url}
        alt="Sent with the feedback"
        className="max-h-56 rounded border border-gray-200"
      />
    </a>
  );
}

function FeedbackCard({
  item,
  onChanged,
}: {
  item: FeedbackItem;
  /** Reloads the list; `line` says what happened (the item may leave the list it was in). */
  onChanged: (line: string) => void;
}) {
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);

  async function sendReply() {
    if (!reply.trim()) return;
    setBusy(true);
    setLine(null);
    try {
      const r = await apiFetch<{ mailed: boolean; reason?: string }>(
        `/admin/feedback/${item.id}/reply`,
        { method: "POST", body: JSON.stringify({ text: reply.trim() }) }
      );
      setReply("");
      onChanged(mailLine(r));
    } catch {
      setLine("The reply could not be saved. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function close() {
    setBusy(true);
    try {
      await apiFetch(`/admin/feedback/${item.id}/close`, { method: "POST" });
      onChanged("Closed.");
    } catch {
      setLine("Could not close it. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li
      className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm"
      data-testid="feedback-item"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-gray-500">
        <span>
          <strong className="text-gray-900">{item.user.name || item.user.email}</strong>
          {item.user.name ? ` · ${item.user.email}` : null}
        </span>
        <span>
          {new Date(item.createdAt).toLocaleString()} ·{" "}
          <span className="font-medium text-gray-700">{STATUS_LABEL[item.status]}</span>
        </span>
      </div>
      <p className="mt-2 whitespace-pre-line text-sm text-gray-900">{item.text}</p>
      <p data-testid="feedback-origin" className="mt-1 text-xs text-gray-500">
        {originLine(item)}
      </p>

      {item.messageId ? (
        <figure className="mt-3 rounded border-l-4 border-amber-300 bg-amber-50 px-3 py-2">
          <figcaption className="text-xs font-medium text-amber-800">
            The answer it is about
          </figcaption>
          <p className="mt-1 max-h-48 overflow-y-auto whitespace-pre-line text-xs text-gray-800">
            {item.answerText ?? "That answer is no longer there."}
          </p>
        </figure>
      ) : null}

      {item.hasPicture ? (
        <div className="mt-3">
          <Picture id={item.id} />
        </div>
      ) : null}

      {item.replyText ? (
        <div className="mt-3 rounded bg-gray-50 px-3 py-2 text-xs text-gray-700">
          <div className="font-medium text-gray-900">
            Our reply{item.repliedAt ? ` · ${new Date(item.repliedAt).toLocaleString()}` : ""}
          </div>
          <p className="mt-1 whitespace-pre-line">{item.replyText}</p>
        </div>
      ) : null}

      <div className="mt-3 space-y-2">
        <label className="block text-xs font-medium text-gray-700">
          {item.replyText ? "Reply again" : "Reply"}
          <textarea
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            rows={3}
            maxLength={4000}
            className="mt-1 block w-full rounded border border-gray-300 px-2 py-1.5 text-sm font-normal"
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void sendReply()}
            disabled={busy || !reply.trim()}
            className="rounded bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
          >
            Send reply
          </button>
          {item.status !== "closed" ? (
            <button
              type="button"
              onClick={() => void close()}
              disabled={busy}
              className="rounded px-3 py-1.5 text-sm text-gray-700 ring-1 ring-gray-300 hover:bg-gray-50 disabled:opacity-50"
            >
              Close
            </button>
          ) : null}
          {line ? (
            <span role="status" className="text-xs text-gray-600">
              {line}
            </span>
          ) : null}
        </div>
      </div>
    </li>
  );
}

export default function AdminFeedbackPage() {
  const { isLoaded, isSignedIn } = useAuth();
  const [filter, setFilter] = useState<Filter>("new");
  const [items, setItems] = useState<FeedbackItem[] | null>(null);
  const [error, setError] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await apiFetch<{ items: FeedbackItem[] }>(`/admin/feedback?status=${filter}`);
      setItems(r.items);
      setError(false);
    } catch {
      setError(true);
    }
  }, [filter]);

  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    void load();
  }, [isLoaded, isSignedIn, load]);

  return (
    <div className="p-6">
      <h1 className="text-xl font-semibold">Feedback</h1>
      <p className="mt-1 text-sm text-gray-500">
        What people told us from inside the app. A reply shows in their bell, and is emailed to them
        when email is set up.
      </p>

      <div role="tablist" aria-label="Show" className="mt-4 flex gap-1">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            role="tab"
            aria-selected={filter === f.key}
            onClick={() => setFilter(f.key)}
            className={`rounded px-3 py-1 text-sm ${
              filter === f.key ? "bg-red-600 text-white" : "text-gray-700 hover:bg-gray-100"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {flash ? (
        <p role="status" className="mt-4 rounded bg-gray-50 px-3 py-2 text-sm text-gray-700">
          {flash}
        </p>
      ) : null}

      {error ? (
        <p className="mt-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          Feedback could not be loaded.
        </p>
      ) : items === null ? (
        <p className="mt-4 text-sm text-gray-500">Loading…</p>
      ) : items.length === 0 ? (
        <p className="mt-4 text-sm text-gray-500">Nothing here.</p>
      ) : (
        <ul className="mt-4 space-y-3">
          {items.map((item) => (
            <FeedbackCard
              key={item.id}
              item={item}
              onChanged={(line) => {
                setFlash(line);
                void load();
              }}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
