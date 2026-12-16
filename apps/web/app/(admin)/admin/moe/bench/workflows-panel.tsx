"use client";

/**
 * The Workflows tab: the bench's workflows and skill library, both content (`workflow:<id>`, `library:<name>`).
 * Left, a search over every list, then the lists, each with New (a name, then a first draft): workflows, the skill
 * library, the slides catalogue's deck types, sections, pieces, examples and looks (S6; also imported many at a
 * time in the new Bench's Looks studio), and the one slide kit (`slides:kit`,
 * edited and reset like a record, never made by name). Right, the picked key:
 *   - a workflow: its step list (add a block, remove, move up or down; a row opens into a small form of its fields;
 *     each change is a draft), its map (the steps left
 *     to right, a fan-out drawn once with an "×N" badge), then the definition in the existing content editor (JSON);
 *   - a skill, a slides record or the kit: the content editor (JSON, with its save checks, and Reset to default).
 * Drafts follow the bench's one path: dock, tests and evals, Publish, Versions. Editing needs Build mode.
 */

import { useMemo, useState } from "react";
import { SLIDES_KIT_KEY, type ContentKeyRow } from "@simplesurface/shared";

import { errorLine } from "@/lib/moe-bench/bench-api";
import type { ContentStore } from "@/lib/moe-bench/content-api";
import { WorkflowSteps } from "@/lib/moe-bench/workflow-step-list";
import {
  WORKFLOWS_COPY as COPY,
  nameError,
  nameOfKey,
  keyOf,
  newSkill,
  newSlidesRecord,
  newWorkflow,
  SLIDE_KINDS,
  rowMatches,
  rowsOfKind,
  sourceOf,
  valueOf,
  type DynamicKind,
} from "@/lib/moe-bench/workflow-steps";
import { Caps, Panel, Pill, btnClass } from "./bench-ui";
import { ContentEditor } from "./content-editor";
import { WorkflowEval } from "./workflow-eval";

const FIELD =
  "box-border h-8 w-full rounded-md border border-[var(--bench-tile-line)] bg-white px-2 text-[13px] focus-visible:outline-2 focus-visible:outline-[var(--bench-accent)]";

export function WorkflowsPanel({
  store,
  editable,
}: {
  store: Pick<ContentStore, "data" | "save" | "discard" | "status">;
  editable: boolean;
}) {
  const rows = useMemo(() => store.data?.keys ?? [], [store.data]);
  const [picked, setPicked] = useState<string | null>(null);
  const row = picked ? (rows.find((r) => r.key === picked) ?? null) : null;
  const [query, setQuery] = useState("");
  const kit = rows.find((r) => r.key === SLIDES_KIT_KEY) ?? null;
  const searching = query.trim().length > 0;
  // While searching, a list shows only when something in it matches; otherwise every list shows, with its New.
  const kinds = (["workflow", "library", ...SLIDE_KINDS] as const).filter(
    (kind) => !searching || rowsOfKind(rows, kind).some((r) => rowMatches(r, query))
  );
  const kitShown = !!kit && rowMatches(kit, query);

  return (
    <div className="flex min-h-0 gap-4" data-testid="workflows-panel">
      <Panel className="flex w-[280px] flex-none flex-col gap-4 p-3">
        <input
          type="search"
          aria-label={COPY.search}
          placeholder={COPY.search}
          className={FIELD}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {searching && kinds.length === 0 && !kitShown ? (
          <p className="m-0 text-xs text-[var(--bench-ink-3)]">{COPY.nothingFound}</p>
        ) : null}
        {kinds.map((kind) => (
          <KindList
            key={kind}
            kind={kind}
            query={query}
            rows={rows}
            picked={picked}
            editable={editable}
            onPick={setPicked}
            onCreate={async (name) => {
              const key = keyOf(kind, name);
              await store.save(key, {
                value:
                  kind === "workflow"
                    ? newWorkflow(name)
                    : kind === "library"
                      ? newSkill()
                      : newSlidesRecord(kind, name),
              });
              setPicked(key);
            }}
          />
        ))}
        {kitShown ? (
          <div className="flex flex-col gap-1.5" data-testid="list-slides:kit">
            <Caps>{COPY.kit}</Caps>
            <RecordButton row={kit} picked={picked} onPick={setPicked} name={kit.key} />
          </div>
        ) : null}
      </Panel>
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        {!row ? (
          <Panel className="p-4 text-[13px] text-[var(--bench-ink-3)]">{COPY.pick}</Panel>
        ) : (
          <>
            {row.key.startsWith("workflow:") ? (
              <WorkflowSteps
                row={row}
                store={store}
                editable={editable}
                footer={
                  editable ? (
                    <WorkflowEval
                      workflowId={nameOfKey(row.key)}
                      input={String(
                        (valueOf(row) as { input?: unknown } | null)?.input ?? "question"
                      )}
                    />
                  ) : null
                }
              />
            ) : null}
            <Panel className="p-4" aria-label={COPY.definition}>
              {editable ? (
                <ContentEditor
                  key={`${row.key}@${row.draft?.updatedAt ?? "live"}`}
                  row={row}
                  store={store}
                />
              ) : (
                <>
                  <Caps>{COPY.definition}</Caps>
                  <pre className="m-0 mt-2 max-h-[420px] overflow-auto whitespace-pre-wrap font-mono text-xs">
                    {JSON.stringify(valueOf(row), null, 2)}
                  </pre>
                  <p className="m-0 mt-2 text-xs text-[var(--bench-ink-3)]">{COPY.watchOnly}</p>
                </>
              )}
            </Panel>
          </>
        )}
      </div>
    </div>
  );
}

