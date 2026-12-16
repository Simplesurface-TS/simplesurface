"use client";

/**
 * /admin/library (Library pilot) — publish the admin's own documents as one public publication at /library/<slug>,
 * republish it as a new edition, take it down, and read its funnel line.
 *
 * Publishing is deliberate: nothing here follows from sharing. Each item is frozen when published (a copy of the
 * document as it stands now); later edits reach the public page only when the publication is republished.
 *
 * The funnel line, per publication: views (by where readers came from), a slide moved, a source opened, Open in
 * Simplesurface clicked, copies made, sign-ups on the way to a copy, copies exported within 7 days (the copy or a file
 * made from it downloaded), and copies edited or exported within 7 days (an edit: a source added, a figure or cell
 * changed). Each step counts people, not clicks.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { slugFrom } from "@/lib/library";

type Role = "deck" | "workbook" | "report";

interface OwnDocument {
  id: string;
  title: string;
  format: string;
  version: number;
  updatedAt: string;
  workspaceName: string;
}

interface Funnel {
  views: number;
  viewsBy: { search: number; ai: number; direct: number; other: number };
  slideMoved: number;
  sourceOpened: number;
  openClicked: number;
  copies: number;
  signups: number;
  editedWithin7Days: number;
  exportedWithin7Days: number;
  editedOrExportedWithin7Days: number;
}

interface AdminPublication {
  id: string;
  slug: string;
  title: string;
  finding: string;
  summary: string;
  topic: string;
  featured: boolean;
  edition: number;
  status: "published" | "unpublished";
  publishedAt: string;
  items: { id: string; role: Role; title: string; sourceVersion: number }[];
  funnel?: Funnel;
}

const ROLE_OF_FORMAT: Record<string, Role> = {
  simpleslides: "deck",
  xlsx: "workbook",
  simpledoc: "report",
};

const ROLE_LABEL: Record<Role, string> = { deck: "Deck", workbook: "Workbook", report: "Report" };

const ERROR_LINE: Record<string, string> = {
  slug_taken: "That address is taken. Pick another.",
  document_not_found: "One of those documents isn't in your account any more.",
  wrong_format: "A document is in the wrong role (a deck must be a deck, a workbook an XLSX).",
  snapshot_failed: "Couldn't freeze a copy of one of the documents. Try again.",
  source_document_gone:
    "A document this was published from has been deleted. Pick the documents again.",
  active_org_required: "Pick a workspace account first, then try again.",
  invalid_body:
    "Check the fields: title, a one-line finding, an address of lowercase words and dashes.",
};

function errorLine(err: unknown): string {
  const key = err instanceof Error ? err.message : "";
  return ERROR_LINE[key] ?? "That didn't work. Try again.";
}

function FunnelLine({ f }: { f?: Funnel }) {
  if (!f) return null;
  const steps: [string, number][] = [
    ["Views", f.views],
    ["Moved a slide", f.slideMoved],
    ["Opened a source", f.sourceOpened],
    ["Clicked Open", f.openClicked],
    ["Copies", f.copies],
    ["Sign-ups", f.signups],
    ["Exported in 7 days", f.exportedWithin7Days],
    ["Edited or exported in 7 days", f.editedOrExportedWithin7Days],
  ];
  return (
    <div className="mt-3">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]" aria-label="Funnel">
        {steps.map(([label, n], k) => (
          <li key={label} className="flex items-center gap-2">
            {k > 0 ? <span className="text-ink-light">→</span> : null}
            <span className="text-ink-medium">{label}</span>
            <span className="font-mono font-medium tabular-nums text-ink-black">{n}</span>
          </li>
        ))}
      </ol>
      <p className="mt-1 text-[11px] text-ink-medium">
        Views from search {f.viewsBy.search} · AI assistants {f.viewsBy.ai} · direct{" "}
        {f.viewsBy.direct} · other {f.viewsBy.other}
      </p>
      <p className="mt-0.5 text-[11px] text-ink-medium">
        Copies edited in 7 days {f.editedWithin7Days} · exported in 7 days {f.exportedWithin7Days}
      </p>
    </div>
  );
}

export default function AdminLibraryPage() {
  const { isLoaded, isSignedIn } = useAuth();
  const [pubs, setPubs] = useState<AdminPublication[] | null>(null);
  const [docs, setDocs] = useState<OwnDocument[] | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [finding, setFinding] = useState("");
  const [summary, setSummary] = useState("");
  const [topic, setTopic] = useState("");
  const [featured, setFeatured] = useState(true);
  const [askUnpublish, setAskUnpublish] = useState<AdminPublication | null>(null);

  const load = useCallback(async () => {
    const [p, d] = await Promise.all([
      apiFetch<{ publications: AdminPublication[] }>("/admin/library/publications"),
      apiFetch<{ documents: OwnDocument[] }>("/admin/library/documents"),
    ]);
    setPubs(p.publications);
    setDocs(d.documents);
  }, []);

  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    load().catch(() => setLine("Couldn't load the Library. Reload the page."));
  }, [isLoaded, isSignedIn, load]);

  const byId = useMemo(() => new Map((docs ?? []).map((d) => [d.id, d])), [docs]);

  const toggle = (id: string) =>
    setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  const publish = async () => {
    setBusy(true);
    setLine(null);
    try {
      const items = picked.map((id) => ({
        documentId: id,
        role: ROLE_OF_FORMAT[byId.get(id)!.format]!,
      }));
      // A deck first, then the rest as picked: the page shows them in this order.
      items.sort((a, b) => Number(b.role === "deck") - Number(a.role === "deck"));
      await apiFetch("/admin/library/publications", {
        method: "POST",
        body: JSON.stringify({ slug, title, finding, summary, topic, featured, items }),
      });
      setLine(`Published at /library/${slug}.`);
      setPicked([]);
      setTitle("");
      setSlug("");
      setSlugEdited(false);
      setFinding("");
      setSummary("");
      setTopic("");
      await load();
    } catch (err) {
      setLine(errorLine(err));
    } finally {
      setBusy(false);
    }
  };

  const republish = async (p: AdminPublication) => {
    setBusy(true);
    setLine(null);
    try {
      const r = await apiFetch<{ edition: number }>(
        `/admin/library/publications/${p.id}/editions`,
        {
          method: "POST",
          body: JSON.stringify({}),
        }
      );
      setLine(
        `/library/${p.slug} is now edition ${r.edition}, frozen from the documents as they stand today.`
      );
      await load();
    } catch (err) {
      setLine(errorLine(err));
    } finally {
      setBusy(false);
    }
  };

  const unpublish = async (p: AdminPublication) => {
    setBusy(true);
    setLine(null);
    try {
      await apiFetch(`/admin/library/publications/${p.id}/unpublish`, { method: "POST" });
      setLine(`/library/${p.slug} is no longer public.`);
      await load();
    } catch (err) {
      setLine(errorLine(err));
    } finally {
      setBusy(false);
      setAskUnpublish(null);
    }
  };

  const canPublish =
    picked.length > 0 && title.trim() && finding.trim() && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug);
  const input =
    "w-full rounded-md border border-paper-parchment bg-paper-white px-3 py-2 text-[13px] text-ink-black";

  return (
    <div className="mx-auto max-w-[1000px] px-6 py-8">
      <h1 className="text-[20px] font-semibold text-ink-black">Library</h1>
      <p className="mt-1 max-w-[680px] text-[13px] text-ink-medium">
        Public publications at /library: read free by anyone, indexable, and opened in Simplesurface
        as the reader&apos;s own copy. Each item is frozen when you publish; republish to update it.
      </p>
      {line ? (
        <p
          role="status"
          className="mt-4 rounded-md bg-paper-sand px-3 py-2 text-[13px] text-ink-dark"
        >
          {line}
        </p>
      ) : null}

      <section className="mt-8">
        <h2 className="text-[14px] font-semibold text-ink-black">Publications</h2>
        {pubs === null ? (
          <p className="mt-2 text-[13px] text-ink-medium">Loading…</p>
        ) : pubs.length === 0 ? (
          <p className="mt-2 text-[13px] text-ink-medium">Nothing published yet.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-4">
            {pubs.map((p) => (
              <li
                key={p.id}
                className="rounded-lg border border-paper-parchment bg-paper-white p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[14px] font-medium text-ink-black">
                      {p.title}{" "}
                      <span className="font-mono text-[11px] text-ink-medium">
                        /library/{p.slug} · edition {p.edition} ·{" "}
                        {p.status === "published" ? "public" : "not public"}
                        {p.featured ? " · on the home page" : ""}
                      </span>
                    </p>
                    <p className="mt-1 text-[13px] text-ink-dark">{p.finding}</p>
                    <p className="mt-1 text-[12px] text-ink-medium">
                      {p.items
                        .map((i) => `${ROLE_LABEL[i.role]}: ${i.title} (v${i.sourceVersion})`)
                        .join(" · ")}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {p.status === "published" ? (
                      <a
                        href={`/library/${p.slug}`}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-md border border-paper-parchment px-2.5 py-1.5 text-[12px] text-ink-medium hover:bg-paper-sand"
                      >
                        View
                      </a>
                    ) : null}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void republish(p)}
                      className="rounded-md border border-paper-parchment px-2.5 py-1.5 text-[12px] text-ink-medium hover:bg-paper-sand disabled:opacity-50"
                    >
                      {p.status === "published" ? "Republish" : "Publish again"}
                    </button>
                    {p.status === "published" ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setAskUnpublish(p)}
                        className="rounded-md border border-paper-parchment px-2.5 py-1.5 text-[12px] text-semantic-error hover:bg-paper-sand disabled:opacity-50"
                      >
                        Unpublish
                      </button>
                    ) : null}
                  </div>
                </div>
                <FunnelLine f={p.funnel} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-10 rounded-lg border border-paper-parchment bg-paper-white p-5">
        <h2 className="text-[14px] font-semibold text-ink-black">Publish something new</h2>
        <p className="mt-1 text-[12px] text-ink-medium">
          Pick a deck and its companion workbook (or a report) from your own workspaces.
        </p>
        <div className="mt-3 max-h-[280px] overflow-y-auto rounded-md border border-paper-parchment">
          {docs === null ? (
            <p className="p-3 text-[13px] text-ink-medium">Loading your documents…</p>
          ) : docs.length === 0 ? (
            <p className="p-3 text-[13px] text-ink-medium">
              No decks, workbooks or reports in your workspaces.
            </p>
          ) : (
            <ul>
              {docs.map((d) => (
                <li key={d.id} className="border-b border-paper-parchment last:border-b-0">
                  <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-[13px] hover:bg-paper-sand/60">
                    <input
                      type="checkbox"
                      checked={picked.includes(d.id)}
                      onChange={() => toggle(d.id)}
                    />
                    <span className="w-[70px] font-mono text-[11px] uppercase text-ink-medium">
                      {ROLE_LABEL[ROLE_OF_FORMAT[d.format] ?? "report"]}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-ink-black">{d.title}</span>
                    <span className="truncate text-[12px] text-ink-medium">{d.workspaceName}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <label className="text-[12px] text-ink-medium">
            Title
            <input
              className={input}
              value={title}
              maxLength={200}
              onChange={(e) => {
                setTitle(e.target.value);
                if (!slugEdited) setSlug(slugFrom(e.target.value));
              }}
            />
          </label>
          <label className="text-[12px] text-ink-medium">
            Address: /library/
            <input
              className={`${input} font-mono`}
              value={slug}
              maxLength={80}
              onChange={(e) => {
                setSlugEdited(true);
                setSlug(e.target.value.toLowerCase());
              }}
            />
          </label>
          <label className="text-[12px] text-ink-medium md:col-span-2">
            The finding, in one line
            <input
              className={input}
              value={finding}
              maxLength={300}
              onChange={(e) => setFinding(e.target.value)}
            />
          </label>
          <label className="text-[12px] text-ink-medium md:col-span-2">
            Summary
            <textarea
              className={input}
              rows={3}
              value={summary}
              maxLength={2000}
              onChange={(e) => setSummary(e.target.value)}
            />
          </label>
          <label className="text-[12px] text-ink-medium">
            Topic
            <input
              className={input}
              value={topic}
              maxLength={80}
              onChange={(e) => setTopic(e.target.value)}
            />
          </label>
          <label className="flex items-center gap-2 self-end pb-2 text-[13px] text-ink-dark">
            <input
              type="checkbox"
              checked={featured}
              onChange={(e) => setFeatured(e.target.checked)}
            />
            Show it on the home page
          </label>
        </div>
        <button
          type="button"
          disabled={!canPublish || busy}
          onClick={() => void publish()}
          className="mt-4 rounded-md bg-accent-amber px-3.5 py-2 text-[13px] font-medium text-on-accent hover:brightness-95 disabled:opacity-50"
        >
          {busy ? "Publishing…" : "Publish"}
        </button>
      </section>

      <ConfirmDialog
        open={askUnpublish !== null}
        title="Unpublish publication"
        description={
          askUnpublish
            ? `/library/${askUnpublish.slug} stops being public now. Copies readers already made stay theirs.`
            : ""
        }
        confirmLabel="Unpublish"
        onConfirm={() => askUnpublish && void unpublish(askUnpublish)}
        onCancel={() => setAskUnpublish(null)}
      />
    </div>
  );
}
