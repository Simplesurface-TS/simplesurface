"use client";

/**
 * A workflow's step list (`workflow:<id>`): add a block, remove, move up or down; a row opens into a small form of its
 * fields; each change is a draft. Under it, the steps drawn left to right (a fan-out once, with an "×N" badge).
 */

import "@xyflow/react/dist/style.css";

import { useState, type ReactNode } from "react";
import {
  Background,
  Handle,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { WORKFLOW_BLOCKS, type ContentKeyRow, type WorkflowBlock } from "@simplesurface/shared";

import { errorLine } from "./bench-api";
import type { ContentStore } from "./content-api";
import { Caps, Mono, Panel, Pill, btnClass, fieldClass } from "./ui";
import {
  BLOCK_WORDS,
  WORKFLOWS_COPY as COPY,
  addStep,
  applyStepFields,
  mapTiles,
  moveStep,
  removeStep,
  replaceStep,
  stepFields,
  stepsOf,
  valueOf,
  type MapTile,
  type StepField,
} from "./workflow-steps";

const FIELD = `box-border h-8 w-full px-2 text-[13px] ${fieldClass}`;

/** A workflow's step list (also on the new Bench's Edit & publish). */
export function WorkflowSteps({
  row,
  store,
  editable,
  footer,
}: {
  row: ContentKeyRow;
  store: Pick<ContentStore, "save">;
  editable: boolean;
  /** Drawn last, inside the panel (the old Bench's "Try the draft"). */
  footer?: ReactNode;
}) {
  const value = valueOf(row);
  const steps = stepsOf(value);
  const [block, setBlock] = useState<WorkflowBlock>("helper");
  const [open, setOpen] = useState<number | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (next: Record<string, unknown> | null) => {
    if (!next) return;
    setBusy(true);
    setNote(null);
    try {
      await store.save(row.key, { value: next });
    } catch (err) {
      setNote(errorLine(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel className="flex flex-col gap-3 p-4" aria-label={COPY.steps}>
      <div className="flex items-center justify-between gap-2">
        <Caps>{COPY.steps}</Caps>
        {editable && steps ? (
          <div className="flex items-center gap-1.5">
            <select
              aria-label="Block"
              value={block}
              onChange={(e) => setBlock(e.target.value as WorkflowBlock)}
              className={`h-[26px] px-1.5 text-[12px] ${fieldClass}`}
            >
              {WORKFLOW_BLOCKS.map((b) => (
                <option key={b} value={b}>
                  {BLOCK_WORDS[b]}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={btnClass("secondary", true)}
              disabled={busy}
              onClick={() => void save(addStep(value, block))}
            >
              {COPY.addStep}
            </button>
          </div>
        ) : null}
      </div>
      {!steps ? (
        <p className="m-0 text-[12px] text-ink-medium">{COPY.unreadable}</p>
      ) : (
        <ol className="m-0 flex list-none flex-col gap-1 p-0" data-testid="step-list">
          {steps.map((s, i) => (
            <li
              key={`${String(s.id)}-${i}`}
              className="rounded-md border border-paper-parchment px-2 py-1"
            >
              <div className="flex items-center gap-2">
                <Mono className="w-5 text-right">{i + 1}</Mono>
                <Pill>{BLOCK_WORDS[s.block as WorkflowBlock] ?? String(s.block)}</Pill>
                <button
                  type="button"
                  aria-expanded={open === i}
                  aria-label={`${COPY.openStep}: ${String(s.id)}`}
                  onClick={() => setOpen(open === i ? null : i)}
                  className="min-w-0 flex-1 truncate text-left font-mono text-[12px] hover:underline"
                >
                  {String(s.id)}
                </button>
                {editable ? (
                  <span className="flex gap-1">
                    <button
                      type="button"
                      aria-label={`${COPY.up}: ${String(s.id)}`}
                      className={btnClass("secondary", true)}
                      disabled={busy || i === 0}
                      onClick={() => void save(moveStep(value, i, -1))}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={`${COPY.down}: ${String(s.id)}`}
                      className={btnClass("secondary", true)}
                      disabled={busy || i === steps.length - 1}
                      onClick={() => void save(moveStep(value, i, 1))}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={`${COPY.remove}: ${String(s.id)}`}
                      className={btnClass("secondary", true)}
                      disabled={busy}
                      onClick={() => void save(removeStep(value, i))}
                    >
                      {COPY.remove}
                    </button>
                  </span>
                ) : null}
              </div>
              {open === i ? (
                <StepForm
                  key={JSON.stringify(s)}
                  fields={stepFields(s)}
                  editable={editable}
                  busy={busy}
                  onSave={(fields) => {
                    try {
                      void save(replaceStep(value, i, applyStepFields(s, fields)));
                    } catch (err) {
                      setNote(errorLine(err));
                    }
                  }}
                />
              ) : null}
            </li>
          ))}
        </ol>
      )}
      {note ? <p className="m-0 text-[12px] text-semantic-error">{note}</p> : null}
      {steps?.length ? <WorkflowMap tiles={mapTiles(value)} /> : null}
      {footer}
    </Panel>
  );
}

/** A step's small form: one row per field (the helper's fields one by one); Save step writes a draft. */
function StepForm({
  fields,
  editable,
  busy,
  onSave,
}: {
  fields: StepField[];
  editable: boolean;
  busy: boolean;
  onSave: (fields: StepField[]) => void;
}) {
  const [draft, setDraft] = useState(fields);
  return (
    <form
      className="mt-2 flex flex-col gap-1.5 border-t border-paper-parchment pt-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(draft);
      }}
    >
      {draft.map((f, j) => (
        <label key={f.path} className="flex items-center gap-2 text-[12px]">
          <span className="w-[120px] flex-none truncate font-mono text-ink-medium">{f.path}</span>
          <input
            className={FIELD}
            value={f.text}
            readOnly={!editable}
            onChange={(e) =>
              setDraft(draft.map((d, k) => (k === j ? { ...d, text: e.target.value } : d)))
            }
          />
        </label>
      ))}
      {editable ? (
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-ink-medium">{COPY.stepJson}</span>
          <button type="submit" className={btnClass("secondary", true)} disabled={busy}>
            {COPY.saveStep}
          </button>
        </div>
      ) : null}
    </form>
  );
}

type StepNode = Node<{ tile: MapTile }, "wfStep">;

function StepTile({ data }: NodeProps<StepNode>) {
  const t = data.tile;
  return (
    <div
      data-testid={`wf-tile-${t.id}`}
      className="relative w-[150px] rounded-lg border border-paper-parchment bg-paper-white px-2.5 py-1.5 text-ink-black"
    >
      <Handle type="target" position={Position.Left} />
      <div className="text-[11px] uppercase tracking-[0.05em] text-ink-medium">
        {BLOCK_WORDS[t.block as WorkflowBlock] ?? t.block}
      </div>
      <div className="truncate text-[13px] font-semibold">{t.label}</div>
      {t.badge ? (
        <span
          data-testid="fanout-badge"
          className="absolute -right-2 -top-2 rounded-full bg-accent-teal-dark px-1.5 text-[11px] font-semibold text-white"
        >
          {t.badge}
        </span>
      ) : null}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const NODE_TYPES = { wfStep: StepTile };

/** The workflow drawn left to right, one tile per step; a fan-out is one tile with "×N" (one per item). */
function WorkflowMap({ tiles }: { tiles: MapTile[] }) {
  const nodes: StepNode[] = tiles.map((tile, i) => ({
    id: `${i}:${tile.id}`,
    type: "wfStep",
    position: { x: i * 190, y: 20 },
    data: { tile },
    draggable: false,
  }));
  const edges: Edge[] = tiles.slice(1).map((t, i) => ({
    id: `e${i}`,
    source: `${i}:${tiles[i]!.id}`,
    target: `${i + 1}:${t.id}`,
  }));
  return (
    <div aria-label={COPY.map} className="h-[150px] rounded-md border border-paper-parchment">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        fitView
        nodesConnectable={false}
        proOptions={{ hideAttribution: true }}
      >
        <Background />
      </ReactFlow>
    </div>
  );
}
