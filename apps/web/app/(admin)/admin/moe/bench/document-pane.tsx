"use client";

/**
 * The Document tab (the DocPane board): the app's own simple.doc editor (components/workspace/simpledoc, through the
 * same lazy wrapper the workspace page uses), on the dock's bench workspace and nothing else. Its reports are listed
 * from that workspace; New report makes one there; editing, saving and the filing marks are the app's.
 *
 * - The editor is mounted the first time the tab shows and then kept (hidden, `isHidden`) while other tabs show: each
 *   mount is a collaboration socket, and the server caps them per user.
 * - Filed-part highlights: the filing selected on the bench (a filing record opened, or the turn on screen that filed)
 *   lights the parts it added and changed, and the blocks it marked, with "Filed in Turn N". It is a stylesheet scoped
 *   to this pane, read from the editor's own attributes (`data-sid` on headings, `data-moefiling` on filed blocks):
 *   the editor is never given a plugin or a class, so the collaboration binding is untouched.
 * - Show: "Added … · Show" in the docked chat lands here (show-filing.ts's host, set by the shell), scrolls to the part
 *   and flashes it as the app does.
 * - Which report is open: only one the admin opened here (picked, made with New report, a Show, "Open it"), or the one
 *   Moe made for a filing when none was open (the app opens that one beside the chat too; here it reads "New report
 *   from Moe"). Nothing else is ever opened: with none open, the chat's own report takes its filings, as in the app.
 * - The list is read again when a filing makes or names a report that is not listed, and after every turn.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { SimpleDocEditorLazy } from "@/components/workspace/simpledoc/simpledoc-editor-lazy";
import { FILING_FLASH_CLASS } from "@/components/workspace/simpledoc/filing-marks";
import type { DocumentApiShape } from "@/lib/api";
import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

import { errorLine } from "@/lib/moe-bench/bench-api";
import { Banner, Caps, Icon, Panel, Pill, btnClass } from "./bench-ui";
import {
  DOC_COPY,
  SHOW_WAIT_MS,
  createBenchReport,
  listBenchReports,
} from "@/lib/moe-bench/docs-api";

/** The filing whose parts are lit, as the shell resolved it. */
export type DocHighlight = {
  filingId: string;
  /** The chat turn that filed it (1-based), when the turn is on screen. */
  turn: number | null;
  /** The report it wrote to, from its parts row; null until that is read (or when the record has none). */
  documentId: string | null;
  /** The parts it added or changed (sids, document order). Empty: only its marked blocks are lit. */
  sids: string[];
  /** Top-level blocks that carry its id, from its parts row. */
  blocks: number | null;
  /** Its record has no parts row: only the blocks it marked can be lit. */
  partsMissing?: boolean;
};

/** A Show from the docked chat. `nonce` makes a second Show of the same part count. */
export type DocShow = { documentId: string; filingId: string; sid: string | null; nonce: number };

/** A report the chat opened: Moe made it for a filing (`fromMoe`), or the analyst asked to see it. */
export type DocOpen = { documentId: string; fromMoe: boolean; nonce: number };

