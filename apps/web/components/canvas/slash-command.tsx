"use client";

import { useState, useEffect, useCallback } from "react";
import { Extension, type Editor, type Range } from "@tiptap/react";
import { Suggestion, type SuggestionProps, type SuggestionKeyDownProps } from "@tiptap/suggestion";
import { createPortal } from "react-dom";
import { BarChart3, FileText, Image as ImageIcon, Lightbulb, Search, Table2 } from "lucide-react";
import { COMMAND_COPY, commandsFor, type CommandHave } from "@simplesurface/shared";

export interface SlashCommandItem {
  id: string;
  label: string;
  description: string;
  icon: React.ReactNode;
  action: () => void;
}

const ICONS: Readonly<Record<string, React.ReactNode>> = {
  web: <Search size={14} />,
  insert_table: <Table2 size={14} />,
  chart: <BarChart3 size={14} />,
  picture: <ImageIcon size={14} />,
  summarize: <FileText size={14} />,
  expand: <Lightbulb size={14} />,
};

/**
 * The text block's "/" menu reads the shared commands list (commands.ts): the same words as everywhere else, and a
 * command only shows when the block has what it needs. Ask commands put a sentence in Moe's box (the analyst presses
 * Send); Insert table adds a block directly. "Ask Moe" is not here on purpose: Moe has two canonical entries, the
 * floating palette and the block's hover toolbar.
 */
export function itemsFor(have: CommandHave, onAction: (id: string) => void): SlashCommandItem[] {
  return commandsFor("canvas.slash", have).map((cmd) => ({
    id: cmd.id,
    label: COMMAND_COPY[cmd.id]!.label,
    description: COMMAND_COPY[cmd.id]!.hint,
    icon: ICONS[cmd.id],
    action: () => onAction(cmd.id),
  }));
}

/** The table block nearest to a text block, if the canvas has one: what the chart command is about. */
export function nearestTableTitle(
  blocks: readonly { type: string; x: number; y: number; data?: unknown }[],
  from: { x: number; y: number }
): string | null {
  const tables = blocks.filter((b) => b.type === "table");
  if (tables.length === 0) return null;
  const dist = (b: { x: number; y: number }) => Math.hypot(b.x - from.x, b.y - from.y);
  const nearest = tables.reduce((best, b) => (dist(b) < dist(best) ? b : best));
  return (nearest.data as { title?: string } | undefined)?.title?.trim() || "Table";
}

interface SlashMenuProps {
  items: SlashCommandItem[];
  selectedIndex: number;
  onSelect: (item: SlashCommandItem) => void;
  position: { top: number; left: number } | null;
}

function SlashMenu({ items, selectedIndex, onSelect, position }: SlashMenuProps) {
  if (!position || items.length === 0) return null;

  return createPortal(
    <div
      className="fixed z-50 bg-paper-white border border-paper-parchment rounded-md shadow-elevation-2 py-1 min-w-[200px] max-h-[240px] overflow-y-auto"
      style={{ top: position.top, left: position.left }}
    >
      {items.map((item, i) => (
        <button
          key={item.id}
          onClick={() => onSelect(item)}
          className={`w-full flex items-center gap-2.5 px-3 py-1.5 text-left transition-all duration-fast ${
            i === selectedIndex
              ? "bg-paper-sand text-ink-black"
              : "text-ink-medium hover:bg-paper-sand hover:text-ink-dark"
          }`}
        >
          <span className="w-5 h-5 flex items-center justify-center flex-shrink-0">
            {item.icon}
          </span>
          <div>
            <div className="text-[13px] font-medium">{item.label}</div>
            <div className="text-[11px] text-ink-light">{item.description}</div>
          </div>
        </button>
      ))}
    </div>,
    document.body
  );
}

/**
 * Hook that manages the slash command state for a Tiptap editor.
 * Returns the extension config and the menu component to render.
 */
export function useSlashCommand(onAction: (actionId: string) => void, getHave: () => CommandHave) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const allItems = itemsFor(getHave(), onAction);
  const filteredItems = query
    ? allItems.filter((item) => item.label.toLowerCase().includes(query.toLowerCase()))
    : allItems;

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  const onSelect = useCallback((item: SlashCommandItem) => {
    item.action();
    setIsOpen(false);
  }, []);

  const slashCommandExtension = Extension.create({
    name: "slashCommand",
    addProseMirrorPlugins() {
      return [
        Suggestion({
          editor: this.editor,
          char: "/",
          startOfLine: false,
          command: ({
            editor,
            range,
            props,
          }: {
            editor: Editor;
            range: Range;
            props: SlashCommandItem;
          }) => {
            editor.chain().focus().deleteRange(range).run();
            props.action();
          },
          items: ({ query: q }: { query: string }) => {
            setQuery(q);
            const items = q
              ? allItems.filter((item) => item.label.toLowerCase().includes(q.toLowerCase()))
              : allItems;
            return items;
          },
          render: () => {
            return {
              onStart: (props: SuggestionProps) => {
                setIsOpen(true);
                setQuery("");
                setSelectedIndex(0);
                if (props.clientRect) {
                  const rect = props.clientRect();
                  if (rect) {
                    setPosition({ top: rect.bottom + 4, left: rect.left });
                  }
                }
              },
              onUpdate: (props: SuggestionProps) => {
                if (props.clientRect) {
                  const rect = props.clientRect();
                  if (rect) {
                    setPosition({ top: rect.bottom + 4, left: rect.left });
                  }
                }
              },
              onKeyDown: (props: SuggestionKeyDownProps) => {
                if (props.event.key === "ArrowDown") {
                  setSelectedIndex((prev) => (prev < filteredItems.length - 1 ? prev + 1 : 0));
                  return true;
                }
                if (props.event.key === "ArrowUp") {
                  setSelectedIndex((prev) => (prev > 0 ? prev - 1 : filteredItems.length - 1));
                  return true;
                }
                if (props.event.key === "Enter") {
                  const item = filteredItems[selectedIndex];
                  if (item) {
                    onSelect(item);
                  }
                  return true;
                }
                if (props.event.key === "Escape") {
                  setIsOpen(false);
                  return true;
                }
                return false;
              },
              onExit: () => {
                setIsOpen(false);
                setPosition(null);
              },
            };
          },
        }),
      ];
    },
  });

  const menu = isOpen ? (
    <SlashMenu
      items={filteredItems}
      selectedIndex={selectedIndex}
      onSelect={onSelect}
      position={position}
    />
  ) : null;

  return { slashCommandExtension, menu };
}
