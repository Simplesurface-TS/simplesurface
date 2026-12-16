"use client";

/**
 * MoeMentionMenu — the composer drawer for Moe controls.
 *
 * The chevron opens durable run controls, while "@" can still summon the
 * same surface from the keyboard. Its groups are named by MENTION_COPY and
 * offered by the shared commands list (commands.ts, surface "mention"):
 *
 *   - Files            — add a file Moe reads with the next message.
 *   - Answers          — this chat's finished answers; a pick inserts a plain
 *     phrase (the answer "…") that Moe resolves itself.
 *   - Simpledoc parts  — the headings of the OPEN simpledoc, the same way.
 *   - Tools            — run a BYO connector inline. Parent opens the param
 *     strip above the composer. (Direct run, outside this spec's commands.)
 *
 * Model governance (2026-08-13 CEO ruling) — Moe's model is admin-set, not
 * user-chosen; the Models group this menu used to carry (behind a dark
 * `MODEL_CONTROLS_ENABLED` flag) was deleted, not re-flagged. Model choice
 * now only exists for Agents, configured in Studio.
 *
 * Wave 1 — @-Files lists every workspace file Moe can read (shared
 * `fileKind`: PDF, Word, PowerPoint, Excel/CSV/TSV/JSON, text, markdown,
 * simple.docs). Picking one adds it to the files Moe reads with the next
 * message (a chip above the composer); several can be picked.
 *
 * Keyboard / visual register: ArrowUp/Down
 * move a flat cursor, Enter selects, Esc closes, type-to-filter narrows,
 * click-outside dismisses. Only one of the "/" or "@" menus is open at a
 * time (the parent closes the other when opening one).
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, FileText, Quote, Search, Wrench } from "lucide-react";
import { cn } from "@simplesurface/ui";
import {
  COMMAND_COPY,
  MENTION_COPY,
  commandsFor,
  fileKind,
  fillAsk,
  type ConnectorSummary,
} from "@simplesurface/shared";
import { useConnectors } from "@/lib/moe-studio/use-connectors";
import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { isSimpleDocOpen } from "@/components/moe/update/targets";
import { readOpenParts } from "@/components/workspace/simpledoc/open-parts";

/** Why the menu closed: Escape, a click outside it, or a row being picked. */
type MoeMentionCloseReason = "escape" | "outside" | "pick";

/** Group keys, in display order. */
type MentionGroup = (typeof MENTION_COPY.groups)[keyof typeof MENTION_COPY.groups];

const GROUPS = MENTION_COPY.groups;
const GROUP_ORDER: readonly MentionGroup[] = [
  GROUPS.files,
  GROUPS.answers,
  GROUPS.parts,
  GROUPS.tools,
];

interface MentionItem {
  /** Stable id for React keys + cursor identity. */
  id: string;
  group: MentionGroup;
  label: string;
  sublabel?: string;
  icon: ReactNode;
  /** True for the currently-active model/tool state (renders a check). */
  active?: boolean;
  /** Performs the action (the caller closes the menu after). */
  run: () => void;
}

export interface MoeMentionMenuProps {
  /** Workspace the menu reads docs/connectors for. */
  workspaceId: string;
  /**
   * Run a connector tool DIRECTLY from the composer. Parent opens the
   * inline parameter strip above the textarea (same as the "/" menu).
   */
  onPickConnector: (connector: ConnectorSummary) => void;
  /**
   * Add a document to the files Moe reads with the next message (@-Files). The parent stages it as a chip and
   * sends its id in the run's `documentIds`.
   */
  onPickDocument: (doc: { id: string; title: string }) => void;
  /** This chat's finished answers, newest first, by title (mention-targets.ts). */
  answers: readonly string[];
  /** A pick of an answer or a simpledoc part: the plain phrase to put in the message box. */
  onPickPhrase: (phrase: string) => void;
  /**
   * Close the menu (Escape, click-outside, or after any selection). The reason lets the parent hand focus back to the
   * message box after Escape or a pick, but leave it alone when the user clicked somewhere else on purpose.
   */
  onClose: (reason: MoeMentionCloseReason) => void;
}

