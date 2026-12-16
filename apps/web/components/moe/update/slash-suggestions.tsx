"use client";

/**
 * SlashSuggestions — the chat's "/" list. Passive: it takes no focus and no keys of its own (the composer moves the
 * highlight and picks with Tab or a click), and a press on a row keeps the caret in the message box.
 */
import { cn } from "@simplesurface/ui";
import { COMMAND_COPY, type Command } from "@simplesurface/shared";

export interface SlashSuggestionsProps {
  commands: readonly Command[];
  active: number;
  onPick: (command: Command) => void;
}

export function SlashSuggestions({ commands, active, onPick }: SlashSuggestionsProps) {
  if (commands.length === 0) return null;
  return (
    <div
      role="listbox"
      aria-label="Commands"
      data-testid="moe-slash-suggestions"
      className="w-full max-w-[480px] min-w-0 max-h-[min(60vh,420px)] overflow-y-auto py-1 bg-paper-white border border-paper-parchment rounded-lg shadow-lg"
    >
      {commands.map((cmd, index) => {
        const copy = COMMAND_COPY[cmd.id]!;
        return (
          <button
            key={cmd.id}
            type="button"
            role="option"
            tabIndex={-1}
            data-testid="moe-slash-suggestion-row"
            data-command={cmd.id}
            aria-selected={index === active}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(cmd)}
            className={cn(
              "w-full flex flex-col px-3 py-1.5 text-left transition-colors duration-fast cursor-pointer",
              index === active ? "bg-paper-sand" : "hover:bg-paper-sand/50"
            )}
          >
            <span className="block text-[13px] text-ink-black truncate">{copy.label}</span>
            <span className="block text-[11px] text-ink-medium truncate">{copy.hint}</span>
          </button>
        );
      })}
    </div>
  );
}
