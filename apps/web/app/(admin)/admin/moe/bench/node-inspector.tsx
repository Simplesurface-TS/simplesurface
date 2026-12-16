"use client";

/**
 * The map's inspector, 360 wide (the spec's six Inspector boards): a header (type swatch, label, id, how it ran, close),
 * chips type · stage · lane, what the node does, then tabs in one fixed order (Prompt, Reply, Code, Model, Tools,
 * Slots, Evals, Runs), each type showing its own subset.
 *
 * Edit (the content store, on the bench page only): a `content` slot with a key gets Edit, which opens the key's editor
 * under the row (content-editor.tsx); its draft is tested as it is saved. Scaffolding stays read-only, with "Hand to
 * agent" (a request, not an edit: NEEDS API 13b). A content slot with no key yet (web copy) reads "Not editable yet".
 * The Prompt tab offers the same Edit for the keys that feed the call shown.
 *
 * The Code tab shows each code slot's source, read-only, from the deployed build (code-view.tsx). What needs a route
 * the contract lacks (the eval cases per node) is named where it would show, never drawn as a working control.
 */

import { useMemo, useState } from "react";
import {
  MOE_NODE_TYPES,
  type BenchRegistryModel,
  type BenchTier,
  type MoeNode,
  type MoeSlot,
  type TraceStep,
} from "@simplesurface/shared";

import { formatMs, formatUsd, type BenchRegistry } from "@/lib/moe-bench/bench-api";
import { BudgetTable, MoneyTable, isBudgetGrid, isMoneyGroup } from "@/lib/moe-bench/budget-editor";
import { CodeSlots } from "./code-view";
import { ContentEditor } from "./content-editor";
import {
  keysOfSlot,
  slotEditing,
  useContentStoreContext,
  type ContentStore,
} from "@/lib/moe-bench/content-api";
import {
  Banner,
  FenceBadge,
  Icon,
  KindChip,
  Mono,
  NeedsApi,
  Pill,
  Section,
  TYPE_STYLE,
  TypeSwatch,
  btnClass,
  type PillTone,
} from "./bench-ui";
import { TERM_HINTS } from "./bench-help";
import { TABS_BY_TYPE, inspectorTabWords, type InspectorTab } from "./bench-views";
import type { NodeLight } from "./map-lighting";
import {
  DecisionLine,
  PRE,
  PromptMessages,
  ReplyView,
  ToolOffersView,
  ValueView,
  pretty,
} from "./record-views";
import { bodiesLeftOut, useWholeStep, type StepSource } from "./step-bodies";
import { StepsTable, rowsFromSteps, type Row } from "./steps-panel";
import { stepDetail } from "./trace-shapes";

const TYPE_NAME: Record<string, string> = Object.fromEntries(
  MOE_NODE_TYPES.map((t) => [t.id, t.name])
);

/** Where a slot lives, in plain words: line range and anchor, never the file path. */
export function slotWhere(slot: MoeSlot): string {
  const lines = slot.lines ? `lines ${slot.lines[0]}–${slot.lines[1]}` : "";
  return [lines, slot.anchor].filter(Boolean).join(" · ") || "In this part";
}

export const SLOT_COPY = {
  edit: "Edit",
  notYet: "Not editable yet (v1.1)",
  handToAgent: "Hand to agent",
  handToAgentNeeds: "This opens a request for a change. It is not an edit.",
  draft: "draft",
  feeds: "What fills this call",
} as const;

/** One slot's control: Edit (a content slot with a key), Hand to agent (scaffolding), or why it is not editable. */
function SlotAction({
  nodeId,
  slot,
  store,
}: {
  nodeId: string;
  slot: MoeSlot;
  store: ContentStore;
}) {
  const how = slotEditing(nodeId, slot, store.slotKeys);
  if (how === "scaffold")
    return (
      <button
        type="button"
        disabled
        title={SLOT_COPY.handToAgentNeeds}
        className={btnClass("secondary", true)}
      >
        {SLOT_COPY.handToAgent}
      </button>
    );
  if (how === "not_yet")
    return (
      <span data-testid="slot-not-yet" className="text-xs text-[var(--bench-ink-3)]">
        {SLOT_COPY.notYet}
      </span>
    );
  const refs = keysOfSlot(nodeId, slot, store.slotKeys);
  const ref = refs[0]!;
  const rows = refs.map((r) => store.rowOf(r.key));
  return (
    <span className="flex items-center gap-1">
      {rows.some((r) => r?.draft) ? <Pill tone="running">{SLOT_COPY.draft}</Pill> : null}
      <button
        type="button"
        data-testid="slot-edit"
        disabled={rows.every((r) => !r)}
        onClick={() => store.openEditor(ref.key, ref.section)}
        className={btnClass("secondary", true)}
      >
        {SLOT_COPY.edit}
      </button>
    </span>
  );
}