/** One record in a list: its name and where its value comes from (draft, live, default, removed in draft). */
function RecordButton({
  row: r,
  picked,
  onPick,
  name = nameOfKey(r.key),
}: {
  row: ContentKeyRow;
  picked: string | null;
  onPick: (key: string) => void;
  name?: string;
}) {
  const src = sourceOf(r);
  return (
    <button
      type="button"
      aria-pressed={picked === r.key}
      onClick={() => onPick(r.key)}
      className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[13px] ${
        picked === r.key
          ? "bg-[var(--bench-accent-tint)] font-semibold text-[var(--bench-accent-ink)]"
          : "hover:bg-[var(--bench-ground)]"
      }`}
    >
      <span className="truncate">{name}</span>
      <Pill tone={src === "draft" ? "tint" : "plain"}>
        {src === "removed" ? COPY.removed : COPY[src === "seed" ? "seed" : src]}
      </Pill>
    </button>
  );
}

function KindList({
  kind,
  query,
  rows,
  picked,
  editable,
  onPick,
  onCreate,
}: {
  kind: DynamicKind;
  /** The search words: only the records they match are listed. */
  query: string;
  rows: readonly ContentKeyRow[];
  picked: string | null;
  editable: boolean;
  onPick: (key: string) => void;
  onCreate: (name: string) => Promise<void>;
}) {
  const list = rowsOfKind(rows, kind).filter((r) => rowMatches(r, query));
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [why, setWhy] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = COPY.kinds[kind];
  const create = async () => {
    const bad = nameError(kind, name, rows);
    if (bad) return setWhy(bad);
    setBusy(true);
    try {
      await onCreate(name);
      setNaming(false);
      setName("");
      setWhy(null);
    } catch (err) {
      setWhy(errorLine(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-1.5" data-testid={`list-${kind}`}>
      <div className="flex items-center justify-between">
        <Caps>{title}</Caps>
        {editable && !naming ? (
          <button
            type="button"
            className={btnClass("secondary", true)}
            onClick={() => setNaming(true)}
          >
            {COPY.newOf[kind]}
          </button>
        ) : null}
      </div>
      {naming ? (
        <div className="flex flex-col gap-1.5">
          <input
            aria-label={COPY.newOf[kind]}
            className={FIELD}
            placeholder={COPY.namePlaceholder[kind]}
            value={name}
            onChange={(e) => {
              setName(e.target.value.trim());
              setWhy(null);
            }}
          />
          {why ? <p className="m-0 text-xs text-[var(--bench-red-ink)]">{why}</p> : null}
          <div className="flex gap-1.5">
            <button
              type="button"
              className={btnClass("primary", true)}
              disabled={busy || !name}
              onClick={() => void create()}
            >
              {COPY.create}
            </button>
            <button
              type="button"
              className={btnClass("secondary", true)}
              onClick={() => {
                setNaming(false);
                setWhy(null);
              }}
            >
              {COPY.cancel}
            </button>
          </div>
        </div>
      ) : null}
      {list.length === 0 ? (
        <p className="m-0 text-xs text-[var(--bench-ink-3)]">{COPY.none[kind]}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {list.map((r) => (
            <li key={r.key}>
              <RecordButton row={r} picked={picked} onPick={onPick} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
