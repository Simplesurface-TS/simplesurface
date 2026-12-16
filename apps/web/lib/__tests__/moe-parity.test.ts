/**
 * H3: the parity table (shared moe/parity.ts) covers every action the screen renders, so Moe is told what it can do
 * with a tool and what it cannot. The labels are read from the components' source: adding a palette item, a
 * right-click entry, a block-menu entry, a selection-toolbar button, a byline action or a chat picture action without
 * a row fails here; so does a row whose label the screen no longer shows.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  COMMANDS,
  COMMAND_COPY,
  MENTION_COPY,
  PALETTE_COPY,
  PARITY_ROWS,
  SHORTCUT_COPY,
  commandsFor,
  type CommandSurface,
  type ParitySurface,
} from "@simplesurface/shared";

const WEB = path.resolve(__dirname, "..", "..");
const src = (rel: string) => fs.readFileSync(path.join(WEB, rel), "utf8");
const all = (text: string, re: RegExp) => [...text.matchAll(re)].map((m) => m[1]!.trim());

/** The labels each surface renders, read from its component. */
function rendered(): Record<
  Exclude<ParitySurface, "canvas.block" | "simpledoc" | "files" | CommandSurface>,
  string[]
> {
  const palette = src("components/workspace/floating-palette.tsx");
  const items = /const paletteItems: PaletteItem\[\] = \[([\s\S]*?)\n\];/.exec(palette)?.[1] ?? "";
  const files = /const fileItems: FileItem\[\] = \[([\s\S]*?)\n\];/.exec(palette)?.[1] ?? "";
  const pane = src("components/workspace/canvas-area.tsx");
  const menu = src("components/canvas/block-context-menu.tsx");
  const selection = src("components/canvas/multi-select-toolbar.tsx");
  const byline = src("components/moe/lead/answer-byline.tsx");
  const actions = /export function AnswerActions[\s\S]*?\n}\n/.exec(byline)?.[0] ?? "";
  const putOnCanvas = src("components/workspace/moe-put-on-canvas-button.tsx");
  const images = src("components/moe/images/chat-images.tsx");
  const copy = /export const CHAT_IMAGE_COPY = \{([\s\S]*?)\}/.exec(images)?.[1] ?? "";
  return {
    "canvas.palette": [...all(items, /title: "([^"]+)"/g), ...all(files, /label: "([^"]+)"/g)],
    "canvas.pane_menu": all(pane, /<span>(Add [^<]+)<\/span>/g),
    "canvas.block_menu": [
      ...all(menu, /role="menuitem"[\s\S]*?>\s*([A-Z][^<>{}]*?)\s*<\/InteractiveRow>/g),
      ...(/\{isLocked \? "[^"]*Unlock" : "[^"]*Lock"\}/.test(menu) ? ["Lock"] : []),
      ...(menu.includes('role="menuitemcheckbox"') ? ["Tags"] : []),
    ],
    "canvas.selection": [
      ...all(selection, /title="([^"]+)"/g),
      ...all(selection, /title=\{`([A-Za-z ]+?)\s*\$\{/g),
    ],
    "chat.byline": [
      ...all(actions, /<button[\s\S]*?data-testid="([^"]+)"/g),
      ...all(putOnCanvas, /title="([^"]+)"/g),
    ],
    "chat.image": all(copy, /(?:open|download|putOnCanvas): "([^"]+)"/g),
  };
}

describe("the parity table covers the screen (H3)", () => {
  const screen = rendered();

  it.each(Object.entries(screen))("%s: every action it renders has a row", (surface, labels) => {
    expect(
      labels.length,
      `${surface}: no labels read (the component changed shape?)`
    ).toBeGreaterThan(0);
    const known = new Set(PARITY_ROWS.filter((r) => r.surface === surface).flatMap((r) => r.ui));
    expect(labels.filter((l) => !known.has(l))).toEqual([]);
  });

  it.each(Object.entries(screen))(
    "%s: every row's label is still on the screen",
    (surface, labels) => {
      const shown = new Set(labels);
      const stale = PARITY_ROWS.filter((r) => r.surface === surface)
        .flatMap((r) => r.ui)
        .filter((l) => !shown.has(l));
      expect(stale).toEqual([]);
    }
  );
});

/** The menus: each renders the shared commands list and declares no item list of its own. */
const MENUS: Record<CommandSurface, string> = {
  "chat.slash": "components/moe/update/slash-suggestions.tsx",
  "canvas.slash": "components/canvas/slash-command.tsx",
  palette: "components/shell/command-palette.tsx",
  mention: "components/workspace/moe-mention-menu.tsx",
};

/** The identifiers Moe's tools go by (underscore names, as the Bench's no_code_facts holds prompts to). */
const TOOL_NAMES = [
  ...new Set(
    PARITY_ROWS.flatMap((r) => (typeof r.moe === "object" ? [r.moe.tool] : [])).filter((t) =>
      t.includes("_")
    )
  ),
];

describe("the commands menus read one list (the four command surfaces)", () => {
  const surfaces = Object.keys(MENUS) as CommandSurface[];

  it.each(surfaces)(
    "%s: the menu reads COMMANDS and no item words are written in its file",
    (surface) => {
      const file = src(MENUS[surface]);
      expect(file, "imports the shared list").toMatch(/@simplesurface\/shared/);
      expect(file).toMatch(/COMMAND_COPY|commandsFor|PALETTE_COPY|MENTION_COPY/);
      // A label, hint or ask written out in the menu would be an item list of its own.
      const words = COMMANDS.filter((c) => c.surfaces.includes(surface)).flatMap((c) => {
        const copy = COMMAND_COPY[c.id]!;
        return [copy.label, copy.hint, copy.ask].filter((w): w is string => Boolean(w));
      });
      expect(words.filter((w) => file.includes(`"${w}"`) || file.includes(`'${w}'`))).toEqual([]);
    }
  );

  it.each(surfaces)(
    "%s: every item shown is a command with copy, a row and the surface",
    (surface) => {
      const shown = commandsFor(surface, {
        thread: true,
        deck: true,
        simpledoc: true,
        table_block: true,
      });
      expect(shown.length).toBeGreaterThan(0);
      for (const cmd of shown) {
        expect(COMMAND_COPY[cmd.id], `${cmd.id}: copy`).toBeDefined();
        const row = PARITY_ROWS.find((r) => r.id === cmd.parity);
        expect(row, `${cmd.id}: parity row ${cmd.parity}`).toBeDefined();
        expect(
          row!.moe === "ui_only" || typeof row!.moe === "object",
          `${cmd.id}: tool or ui_only`
        ).toBe(true);
      }
    }
  );

  it("every command's parity row is a tool row or ui_only, never cannot or retired", () => {
    for (const cmd of COMMANDS) {
      const row = PARITY_ROWS.find((r) => r.id === cmd.parity)!;
      expect(["cannot", "retired"], cmd.id).not.toContain(row.moe);
    }
  });

  it("a command that asks Moe has words to send, and those words name no tool", () => {
    for (const cmd of COMMANDS.filter((c) => c.kind === "ask")) {
      const copy = COMMAND_COPY[cmd.id]!;
      expect(copy.ask, cmd.id).toBeTruthy();
      for (const text of [copy.ask, copy.askBare, copy.label, copy.hint]) {
        for (const tool of TOOL_NAMES)
          expect(text ?? "", `${cmd.id} names ${tool}`).not.toContain(tool);
        expect(text ?? "", cmd.id).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
      }
    }
  });

  it("the group and shortcut words are the shared ones, not written in the components", () => {
    const palette = src(MENUS.palette);
    for (const w of [PALETTE_COPY.placeholder, ...Object.values(PALETTE_COPY.groups)])
      expect(palette.includes(`"${w}"`), w).toBe(false);
    const mention = src(MENUS.mention);
    for (const w of Object.values(MENTION_COPY.groups))
      expect(mention.includes(`"${w}"`), w).toBe(false);
    const modal = src("components/shell/shortcuts-help-modal.tsx");
    for (const w of Object.values(SHORTCUT_COPY)) expect(modal.includes(`"${w}"`), w).toBe(false);
  });
});
