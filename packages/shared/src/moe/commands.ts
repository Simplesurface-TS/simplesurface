/**
 * The commands: one list, read by every menu (chat "/", canvas text-block "/", the Ctrl+K palette, the composer's "@").
 *
 * A command is a shortcut. It either asks Moe (`kind: "ask"`: the analyst's words land in Moe's box and the analyst
 * presses Send) or opens something (`kind: "open"`: a pane, a file, a setting). It never runs a pipeline of its own, so
 * "Make a deck" gets Moe's outline card and a file job starts from the card's Start button only. An ask never names a
 * tool (the web parity test holds it to that).
 *
 * `parity` is the PARITY_ROWS id the command maps to: a row Moe does with a tool, or a ui_only one. The words live in
 * COMMAND_COPY, v1 constants here (no route serves Bench copy to a signed-in page). The web parity test fails when a
 * menu declares its own item list instead of reading this one.
 */

export type CommandSurface = "chat.slash" | "canvas.slash" | "palette" | "mention";

/** What a command needs from the screen to be offered; the menus answer these. */
export type CommandNeed = "thread" | "simpledoc" | "deck" | "table_block";

export type Command = {
  id: string;
  kind: "ask" | "open";
  surfaces: readonly CommandSurface[];
  /** A PARITY_ROWS id: a tool row or ui_only. */
  parity: string;
  needs?: readonly CommandNeed[];
  /** Other names for the chat "/": "/docx" still works for one release. */
  aliases?: readonly string[];
};

const c = (
  id: string,
  kind: Command["kind"],
  surfaces: readonly CommandSurface[],
  parity: string,
  extra: Pick<Command, "needs" | "aliases"> = {}
): Command => ({ id, kind, surfaces, parity, ...extra });

const CHAT_PALETTE = ["chat.slash", "palette"] as const;
const PALETTE = ["palette"] as const;

export const COMMANDS: readonly Command[] = [
  // Chat "/" (and the palette): ask Moe for a file, or file what is here.
  c("update", "open", ["chat.slash"], "answer_to_simpledoc"),
  c("deck", "ask", CHAT_PALETTE, "new_file", { needs: ["thread"] }),
  c("change_slides", "ask", CHAT_PALETTE, "edit_pptx", { needs: ["deck"] }),
  c("simpledoc", "ask", CHAT_PALETTE, "new_file", { needs: ["thread"] }),
  c("xlsx", "ask", CHAT_PALETTE, "new_file", { needs: ["thread"] }),
  c("export_docx", "open", ["chat.slash"], "export_docx", { aliases: ["/docx"] }),
  c("picture", "ask", ["chat.slash", "canvas.slash", "palette"], "draw_image"),

  // Canvas text block "/".
  c("web", "ask", ["canvas.slash"], "web_search"),
  c("insert_table", "open", ["canvas.slash"], "palette_table"),
  c("chart", "ask", ["canvas.slash"], "block_chart", { needs: ["table_block"] }),
  c("summarize", "ask", ["canvas.slash"], "ask_about_blocks"),
  c("expand", "ask", ["canvas.slash"], "ask_about_blocks"),

  // Ctrl+K: opens.
  c("new_workspace", "open", PALETTE, "go_to"),
  c("open_moe", "open", PALETTE, "go_to"),
  c("open_history", "open", PALETTE, "go_to"),
  c("new_simpledoc", "open", PALETTE, "new_file"),
  c("open_documents", "open", PALETTE, "go_to"),
  c("open_canvas", "open", PALETTE, "go_to"),
  c("open_data", "open", PALETTE, "go_to"),
  c("open_sources", "open", PALETTE, "go_to"),
  c("dark_mode", "open", PALETTE, "go_to"),
  c("shortcuts", "open", PALETTE, "go_to"),
  c("next_doc_tab", "open", PALETTE, "go_to"),
  c("prev_doc_tab", "open", PALETTE, "go_to"),
  c("close_doc_tab", "open", PALETTE, "go_to"),

  // The composer's "@": a plain phrase that points Moe at an earlier answer or a part of the open simpledoc.
  c("mention_answers", "ask", ["mention"], "new_file", { needs: ["thread"] }),
  c("mention_parts", "ask", ["mention"], "simpledoc_edit", { needs: ["simpledoc"] }),
];

export type CommandCopy = {
  label: string;
  hint: string;
  /**
   * What lands in Moe's box. `{words}`, `{deck}`, `{table}` and `{block}` are filled by the menu from context. The
   * mention phrases take `{title}`.
   */
  ask?: string;
  /** The ask when `{block}` is empty. */
  askBare?: string;
};