export function MoeMentionMenu({
  workspaceId,
  onPickConnector,
  onPickDocument,
  answers,
  onPickPhrase,
  onClose,
}: MoeMentionMenuProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);

  const { connectors } = useConnectors();
  // @-Files — the workspace's loaded documents (id + title). Reading the
  // map keeps this in sync as docs load / rename without a separate fetch.
  const docsById = useDocumentStore((s) => s.docsById);
  const activeDocumentId = useDocumentStore((s) => s.activeDocumentId);
  const docPanelOpen = useWorkspaceStore((s) => s.docPanelOpen);

  // `workspaceId` isn't read directly here (the connector/agent hooks are
  // already workspace-scoped by the page), but it's part of the menu's
  // contract — keep it referenced so the prop stays honest and lint doesn't
  // flag it.
  void workspaceId;

  const items: MentionItem[] = useMemo(() => {
    const out: MentionItem[] = [];
    const openSimpledoc = isSimpleDocOpen({ docsById, activeDocumentId, docPanelOpen });
    const parts = openSimpledoc && activeDocumentId ? readOpenParts(activeDocumentId) : [];
    const offered = new Set(
      commandsFor("mention", { thread: answers.length > 0, simpledoc: parts.length > 0 }).map(
        (cmd) => cmd.id
      )
    );

    // @-Files — every document Moe has a reader for, the open one first, then the rest by title. A file
    // with no reader (an image, a zip) is left out rather than offered and then not read.
    const docs = Object.values(docsById).filter(
      (d) => fileKind(d.format, d.mimeType ?? "", d.title ?? "") !== null
    );
    docs.sort((a, b) => {
      if (a.id === activeDocumentId) return -1;
      if (b.id === activeDocumentId) return 1;
      return a.title.localeCompare(b.title);
    });
    for (const doc of docs) {
      out.push({
        id: `doc:${doc.id}`,
        group: GROUPS.files,
        label: doc.title || "Untitled",
        sublabel: doc.id === activeDocumentId ? "Currently open" : undefined,
        icon: <FileText size={13} className="text-ink-medium" />,
        run: () => onPickDocument({ id: doc.id, title: doc.title || "Untitled" }),
      });
    }

    // @-Answers and @-Simpledoc parts — a plain phrase; Moe finds the answer or the part itself.
    const phrases = [
      { command: "mention_answers", group: GROUPS.answers, titles: answers },
      { command: "mention_parts", group: GROUPS.parts, titles: parts },
    ] as const;
    for (const { command, group, titles } of phrases) {
      if (!offered.has(command)) continue;
      titles.forEach((title, index) => {
        out.push({
          id: `${command}:${index}`,
          group,
          label: title,
          icon: <Quote size={13} className="text-ink-medium" />,
          run: () => onPickPhrase(fillAsk(COMMAND_COPY[command]!.ask!, { title })),
        });
      });
    }

    for (const connector of connectors) {
      out.push({
        id: `tool:${connector.id}`,
        group: GROUPS.tools,
        label: connector.name,
        sublabel: connector.description,
        icon: <Wrench size={13} className="text-ink-medium" />,
        run: () => onPickConnector(connector),
      });
    }

    return out;
  }, [
    connectors,
    docsById,
    activeDocumentId,
    docPanelOpen,
    answers,
    onPickConnector,
    onPickDocument,
    onPickPhrase,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) => i.label.toLowerCase().includes(q) || (i.sublabel?.toLowerCase().includes(q) ?? false)
    );
  }, [items, query]);

  const grouped = useMemo(() => {
    const groups = {} as Record<MentionGroup, MentionItem[]>;
    for (const g of GROUP_ORDER) groups[g] = [];
    for (const item of filtered) groups[item.group].push(item);
    return groups;
  }, [filtered]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (cursor >= filtered.length) setCursor(0);
  }, [filtered, cursor]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (!rootRef.current) return;
      const target = e.target as Node | null;
      if (target && !rootRef.current.contains(target)) onClose("outside");
    };
    window.addEventListener("mousedown", handler);
    return () => window.removeEventListener("mousedown", handler);
  }, [onClose]);

  const totalItems = filtered.length;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as Node | null;
      if (!rootRef.current || !target || !rootRef.current.contains(target)) {
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setCursor((c) => Math.min(c + 1, totalItems - 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setCursor((c) => Math.max(c - 1, 0));
      } else if (e.key === "Enter") {
        e.preventDefault();
        const item = filtered[cursor];
        if (item) {
          item.run();
          onClose("pick");
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, totalItems, filtered, cursor]);

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      ref={rootRef}
      role="dialog"
      aria-label="Moe mentions"
      data-testid="moe-mention-menu"
      // Escape closes this menu and nothing else. It is handled here, and stopped, because left to bubble it reaches
      // the Moe panel's own Escape handler, which would close the whole panel with it.
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onClose("escape");
      }}
      className={cn(
        "w-full max-w-[480px] min-w-0",
        "max-h-[min(60vh,420px)] overflow-hidden",
        "bg-paper-white border border-paper-parchment rounded-lg shadow-lg",
        "flex flex-col"
      )}
    >
      <div className="flex items-center gap-2 px-3 py-2 border-b border-paper-parchment flex-shrink-0">
        <Search size={13} className="text-ink-light flex-shrink-0" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(0);
          }}
          placeholder={MENTION_COPY.placeholder}
          data-testid="moe-mention-menu-input"
          aria-label="Filter Moe mentions"
          className="flex-1 bg-transparent outline-none text-[13px] text-ink-black placeholder:text-ink-light"
        />
      </div>

      <div role="listbox" aria-label="Moe mentions" className="flex-1 overflow-y-auto py-1">
        {totalItems === 0 ? (
          <div data-testid="moe-mention-menu-empty" className="px-3 py-4">
            <p className="text-[12px] text-ink-medium">
              {query.trim()
                ? "No matches. Try a different search."
                : "Nothing to add yet. Files, answers and tools appear here as they load."}
            </p>
          </div>
        ) : (
          GROUP_ORDER.filter((g) => grouped[g].length > 0).map((groupKey) => (
            <div key={groupKey} data-testid={`moe-mention-menu-group-${groupKey}`}>
              <div className="px-3 py-1 text-[10px] font-medium uppercase tracking-wider text-ink-light">
                {groupKey}
              </div>
              {grouped[groupKey].map((item) => {
                const indexInFlat = filtered.indexOf(item);
                const isActive = cursor === indexInFlat;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    data-testid="moe-mention-menu-row"
                    data-mention-id={item.id}
                    aria-selected={isActive}
                    onMouseEnter={() => setCursor(indexInFlat)}
                    onClick={() => {
                      item.run();
                      onClose("pick");
                    }}
                    className={cn(
                      "w-full flex items-center gap-2.5 px-3 py-1.5 text-left",
                      "transition-colors duration-fast cursor-pointer",
                      "focus-visible:outline-none",
                      isActive ? "bg-paper-sand" : "hover:bg-paper-sand/50"
                    )}
                  >
                    <span className="flex-shrink-0">{item.icon}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] text-ink-black truncate">
                        {item.label}
                      </span>
                      {item.sublabel && (
                        <span className="block text-[11px] text-ink-medium truncate">
                          {item.sublabel}
                        </span>
                      )}
                    </span>
                    {item.active && (
                      <Check
                        size={13}
                        className="flex-shrink-0 text-accent-amber-dark"
                        aria-label="Active"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-1.5 border-t border-paper-parchment text-[10px] text-ink-light flex-shrink-0">
        <span className="whitespace-nowrap">
          <kbd className="font-mono bg-paper-sand px-1 rounded-sm">↑</kbd>{" "}
          <kbd className="font-mono bg-paper-sand px-1 rounded-sm">↓</kbd> navigate
        </span>
        <span className="whitespace-nowrap">
          <kbd className="font-mono bg-paper-sand px-1 rounded-sm">Enter</kbd> select ·{" "}
          <kbd className="font-mono bg-paper-sand px-1 rounded-sm">Esc</kbd> close
        </span>
      </div>
    </div>
  );
}