/**
 * The node's content slots: kind chip, id, fence badge; its name and where it lives under. On the bench page each row
 * also says what can be done with it, and the open key's editor shows under its row. A slot that reads several keys
 * (a model pick per tier, the slide prompt's leaves) shows one editor per key, grouped under it.
 */
export function SlotList({ slots, nodeId }: { slots: readonly MoeSlot[]; nodeId?: string }) {
  const store = useContentStoreContext();
  const live = store && store.status === "ready" && nodeId ? store : null;
  const open = live?.editor ?? null;
  const refsOf = (s: MoeSlot) => (live && nodeId ? keysOfSlot(nodeId, s, live.slotKeys) : []);
  // Only a content slot ever draws an editor, whatever a /keys row names (defence in depth).
  const canEdit = (s: MoeSlot) =>
    !!open &&
    !!nodeId &&
    slotEditing(nodeId, s, live!.slotKeys) === "editable" &&
    refsOf(s).some((r) => r.key === open.key);
  // The open key's editor shows once, under the slot it was opened from: the one showing its section, else the first
  // that reads it. Several slots can read one key (CHARACTER.md's five sections): one editor under each of them was
  // five copies of the whole text, each its own unsaved draft, and five focus-and-select passes on opening.
  const host = open
    ? (slots.find(
        (s) =>
          canEdit(s) &&
          open.section !== undefined &&
          refsOf(s).some((r) => r.key === open.key && r.section === open.section)
      ) ?? slots.find(canEdit))
    : undefined;
  return (
    <ul data-testid="inspector-slots" className="flex flex-col gap-1.5">
      {slots.map((s) => {
        const refs = refsOf(s);
        const editing = s === host;
        return (
          <li key={s.id} data-slot={s.id} className="text-xs leading-[18px]">
            <span className="flex flex-wrap items-center gap-1.5">
              <KindChip kind={s.kind} />
              <span className="font-semibold text-[var(--bench-ink)]">{s.label}</span>
              <FenceBadge fence={s.fence} />
              {live && nodeId ? (
                <span className="ml-auto">
                  <SlotAction nodeId={nodeId} slot={s} store={live} />
                </span>
              ) : null}
            </span>
            <span className="block break-all font-mono text-[11px] leading-4 text-[var(--bench-ink-3)]">
              {s.id}
            </span>
            <span className="block break-all font-mono text-[11px] leading-4 text-[var(--bench-ink-3)]">
              {refs.length
                ? `${slotWhere(s)} · ${refs.map((r) => r.key).join(", ")}`
                : slotWhere(s)}
            </span>
            {editing && isBudgetGrid(refs.map((r) => r.key)) ? (
              <div data-testid="slot-editors" className="mt-1.5">
                <BudgetTable
                  key={open!.nonce}
                  keys={refs.map((r) => r.key)}
                  store={live!}
                  onClose={live!.closeEditor}
                />
              </div>
            ) : editing && isMoneyGroup(refs.map((r) => r.key)) ? (
              <div data-testid="slot-editors" className="mt-1.5">
                <MoneyTable
                  key={open!.nonce}
                  keys={refs.map((r) => r.key)}
                  store={live!}
                  onClose={live!.closeEditor}
                />
              </div>
            ) : editing ? (
              <div data-testid="slot-editors" className="mt-1.5 flex flex-col gap-1.5">
                {refs.map((r) => {
                  const row = live!.rowOf(r.key);
                  if (!row) return null;
                  // The key opened gets its section; the others in the group open at the top.
                  const section = r.key === open!.key ? (open!.section ?? r.section) : r.section;
                  return (
                    <ContentEditor
                      key={`${row.key}-${open!.nonce}`}
                      row={row}
                      {...(section ? { section } : {})}
                      store={live!}
                      conflict={live!.conflicts.has(row.key)}
                      onClose={live!.closeEditor}
                    />
                  );
                })}
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** How the node ran, as the header's pill says it. */
function statusPill(node: MoeNode, light: NodeLight, solid: boolean): [string, PillTone] {
  if (light.state === "active") return ["running now", "running"];
  if (light.state === "done") {
    const unit = node.type === "tool" || node.type === "model" ? "call" : "row";
    return [`Ran · ${light.rows} ${unit}${light.rows === 1 ? "" : "s"}`, "ran"];
  }
  if (node.lane === "render") return ["on screen", "plain"];
  if (!solid) return ["no record of its own", "plain"];
  return ["not run", "plain"];
}

/** Why a node with no rows has none, in its own words. */
function noRowsWords(node: MoeNode, solid: boolean, light: NodeLight): string {
  if (!solid) {
    if (node.lane === "render" && node.type === "output")
      return "A part of the chat screen: it draws what the nodes before it wrote.";
    if (node.id.startsWith("chat."))
      return "Runs after the turn, in its own request; its record is linked to the turn.";
    return "Keeps no record in a chat turn; its own records show when this run made a file or filed.";
  }
  if (light.state === "active")
    return "Running now; its record arrives when the step ends. The prompt shows as soon as it is in.";
  if (light.state === "done") return "Finished (seen live); its record has not arrived yet.";
  return "Nothing recorded for this part in the run on screen.";
}

function NoRows({ text }: { text: string }) {
  return (
    <p
      data-testid="inspector-no-rows"
      className="rounded-md border border-dashed border-[var(--bench-tile-line)] p-2 text-xs text-[var(--bench-ink-2)]"
    >
      {text}
    </p>
  );
}

/** A model row's prompt and reply: whole when served, else read once from the record. */
function useCallBodies(row: TraceStep | null, source: StepSource | null) {
  const leftOut = row ? bodiesLeftOut(row) : false;
  const whole = useWholeStep(source, row?.seq ?? null, leftOut);
  const step = leftOut ? whole.step : row;
  return {
    detail: step ? stepDetail(step) : null,
    error: whole.error,
    loading: leftOut && !whole.step && !whole.error,
  };
}

function CallPicker({
  calls,
  picked,
  onPick,
}: {
  calls: TraceStep[];
  picked: number;
  onPick: (i: number) => void;
}) {
  if (calls.length < 2) return null;
  return (
    <div
      role="group"
      aria-label="Call"
      className="flex flex-wrap gap-0.5 rounded-lg bg-[var(--bench-seg)] p-[3px]"
    >
      {calls.map((c, i) => (
        <button
          key={c.seq}
          type="button"
          aria-pressed={i === picked}
          onClick={() => onPick(i)}
          className={`h-[26px] flex-1 whitespace-nowrap rounded-md px-1.5 text-xs ${
            i === picked
              ? "bg-white font-semibold text-[var(--bench-accent-ink)]"
              : "bg-transparent"
          }`}
        >
          {`call ${i + 1} · seq ${c.seq}`}
        </button>
      ))}
    </div>
  );
}

export function NodeInspector({
  node,
  source,
  place,
  solid,
  light,
  running = false,
  nodeRows,
  allSteps,
  postRows = [],
  labelOf,
  environment,
  tier,
  tab,
  onTab,
  onShowInSteps,
  onClose,
}: {
  node: MoeNode;
  /** The run on screen's record, for reading a row's bodies when it is opened. */
  source?: StepSource | null;
  /** Its stage and lane in words ("2 · Research", "Fixed code"): registry facts, shown as chips. */
  place?: { stage: string; lane: string };
  /** Writes rows, or this run reached it through its jobs or filings. */
  solid?: boolean;
  light: NodeLight;
  running?: boolean;
  /** This run's rows for the node (the node's own, in the order the record has them). */
  nodeRows: TraceStep[];
  /** All of the run's rows, so a row nests under its parent as it does in the Steps tab. */
  allSteps: TraceStep[] | null;
  /** The node's rows in the post-turn records linked to the run (next questions, reply chips), each with its source. */
  postRows?: Row[];
  /** A node id's label (for the tools it offers). */
  labelOf: (id: string) => string;
  /** The server's environment, when the registry route supplied it. */
  environment: BenchRegistry["environment"];
  /** The run's tier; null when it is not known (a live turn): both tiers are then shown, neither outlined. */
  tier: BenchTier | null;
  /** The tab to show; null: the type's first. */
  tab?: InspectorTab | null;
  onTab?: (tab: InspectorTab) => void;
  onShowInSteps?: () => void;
  onClose: () => void;
}) {
  const isSolid = solid ?? node.records;
  const tabs = TABS_BY_TYPE[node.type];
  const [ownTab, setOwnTab] = useState<InspectorTab | null>(null);
  const active =
    tab && tabs.includes(tab) ? tab : ownTab && tabs.includes(ownTab) ? ownTab : tabs[0]!;
  const pickTab = (t: InspectorTab) => {
    setOwnTab(t);
    onTab?.(t);
  };
  const [pillText, pillTone] = statusPill(node, light, isSolid);
  const store = useContentStoreContext();
  const storeReady = store?.status === "ready";
  // The keys that feed this node's calls: its content slots that have one.
  const feeding = storeReady
    ? node.slots.filter((s) => slotEditing(node.id, s, store!.slotKeys) === "editable")
    : [];
  const ts = TYPE_STYLE[node.type];

  // The node's rows, rebuilt only when the record or the node's rows change (not on every render of the map).
  const seqKey = nodeRows.map((r) => r.seq).join(",");
  const base = allSteps ?? nodeRows;
  const all = useMemo(() => rowsFromSteps(base, source ?? null), [base, source]);
  const rows = useMemo(() => {
    const seqs = new Set(seqKey ? seqKey.split(",").map(Number) : []);
    return all.filter((r) => r.seq !== null && seqs.has(r.seq));
  }, [all, seqKey]);
  // The node's model calls: model rows, the answer's write rows, and any row that kept a prompt or a reply.
  const calls = useMemo(
    () =>
      nodeRows.filter(
        (r) =>
          r.kind === "model" ||
          r.kind === "write" ||
          !!r.prompt ||
          !!r.reply ||
          !!r.bodies?.prompt ||
          !!r.bodies?.reply
      ),
    [nodeRows]
  );
  const [pickedCall, setPickedCall] = useState<number | null>(null);
  const callIndex = pickedCall ?? calls.length - 1;
  const call = calls[callIndex] ?? null;
  const bodies = useCallBodies(
    active === "Prompt" || active === "Reply" || (active === "Tools" && node.type === "model")
      ? call
      : null,
    source ?? null
  );
  const noRows = noRowsWords(node, isSolid, light);

  const callBody = (what: "prompt" | "reply") => {
    if (!call) return <NoRows text={noRows} />;
    if (bodies.error) return <Banner tone="red">{bodies.error}</Banner>;
    if (bodies.loading)
      return <p className="text-xs text-[var(--bench-ink-3)]">Reading the record…</p>;
    const part = what === "prompt" ? bodies.detail?.prompt : bodies.detail?.reply;
    if (!part)
      return (
        <Banner tone="amber">
          Not recorded on this service: prompt and reply aren&apos;t kept. Slots and models still
          show.
        </Banner>
      );
    return what === "prompt" ? (
      <PromptMessages prompt={bodies.detail!.prompt!} />
    ) : (
      <ReplyView reply={bodies.detail!.reply!} />
    );
  };

  let body: React.ReactNode = null;
  if (active === "Prompt" && node.type === "skill") {
    body = (
      <Section title="Prompt">
        <Mono>{node.path}</Mono>
        {storeReady ? null : (
          <NeedsApi n="4">The skill text and its sections: GET /content?slot=skill:…</NeedsApi>
        )}
        <SlotList slots={node.slots.filter((s) => s.kind === "skill")} nodeId={node.id} />
      </Section>
    );
  } else if (active === "Prompt") {
    body = (
      <Section title="Prompt" right={call ? <Mono>{`seq ${call.seq}`}</Mono> : null}>
        <CallPicker calls={calls} picked={callIndex} onPick={setPickedCall} />
        {running && light.state === "active" ? (
          <Banner tone="amber">
            Running now; its record arrives when the step ends. The prompt shows as soon as it is
            in.
          </Banner>
        ) : null}
        {callBody("prompt")}
        {feeding.length > 0 ? (
          <div data-testid="prompt-feeds" className="flex flex-col gap-1.5">
            <div className="mt-1 text-xs font-semibold text-[var(--bench-ink-3)]">
              {SLOT_COPY.feeds}
            </div>
            <SlotList slots={feeding} nodeId={node.id} />
          </div>
        ) : null}
      </Section>
    );
  } else if (active === "Reply" && node.type === "output") {
    body = (
      <Section title="Reply · as rendered" right={<Mono>{node.id}</Mono>}>
        {isSolid && light.rows > 0 ? null : <NoRows text={noRows} />}
        <p className="text-xs text-[var(--bench-ink-2)]">
          The parts of the chat this node draws, and the slot each comes from. Click the part in the
          docked chat to open it here.
        </p>
        <div className="rounded-md border border-[var(--bench-line)] text-xs">
          {node.slots.map((s, i) => (
            <div
              key={s.id}
              className={`flex items-center gap-1.5 px-2 py-1.5 ${i ? "border-t border-[var(--bench-line)]" : ""}`}
            >
              <span className="flex-1">{s.label}</span>
              <span className="font-mono text-[var(--bench-ink-2)]">{s.id}</span>
              <FenceBadge fence={s.fence} />
            </div>
          ))}
        </div>
      </Section>
    );
  } else if (active === "Reply") {
    body = (
      <Section title="Reply" right={call ? <Mono>{`seq ${call.seq}`}</Mono> : null}>
        <CallPicker calls={calls} picked={callIndex} onPick={setPickedCall} />
        {callBody("reply")}
      </Section>
    );
  } else if (active === "Code") {
    const last = nodeRows[nodeRows.length - 1];
    body = (
      <Section title="Code">
        <dl className="m-0 grid grid-cols-[72px_1fr] gap-x-2.5 gap-y-1.5 text-xs leading-[18px]">
          <dt className="text-[var(--bench-ink-3)]">Code</dt>
          <dd className="m-0 break-all font-mono">{node.path}</dd>
          <dt className="text-[var(--bench-ink-3)]">Records</dt>
          <dd className="m-0">
            {isSolid
              ? last
                ? `Yes · kind ${last.kind} · seq ${last.seq}`
                : "Yes · nothing in the run on screen"
              : "No record of its own"}
          </dd>
          {last && last.input !== null && last.input !== undefined ? (
            <>
              <dt className="text-[var(--bench-ink-3)]">input</dt>
              <dd className="m-0 min-w-0">
                <ValueView value={last.input} />
              </dd>
            </>
          ) : null}
          {last && last.output !== null && last.output !== undefined ? (
            <>
              <dt className="text-[var(--bench-ink-3)]">output</dt>
              <dd className="m-0 min-w-0">
                <ValueView value={last.output} />
              </dd>
            </>
          ) : null}
        </dl>
        <CodeSlots slots={node.slots} />
      </Section>
    );
  } else if (active === "Model") {
    body = (
      <Section title="Model" right={node.role ? <Mono>{`config:model.${node.role}`}</Mono> : null}>
        {!node.role ? (
          <p className="text-xs text-[var(--bench-ink-3)]">No model role.</p>
        ) : !environment ? (
          <p className="text-xs text-[var(--bench-ink-3)]">environment unknown</p>
        ) : (
          (["casual", "serious"] as const).map((t) => {
            const picks = environment.tiers[t] as Record<string, BenchRegistryModel | undefined>;
            const m = picks[node.role!];
            return (
              <div
                key={t}
                data-testid={`model-tier-${t}`}
                className={`grid grid-cols-[60px_1fr] items-center gap-2 rounded-md px-2 py-1.5 text-xs ${
                  tier === t
                    ? "border-[1.5px] border-[var(--bench-accent)]"
                    : "border border-[var(--bench-line)]"
                }`}
              >
                <b className="font-semibold capitalize">{t}</b>
                <span>
                  {m ? (
                    <>
                      {m.label}{" "}
                      <span className="text-[var(--bench-ink-3)]">{`on ${m.host ?? "no live host"}`}</span>
                    </>
                  ) : (
                    <span className="text-[var(--bench-ink-3)]">
                      {node.role === "image" ? "fixed image reader" : "not set"}
                    </span>
                  )}
                </span>
              </div>
            );
          })
        )}
        {light.model ? (
          <p className="text-xs text-[var(--bench-ink-3)]">
            {`Last call: ${light.model}${light.host ? ` on ${light.host}` : ""}`}
          </p>
        ) : null}
      </Section>
    );
  } else if (active === "Tools" && node.type === "model") {
    const recorded = bodies.detail?.prompt;
    const offers = recorded?.toolOffers;
    body = (
      <Section title="Tools" right={call ? <Mono>{`seq ${call.seq}`}</Mono> : null}>
        <CallPicker calls={calls} picked={callIndex} onPick={setPickedCall} />
        {call && bodies.loading ? (
          <p className="text-xs text-[var(--bench-ink-3)]">Reading the record…</p>
        ) : null}
        {call && bodies.error ? <Banner tone="red">{bodies.error}</Banner> : null}
        {offers?.length || recorded?.capabilities ? (
          <ToolOffersView prompt={recorded!} />
        ) : call && !bodies.loading && !bodies.error ? (
          <p className="text-xs text-[var(--bench-ink-3)]">
            This call has no recorded tool specs (an older row, or none were offered). Registry
            names below.
          </p>
        ) : null}
        {!offers?.length ? (
          node.tools?.length ? (
            <div className="flex flex-wrap gap-1">
              {node.tools.map((t) => (
                <span
                  key={t}
                  className="rounded px-1.5 font-mono text-xs leading-[18px]"
                  style={{
                    border: `1px solid ${TYPE_STYLE.tool.border}`,
                    background: TYPE_STYLE.tool.fill,
                  }}
                >
                  {labelOf(t)}
                </span>
              ))}
            </div>
          ) : !call ? (
            <p className="text-xs text-[var(--bench-ink-3)]">Offers no tools.</p>
          ) : null
        ) : null}
        {node.skills?.length ? (
          <>
            <div className="mt-1 text-xs font-semibold text-[var(--bench-ink-3)]">
              Skills it loads
            </div>
            <ul className="font-mono text-xs">
              {node.skills.map((s) => (
                <li key={s} className="break-all">
                  {s}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </Section>
    );
  } else if (active === "Tools") {
    const toolRows = nodeRows.slice(-8);
    body = (
      <Section
        title="Tools · args and result"
        right={
          <Mono>{`${nodeRows.length} ${nodeRows.length === 1 ? "call" : "calls"} in this run`}</Mono>
        }
      >
        {node.id === "tool.make_file" ? (
          <p className="text-xs">
            <span className="text-[var(--bench-ink-3)]">XLSX files: </span>
            {environment
              ? environment.tools.xlsx
                ? "Offered here"
                : "Not offered here"
              : "environment unknown"}
          </p>
        ) : null}
        {toolRows.length === 0 ? <NoRows text={noRows} /> : null}
        {toolRows.map((r) => {
          const d = stepDetail(r);
          const bad = d.decision && d.decision.verdict !== "pass";
          return (
            <div
              key={r.seq}
              data-testid="tool-call"
              className={`flex flex-col gap-1.5 rounded-lg border p-2.5 ${
                bad ? "border-[var(--bench-red-line)]" : "border-[var(--bench-line)]"
              }`}
            >
              <div className="flex items-center gap-1.5 text-xs">
                <b className="font-semibold">{`seq ${r.seq}`}</b>
                <span className="min-w-0 flex-1 truncate text-[var(--bench-ink-2)]">{r.label}</span>
                {d.decision ? (
                  <Pill tone={bad ? "failed" : "ran"}>{d.decision.verdict}</Pill>
                ) : null}
              </div>
              {d.toolArgs !== null ? (
                <>
                  <div className="text-xs font-semibold uppercase tracking-[0.05em] text-[var(--bench-ink-3)]">
                    toolArgs
                  </div>
                  <pre className={PRE}>{pretty(d.toolArgs)}</pre>
                </>
              ) : null}
              {d.toolResult !== null ? (
                <>
                  <div className="text-xs font-semibold uppercase tracking-[0.05em] text-[var(--bench-ink-3)]">
                    toolResult
                  </div>
                  <pre className={PRE}>{pretty(d.toolResult)}</pre>
                </>
              ) : r.bodies?.toolResult ? (
                <p className="text-xs text-[var(--bench-ink-3)]">
                  The result is in the full record (Runs tab).
                </p>
              ) : null}
              {d.decision ? <DecisionLine decision={d.decision} /> : null}
            </div>
          );
        })}
        {onShowInSteps && nodeRows.length > 0 ? (
          <button type="button" onClick={onShowInSteps} className={btnClass("secondary", true)}>
            Show these in Steps
          </button>
        ) : null}
      </Section>
    );
  } else if (active === "Slots") {
    body = (
      <Section
        title={
          storeReady ? `Parts (${node.slots.length})` : `Parts (${node.slots.length}) · read-only`
        }
      >
        <p className="m-0 text-xs text-[var(--bench-ink-3)]">{TERM_HINTS.parts}</p>
        <SlotList slots={node.slots} nodeId={node.id} />
        {storeReady && node.slots.some((s) => s.fence !== "content") ? (
          <NeedsApi n="13b">{SLOT_COPY.handToAgentNeeds}</NeedsApi>
        ) : null}
      </Section>
    );
  } else if (active === "Evals") {
    body = (
      <Section title="Evals">
        <NeedsApi n="5">Which eval cases check this node (node → eval cases).</NeedsApi>
      </Section>
    );
  } else if (active === "Runs") {
    body = (
      <Section
        title="Runs"
        right={
          onShowInSteps && rows.length > 0 ? (
            <button type="button" onClick={onShowInSteps} className={btnClass("secondary", true)}>
              Show in Steps
            </button>
          ) : null
        }
      >
        {(!isSolid || light.rows === 0) && postRows.length === 0 ? (
          <NoRows text={noRows} />
        ) : (
          <p data-testid="inspector-totals" className="text-xs">
            {`${light.rows} ${light.rows === 1 ? "row" : "rows"} · ${formatMs(light.ms)} · ${formatUsd(light.usd)}`}
            {light.tokensIn + light.tokensOut > 0
              ? ` · ${(light.tokensIn + light.tokensOut).toLocaleString()} tokens`
              : ""}
            {light.model ? (
              <span className="text-[var(--bench-ink-3)]">{` · last model ${light.model}${light.host ? ` on ${light.host}` : ""}`}</span>
            ) : null}
          </p>
        )}
        {postRows.length > 0 ? (
          <div data-testid="inspector-post-rows" className="flex flex-col gap-1.5">
            <p className="text-xs text-[var(--bench-ink-2)]">
              After the turn, in its own request (linked to the turn); open a row for its prompt and
              reply.
            </p>
            <StepsTable rows={postRows} compact />
          </div>
        ) : null}
        {rows.length > 0 ? <StepsTable rows={rows} compact /> : null}
      </Section>
    );
  }

  return (
    <section
      aria-label="Node inspector"
      data-testid="node-inspector"
      className="box-border flex w-[360px] flex-none flex-col gap-3 self-start rounded-[10px] border border-[var(--bench-line)] bg-white p-3.5 text-[var(--bench-ink)]"
    >
      <div className="flex items-start gap-2">
        <TypeSwatch type={node.type} w={28} h={24} />
        <div className="min-w-0 flex-1">
          <h2 className="m-0 text-[17px] font-semibold leading-6">{node.label}</h2>
          <Mono className="break-all">{node.id}</Mono>
        </div>
        <Pill tone={pillTone} data-testid="inspector-state">
          {pillText}
        </Pill>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="inline-flex h-[26px] w-[26px] flex-none items-center justify-center rounded-md border border-[var(--bench-tile-line)] bg-white text-[var(--bench-ink-2)] hover:bg-[var(--bench-ground)]"
        >
          <Icon name="x" size={12} />
        </button>
      </div>
      <div data-testid="inspector-place" className="flex flex-wrap gap-1.5">
        <Pill data-testid="inspector-type">
          <span style={{ color: ts.ink }}>
            <Icon name={node.type} size={12} />
          </span>
          {TYPE_NAME[node.type] ?? node.type}
        </Pill>
        {place ? <Pill>{place.stage}</Pill> : null}
        {place ? <Pill>{place.lane}</Pill> : null}
      </div>
      <p className="m-0 text-[13px] leading-[19px] text-[var(--bench-ink-2)]">{node.what}</p>
      <div
        role="tablist"
        aria-label="Inspector"
        className="flex flex-wrap border-b border-[var(--bench-line)]"
      >
        {tabs.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={t === active}
            data-tab={t}
            onClick={() => pickTab(t)}
            className={`-mb-px h-8 whitespace-nowrap border-b-2 px-[7px] text-xs ${
              t === active
                ? "border-[var(--bench-accent)] font-semibold text-[var(--bench-ink)]"
                : "border-transparent font-medium text-[var(--bench-ink-3)] hover:text-[var(--bench-ink)]"
            }`}
          >
            {inspectorTabWords(t)}
          </button>
        ))}
      </div>
      {body}
    </section>
  );
}