const css = (v: string) => v.replace(/["\\\n]/g, (c) => (c === "\n" ? " " : `\\${c}`));

/** The wash and rule the app's filing marks use (filing-marks.css), for a lit block. */
const WASH = `position: relative; border-radius: 3px; background: color-mix(in srgb, var(--color-accent-amber) 16%, transparent); box-shadow: -10px 0 0 color-mix(in srgb, var(--color-accent-amber) 16%, transparent), 10px 0 0 color-mix(in srgb, var(--color-accent-amber) 16%, transparent);`;
const RULE = `content: ""; position: absolute; left: -16px; top: 3px; bottom: 3px; width: 3px; border-radius: 2px; background: var(--color-accent-amber);`;
const MARKER = `position: absolute; right: -10px; top: -26px; padding: 0 8px; border-radius: 4px; background: #FEF3C7; border: 1px solid #F3D27A; color: #92400E; font: 600 12px/20px 'IBM Plex Sans', system-ui, sans-serif; white-space: nowrap; pointer-events: none;`;

/**
 * The pane's highlight stylesheet. A part is its heading and the blocks after it up to the next heading (`bounds`:
 * sid → the next heading's sid, null when it runs to the end). Pure: the shell's selection in, CSS out.
 */
/** A lit part's place among the editor's top-level blocks: 1-based, `end` the next heading's (exclusive). */
export type PartSpan = { start: number; end: number | null };

export function highlightCss(
  scope: string,
  h: DocHighlight | null,
  bounds: ReadonlyMap<string, PartSpan>
): string {
  if (!h) return "";
  const P = `[data-bench-doc="${css(scope)}"] .simpledoc-prose`;
  const fil = css(h.filingId);
  const marker = css(DOC_COPY.filedIn(h.turn));
  const lit: string[] = [`${P} > [data-moefiling="${fil}"]`];
  lit.push(`${P} > .tableWrapper:has(> table[data-moefiling="${fil}"])`);
  const heads: string[] = [];
  for (const sid of h.sids) {
    if (!bounds.has(sid)) continue;
    const span = bounds.get(sid)!;
    heads.push(`${P} > [data-sid="${css(sid)}"]`);
    // By position, so a next heading without a sid (an old document) still ends the part.
    lit.push(
      `${P} > :nth-child(n+${span.start})${span.end ? `:not(:nth-child(n+${span.end}))` : ""}`
    );
  }
  // The marker sits on each lit part's heading; with no parts, on the first block the filing marked.
  const markOn = heads.length
    ? heads
    : [
        `${P} > [data-moefiling="${fil}"]:not([data-moefiling="${fil}"] ~ [data-moefiling="${fil}"])`,
      ];
  return [
    `${lit.join(",\n")} { ${WASH} }`,
    `${lit.map((s) => `${s}::before`).join(",\n")} { ${RULE} }`,
    `${markOn.map((s) => `${s}::after`).join(",\n")} { content: "${marker}"; ${MARKER} }`,
  ].join("\n");
}

/** sid → the part's span (its heading to the next heading of any kind), read from the editor's top-level blocks. */
export function partBounds(prose: Element | null, sids: readonly string[]): Map<string, PartSpan> {
  const out = new Map<string, PartSpan>();
  if (!prose || !sids.length) return out;
  const want = new Set(sids);
  const kids = Array.from(prose.children);
  kids.forEach((el, i) => {
    const sid = el.getAttribute("data-sid");
    if (!sid || !want.has(sid)) return;
    let end: number | null = null;
    for (let j = i + 1; j < kids.length; j++) {
      if (/^H[1-6]$/.test(kids[j]!.tagName)) {
        end = j + 1;
        break;
      }
    }
    out.set(sid, { start: i + 1, end });
  });
  return out;
}

const boundsKey = (m: ReadonlyMap<string, PartSpan>) =>
  [...m].map(([k, v]) => `${k}>${v.start}-${v.end ?? ""}`).join("|");

/** The element Show lands on: the first block the filing marked, else the part's heading. */
export function showTarget(
  root: Element | null,
  filingId: string,
  sid: string | null
): HTMLElement | null {
  const prose = root?.querySelector(".simpledoc-prose");
  if (!prose) return null;
  for (const el of Array.from(prose.children)) {
    if (el.getAttribute("data-moefiling") === filingId) return el as HTMLElement;
    if (el.querySelector(`:scope > table[data-moefiling="${css(filingId)}"]`))
      return el as HTMLElement;
  }
  if (!sid) return null;
  return prose.querySelector<HTMLElement>(`:scope > [data-sid="${css(sid)}"]`);
}

function flash(el: HTMLElement) {
  if (typeof el.scrollIntoView === "function")
    el.scrollIntoView({ block: "center", behavior: "smooth" });
  el.classList.remove(FILING_FLASH_CLASS);
  void el.offsetWidth;
  el.classList.add(FILING_FLASH_CLASS);
  setTimeout(() => el.classList.remove(FILING_FLASH_CLASS), 1300);
}

export function DocumentPane({
  workspaceId,
  workspaceName,
  visible,
  highlight,
  show,
  open = null,
  refreshKey = 0,
  onSeeChange,
}: {
  /** The dock's bench workspace; null until the dock has one. */
  workspaceId: string | null;
  workspaceName: string | null;
  visible: boolean;
  highlight: DocHighlight | null;
  show: DocShow | null;
  /** A report the chat opened: the one Moe made for a filing, or one the analyst asked to see. */
  open?: DocOpen | null;
  /** Bumped when a turn ends: the list is read again. */
  refreshKey?: number;
  /** "See change": the lit filing's before and after. */
  onSeeChange?: (filingId: string) => void;
}) {
  const [reports, setReports] = useState<DocumentApiShape[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  // The open report: only one the admin opened here, or the one Moe made for a filing. Null: none ("No report open").
  const [selected, setSelected] = useState<string | null>(null);
  // The open report is the one Moe made for a filing (its pill says so until another is opened).
  const [fromMoe, setFromMoe] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  // Mounted the first time the tab shows, then kept.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (visible) setMounted(true);
  }, [visible]);

  // The list: on mount, after every turn (`refreshKey`), and when a report to open is not on it yet. A read never
  // changes which report is open.
  useEffect(() => {
    if (!workspaceId) return;
    let alive = true;
    listBenchReports(workspaceId)
      .then((r) => {
        if (!alive) return;
        setReports(r);
        setError(null);
      })
      .catch((err: unknown) => alive && setError(errorLine(err, "Could not list the documents.")));
    return () => {
      alive = false;
    };
  }, [workspaceId, reload, refreshKey]);

  // A report to open (the chat opening one, or a Show), opened once listed. One not listed yet is listed again once
  // (a filing may have just made it), then named as another workspace's. The shell keeps only the newer of the two.
  const want = open
    ? { documentId: open.documentId, fromMoe: open.fromMoe, key: `o${open.nonce}` }
    : show
      ? { documentId: show.documentId, fromMoe: false, key: `s${show.nonce}` }
      : null;
  const wantKey = want?.key ?? null;
  const wantDoc = want?.documentId ?? null;
  const wantFromMoe = want?.fromMoe ?? false;
  const done = useRef<string | null>(null);
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!wantKey || !wantDoc || !reports || done.current === wantKey) return;
    if (reports.some((r) => r.id === wantDoc)) {
      done.current = wantKey;
      asked.current = null;
      setSelected(wantDoc);
      setFromMoe(wantFromMoe ? wantDoc : null);
      setNote(null);
    } else if (asked.current !== wantKey) {
      asked.current = wantKey;
      setReload((n) => n + 1);
    } else {
      done.current = wantKey;
      setNote(DOC_COPY.otherWorkspace);
    }
  }, [wantKey, wantDoc, wantFromMoe, reports]);

  // The lit filing names a report that is not listed (a filing may have just made it): the list is read again, once
  // per report. It is never opened for that.
  const named = highlight?.documentId ?? null;
  const relisted = useRef<string | null>(null);
  useEffect(() => {
    if (!named || !reports || relisted.current === named) return;
    if (reports.some((r) => r.id === named)) return;
    relisted.current = named;
    setReload((n) => n + 1);
  }, [named, reports]);

  // The report open here is the report open beside the chat, set the way the app's document panel sets it: the
  // document store's open document and `docPanelOpen`. The chat reads the pair for its filing target
  // (`getOpenDocumentId` → `openDocumentId`) and for /update, so a bench turn files where a user's would. With none
  // open there is none: whatever the app had open (another workspace's report) is cleared on mount, so it is never the
  // bench's target, and it comes back as it was when the bench goes.
  useEffect(() => {
    const before = {
      activeDocumentId: useDocumentStore.getState().activeDocumentId,
      docPanelOpen: useWorkspaceStore.getState().docPanelOpen,
      activePane: useWorkspaceStore.getState().activePane,
    };
    return () => {
      const ds = useDocumentStore.getState();
      if (before.activeDocumentId && ds.docsById[before.activeDocumentId])
        ds.switchTo(before.activeDocumentId);
      else ds.showNewDocument();
      useWorkspaceStore.getState().setDocPanelOpen(before.docPanelOpen);
      useWorkspaceStore.setState({ activePane: before.activePane });
    };
  }, []);
  const target = selected && reports?.some((r) => r.id === selected) ? selected : null;
  useEffect(() => {
    if (target) {
      useDocumentStore.getState().switchTo(target);
      useWorkspaceStore.getState().setDocPanelOpen(true);
    } else {
      useDocumentStore.getState().showNewDocument();
      useWorkspaceStore.getState().setDocPanelOpen(false);
    }
  }, [target]);

  /** The admin opens a report here (or none). */
  const pick = useCallback((id: string | null) => {
    setSelected(id);
    setFromMoe(null);
    setNote(null);
  }, []);

  const newReport = useCallback(async () => {
    // One report per click, however fast the clicks.
    if (!workspaceId || creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setError(null);
    try {
      const created = await createBenchReport(workspaceId);
      setReports((r) => [created, ...(r ?? []).filter((x) => x.id !== created.id)]);
      pick(created.id);
    } catch (err) {
      setError(errorLine(err, "Could not create the document."));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }, [workspaceId, pick]);

  // The highlight's part bounds, read from the editor's blocks as they change; and whether the open report holds a
  // block the filing marked (for a filing whose record has not named its report).
  const root = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState<Map<string, PartSpan>>(new Map());
  const [marked, setMarked] = useState(false);
  const sidsKey = highlight?.sids.join(",") ?? "";
  const filingId = highlight?.filingId ?? null;
  useEffect(() => {
    const el = root.current;
    const sids = sidsKey ? sidsKey.split(",") : [];
    if (!el || !filingId) {
      setBounds((b) => (b.size ? new Map() : b));
      setMarked(false);
      return;
    }
    let last: string | null = null;
    const read = () => {
      setMarked(!!showTarget(el, filingId, null));
      const next = partBounds(el.querySelector(".simpledoc-prose"), sids);
      const key = boundsKey(next);
      if (key !== last) {
        last = key;
        setBounds(next);
      }
    };
    read();
    if (typeof MutationObserver === "undefined") return;
    const obs = new MutationObserver(read);
    obs.observe(el, { childList: true, subtree: true });
    return () => obs.disconnect();
  }, [sidsKey, filingId, target, mounted]);

  const current = reports?.find((r) => r.id === target) ?? null;
  // The filing went into the open report: its record names it, or (the record has not named it yet, or has no parts)
  // the open report holds a block it marked. Otherwise nothing is lit and no pill shows.
  const onThisReport =
    !!highlight && !!target && (highlight.documentId ? highlight.documentId === target : marked);
  const elsewhere =
    highlight?.documentId && highlight.documentId !== target ? highlight.documentId : null;
  const elsewhereReport = elsewhere ? (reports?.find((r) => r.id === elsewhere) ?? null) : null;

  const scope = "bench-doc";
  const style = useMemo(
    () => (onThisReport ? highlightCss(scope, highlight, bounds) : ""),
    [onThisReport, highlight, bounds]
  );

  // Show: once the shown report is open and visible, wait for the part to appear, then scroll to it and flash it.
  const shown = useRef<number | null>(null);
  useEffect(() => {
    if (!show || !visible || target !== show.documentId || shown.current === show.nonce) return;
    shown.current = show.nonce;
    const until = Date.now() + SHOW_WAIT_MS;
    const timer = setInterval(() => {
      const el = showTarget(root.current, show.filingId, show.sid);
      if (el) {
        clearInterval(timer);
        flash(el);
      } else if (Date.now() > until) {
        clearInterval(timer);
        setNote(DOC_COPY.showGone);
      }
    }, 100);
    return () => clearInterval(timer);
  }, [show, visible, target]);

  return (
    <div hidden={!visible} className="min-h-[600px] flex-1">
      <Panel
        aria-label={DOC_COPY.tab}
        data-testid="document-pane"
        className="flex h-full min-h-[600px] flex-col overflow-hidden"
      >
        <div className="flex flex-wrap items-center gap-2.5 border-b border-[var(--bench-line)] px-3 py-2.5">
          <Caps>{DOC_COPY.report}</Caps>
          <label className="sr-only" htmlFor="bench-report-pick">
            {DOC_COPY.pick}
          </label>
          <select
            id="bench-report-pick"
            data-testid="report-pick"
            value={target ?? ""}
            disabled={!reports?.length}
            onChange={(e) => pick(e.target.value || null)}
            className="h-[30px] max-w-[560px] truncate rounded-md border border-[var(--bench-tile-line)] bg-white px-2 text-[13px]"
          >
            <option value="">{reports?.length ? DOC_COPY.noneOpen : DOC_COPY.pick}</option>
            {reports?.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title || DOC_COPY.newTitle}
              </option>
            ))}
          </select>
          {target && fromMoe === target ? (
            <Pill tone="tint" data-testid="from-moe-pill">
              {DOC_COPY.fromMoe}
            </Pill>
          ) : null}
          {workspaceName ? <Pill>{`workspace · ${workspaceName}`}</Pill> : null}
          <span className="flex-1" />
          {highlight && onThisReport ? (
            <>
              <Pill data-testid="filed-pill">
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 rounded-sm border-l-[3px] border-[#D4A843] bg-[rgba(212,168,67,0.16)]"
                />
                {DOC_COPY.filedPill(highlight.turn, highlight.blocks)}
              </Pill>
              {onSeeChange ? (
                <button
                  type="button"
                  data-testid="see-change"
                  onClick={() => onSeeChange(highlight.filingId)}
                  className={btnClass("secondary", true)}
                >
                  {DOC_COPY.seeChange}
                </button>
              ) : null}
            </>
          ) : null}
          <button
            type="button"
            data-testid="new-report"
            disabled={!workspaceId || creating}
            onClick={() => void newReport()}
            className={btnClass("secondary", true)}
          >
            <Icon name="plus" size={14} />
            {creating ? DOC_COPY.creating : DOC_COPY.newReport}
          </button>
        </div>
        <div className="border-b border-[var(--bench-line)] px-3 py-1.5 text-xs text-[var(--bench-ink-3)]">
          {DOC_COPY.caption}
        </div>
        {elsewhere ? (
          <p
            data-testid="doc-filed-elsewhere"
            className="m-0 flex flex-wrap items-center gap-2 px-3 py-1.5 text-xs text-[var(--bench-ink-2)]"
          >
            {DOC_COPY.filedElsewhere(highlight?.turn ?? null, elsewhereReport?.title || null)}
            {elsewhereReport ? (
              <button
                type="button"
                data-testid="doc-open-it"
                onClick={() => pick(elsewhereReport.id)}
                className="underline"
              >
                {DOC_COPY.openIt}
              </button>
            ) : null}
          </p>
        ) : null}
        {highlight?.partsMissing && onThisReport ? (
          <p
            data-testid="doc-parts-missing"
            className="m-0 px-3 py-1.5 text-xs text-[var(--bench-ink-3)]"
          >
            {DOC_COPY.partsMissing}
          </p>
        ) : null}
        {error ? (
          <Banner tone="red" className="m-3">
            {error}
          </Banner>
        ) : null}
        {note ? (
          <Banner tone="amber" className="m-3" testId="doc-note">
            {note}
          </Banner>
        ) : null}
        {!workspaceId ? (
          <p className="m-0 p-4 text-[13px] text-[var(--bench-ink-3)]">{DOC_COPY.noDock}</p>
        ) : !reports && !error ? (
          <p className="m-0 p-4 text-[13px] text-[var(--bench-ink-3)]">{DOC_COPY.loading}</p>
        ) : reports && !reports.length ? (
          <p className="m-0 p-4 text-[13px] text-[var(--bench-ink-3)]">{DOC_COPY.none}</p>
        ) : null}
        <style>{style}</style>
        <div ref={root} data-bench-doc={scope} className="flex min-h-0 flex-1">
          {mounted && workspaceId && current ? (
            <SimpleDocEditorLazy
              key={current.id}
              documentId={current.id}
              workspaceId={workspaceId}
              isHidden={!visible}
            />
          ) : null}
        </div>
      </Panel>
    </div>
  );
}