export const COMMAND_COPY: Readonly<Record<string, CommandCopy>> = {
  update: {
    label: "Add to simpledoc",
    hint: "Add everything from this chat to the simpledoc",
    ask: "Add to the simpledoc: {words}",
  },
  deck: {
    label: "Make a deck",
    hint: "Moe shows the outline first",
    ask: "Make a deck from this chat. Show me the outline first.",
  },
  change_slides: {
    label: "Change slides",
    hint: "Change, add or remove slides in a deck made here",
    ask: 'In the deck "{deck}", change slide',
  },
  simpledoc: {
    label: "Write a simpledoc",
    hint: "Moe shows the storyline first",
    ask: "Write a simpledoc from this chat. Show me the storyline first.",
  },
  xlsx: {
    label: "Make a spreadsheet",
    hint: "An XLSX of this chat's figures",
    ask: "Make an XLSX of the figures in this chat.",
  },
  export_docx: { label: "Save the simpledoc as DOCX", hint: "A DOCX copy of the simpledoc" },
  picture: { label: "Draw a picture", hint: "Moe draws it in the chat", ask: "Draw a picture of" },
  web: {
    label: "Find sources",
    hint: "Search the web on this block",
    ask: "Find sources on: {block}",
    askBare: "Find sources on this block's topic.",
  },
  insert_table: { label: "Insert table", hint: "Create a table below" },
  chart: {
    label: "Chart this table",
    hint: "A bar, line or pie chart",
    ask: 'Draw a chart of the table "{table}".',
  },
  summarize: {
    label: "Summarize",
    hint: "Summarize this block with Moe",
    ask: "Summarize this block concisely.",
  },
  expand: {
    label: "Expand",
    hint: "Expand this content with Moe",
    ask: "Expand this block with more detail, data and sourced evidence.",
  },
  new_workspace: { label: "New workspace", hint: "Start a blank workspace" },
  open_moe: { label: "Open Moe chat", hint: "Return to the current conversation" },
  open_history: { label: "Moe history", hint: "Browse prior chats in this workspace" },
  // No Ctrl+N: Chrome keeps it for a new window, so the app never sees it.
  new_simpledoc: { label: "New simpledoc", hint: "A blank simpledoc in this workspace" },
  open_documents: { label: "Open Documents", hint: "Ctrl+Shift+D" },
  open_canvas: { label: "Open Canvas", hint: "Ctrl+Shift+C" },
  open_data: { label: "Open simple.data", hint: "Search the data catalog" },
  open_sources: { label: "Open Sources", hint: "Your saved sources" },
  dark_mode: { label: "Dark mode", hint: "Light ↔ Dark" },
  shortcuts: { label: "Keyboard shortcuts", hint: "?" },
  next_doc_tab: { label: "Next doc tab", hint: "Ctrl+Alt+PageDown" },
  prev_doc_tab: { label: "Previous doc tab", hint: "Ctrl+Alt+PageUp" },
  close_doc_tab: { label: "Close current doc tab", hint: "Ctrl+Alt+W" },
  mention_answers: {
    label: "Answers",
    hint: "An earlier answer in this chat",
    ask: 'the answer "{title}"',
  },
  mention_parts: {
    label: "Simpledoc parts",
    hint: "A part of the open simpledoc",
    ask: 'the simpledoc part "{title}"',
  },
};

export const PALETTE_COPY = {
  placeholder: "Search simpledocs, files, chats, sources, people…",
  groups: {
    quick: "Quick actions",
    chats: "Chats",
    files: "Files",
    sources: "Sources",
    canvas: "Canvas",
    workspaces: "Workspaces",
  },
} as const;

export const MENTION_COPY = {
  groups: { files: "Files", answers: "Answers", parts: "Simpledoc parts", tools: "Tools" },
  placeholder: "Files, answers, tools...",
} as const;

export const SHORTCUT_COPY = {
  palette: "Open command palette",
  sidebar: "Toggle left sidebar",
  moe: "Show or hide Moe",
  documents: "Show or hide Documents",
  canvas: "Show or hide Canvas",
  newBlock: "New text block on canvas",
  save: "Check that changes are saved",
  del: "Delete selected block",
  undo: "Undo",
  redo: "Redo",
  tabN: "Go to doc tab 1 to 9",
  nextTab: "Next doc tab",
  prevTab: "Previous doc tab",
  closeTab: "Close current doc tab",
  commands: "Commands (type / in the chat, a text block or a simpledoc)",
  escape: "Close modals and panels",
  help: "Show this help",
} as const;

export const commandCopy = (id: string): CommandCopy => {
  const copy = COMMAND_COPY[id];
  if (!copy) throw new Error(`no copy for command ${id}`);
  return copy;
};

/** What the screen can answer for the `needs` gates; a missing key is false. */
export type CommandHave = Partial<Record<CommandNeed, boolean>>;

/** The commands a surface offers, in list order, whose `needs` the screen has. */
export function commandsFor(surface: CommandSurface, have: CommandHave = {}): readonly Command[] {
  return COMMANDS.filter(
    (cmd) => cmd.surfaces.includes(surface) && cmd.needs?.every((n) => have[n]) !== false
  );
}

/** The ask text with its `{name}` slots filled; an unfilled slot is left out. */
export function fillAsk(ask: string, vars: Readonly<Record<string, string>>): string {
  return ask.replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? "").trim();
}

/** An ask in Moe's box, ready for the analyst to finish: an open-ended one ("…of", "…change slide") gets a space. */
export function askForBox(ask: string): string {
  return /[.!?:]$/.test(ask) ? ask : `${ask} `;
}

/** The command a typed "/token" names exactly: its id, or an alias ("/docx"). */
export function commandForToken(token: string, have: CommandHave): Command | null {
  const t = token.replace(/^\//, "").toLowerCase();
  return (
    commandsFor("chat.slash", have).find(
      (cmd) => cmd.id === t || cmd.aliases?.some((a) => a.replace(/^\//, "") === t)
    ) ?? null
  );
}

/** The chat "/" suggestions for a typed "/token": ids, aliases and label words that start or contain it. */
export function matchCommands(token: string, have: CommandHave): readonly Command[] {
  const t = token.replace(/^\//, "").toLowerCase();
  return commandsFor("chat.slash", have).filter(
    (cmd) =>
      !t ||
      cmd.id.includes(t) ||
      cmd.aliases?.some((a) => a.includes(t)) ||
      commandCopy(cmd.id).label.toLowerCase().includes(t)
  );
}
