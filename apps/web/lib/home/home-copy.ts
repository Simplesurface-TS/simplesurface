/**
 * Home v3: every word on the signed-in Home screen and its top-bar
 * workspace switcher, in one place (design source:
 * design-and-ux/mockups/home-v3, CEO round 4).
 *
 * Money rule: US dollars only on screen. Never "credits", no plans, no trial.
 */

import {
  UPLOAD_LIMIT_TEXT,
  uploadNetworkLine,
  uploadTooBigLine,
  type SuggestionChip,
  type SuggestionKind,
} from "@simplesurface/shared";

export const HOME_COPY = {
  /** The headline, "Ask **Moe**" then the octopus; the two words together are also the box's accessible name. */
  greetingAsk: "Ask",
  greetingMoe: "Moe",
  /**
   * Moe's invitation, the pointer to the prompts and a worked example, in one text (the old sub-line merged in).
   * The line break shows in Chrome, Edge and Firefox; Safari runs the two lines together.
   */
  placeholder:
    "What are we digging into today? Ask me anything, or pick a prompt below.\nTry: the EV charging market in India, 2026–2030, for a board deciding where to invest.",
  sendLabel: "Send to Moe",
  attachLabel: "Attach a file",
  removeAttachment: (name: string) => `Remove ${name}`,
  promptsGroup: "Prompts",
  morePrompts: "More prompts",
  emptyHint: "Write a line for Moe first, or attach a file.",
  matchLead: "You already have a workspace on this:",
  orgSetupFailed: "Couldn't set up your workspace",
  retry: "Retry",
  attachedFiles: "Attached files",
  /** Walk C1 — names what was left out. */
  tooManyFiles: (max: number, left: readonly string[]) =>
    `${left.join(", ")} ${left.length === 1 ? "wasn't" : "weren't"} added: you can attach at most ${max} files.`,
  sendTitle: (key: string) => `Send (${key})`,
  orgSetupFallback: "Could not set up your workspace",
  /** Walk F3 — the workspace page hasn't opened 20 s after a send; it still can, and the question goes with it. */
  stillOpening: "Still opening your workspace…",
  cancelOpen: "Cancel",
  /** After Cancel: nothing was sent; the question is in the box. */
  openCancelled: "Cancelled. Your question is still here.",
} as const;

/** Plain words about attached files on Home (never a server code). */
export const HOME_FILE_COPY = {
  wrongKind: (name: string) =>
    `${name} isn't a file Moe can read. Use PDF, DOCX, PPTX, XLSX, CSV, text or an image.`,
  /** With the size when it is known (before sending); without it when only the server said so. */
  tooBig: (name: string, bytes?: number) =>
    bytes === undefined
      ? `${name} is too big. Files can be up to ${UPLOAD_LIMIT_TEXT}.`
      : uploadTooBigLine(name, bytes),
  offline: (name: string) => uploadNetworkLine(name),
  failed: (name: string) => `${name} didn't upload. Try it again from the workspace.`,
  /** "Uploaded 3 of 5 files." then one line per failed file. */
  summary: (uploaded: number, total: number) =>
    `Uploaded ${uploaded} of ${total} file${total === 1 ? "" : "s"}.`,
  createFailed: "Couldn't create the workspace. Try again.",
} as const;

/** Re-walk N3 — browser tab titles (Home's comes from app/(app)/dashboard/layout.tsx metadata). */
export const TAB_TITLE = {
  workspace: (name: string | null | undefined) => `${name || "Workspace"} · Simplesurface`,
  /** 3.5.11: an open deck names the tab after itself, and follows a rename. */
  deck: (name: string) => `${name} · Simplesurface`,
} as const;

/** Shared words for Home, the switcher and its dialogs. */
export const COMMON_COPY = {
  untitled: "Untitled",
  failed: "Something went wrong",
  loading: "Loading",
} as const;

export const SWITCHER_COPY = {
  homeLabel: "Home",
  /** Shown on app pages that are neither Home nor a workspace (settings, billing...). */
  otherLabel: "Workspaces",
  trigger: "Switch workspace",
  home: "Home",
  find: "Find a workspace",
  recent: "Recent",
  noRecent: "No workspaces yet",
  newWorkspace: "New workspace",
  fromTemplate: "From a template",
  /** The menu row opens a dialog, hence the ellipsis. */
  fromTemplateItem: "From a template…",
  archived: "Archived",
  working: "Moe is working here",
  /** Walk C2 — sentence case, like "Archived workspaces" and "Bin". */
  templatesTitle: "Workspace templates",
  templatesEmpty: "No templates published yet.",
  archivedTitle: "Archived workspaces",
  archivedEmpty: "Workspaces you archive show up here.",
  unarchive: "Unarchive",
  unarchiveLabel: (name: string) => `Unarchive ${name}`,
  open: "Open",
  loadFailed: "Couldn't load this list.",
  /** The old sidebar's "Couldn't load workspaces → Retry", kept (review N-6). */
  tryAgain: "Try again",
  /** Walk H8 — a list already on screen failed to refresh: it stays, with this quiet line. */
  refreshFailed: "Couldn't refresh.",
  /** Top bar B — the name slot while New workspace is being made (the menu has closed). */
  creating: "Creating workspace…",
  /** Home v3 round 2 — the open workspace's own actions, under its name in the switcher. */
  rename: "Rename…",
  archive: "Archive",
  delete: "Delete…",
  allWorkspaces: "All workspaces",
  allWorkspacesItem: "All workspaces…",
} as const;

/** Home v3 round 2 — workspace actions and the "All workspaces" dialog (they moved here from the sidebar). */
export const WORKSPACE_ACTION_COPY = {
  renameTitle: "Rename workspace",
  nameLabel: "Workspace name",
  save: "Save",
  saving: "Saving…",
  cancel: "Cancel",
  /** Review S-6 — archiving says so with an Undo; the open workspace's archive also goes Home. */
  archived: (name: string) => `Archived ${name}`,
  undo: "Undo",
  undoFailed: "Couldn't unarchive it. Find it under Archived in the workspace menu.",
  deleteTitle: (name: string) => `Delete "${name}"`,
  deleteBody: "Its canvas, documents and files go with it. This can't be undone.",
  deleteConfirm: "Delete workspace",
  duplicated: (name: string) => `Made a copy of ${name}.`,
  failed: (what: string) => `Couldn't ${what}. Try again.`,
  allTitle: "All workspaces",
  allDescription: "Every active workspace, by folder.",
  allEmpty: "No workspaces yet.",
  noFolder: "Not in a folder",
  newFolder: "New folder",
  rowActions: (name: string) => `Actions for ${name}`,
  folderActions: (name: string) => `Actions for folder ${name}`,
  open: "Open",
  renameItem: "Rename…",
  duplicate: "Duplicate",
  moveToFolder: "Move to folder…",
  archive: "Archive",
  deleteItem: "Delete…",
  renameFolder: "Rename folder…",
  deleteFolder: "Delete folder…",
  renameFolderTitle: "Rename folder",
  folderNameLabel: "Folder name",
  deleteFolderTitle: (name: string) => `Delete folder "${name}"`,
  deleteFolderBody: "Workspaces inside move out of the folder. None of them are deleted.",
  deleteFolderConfirm: "Delete folder",
  moveTitle: (name: string) => `Move "${name}" to a folder`,
  moved: (name: string, folder: string) => `Moved ${name} to ${folder}.`,
  movedOut: (name: string) => `Moved ${name} out of its folder.`,
  current: "Open now",
} as const;

/** Home v3 round 2 — a sidebar document's "Move to…" (it replaced dragging a document onto another workspace). */
export const MOVE_DOCUMENT_COPY = {
  item: "Move to…",
  title: (name: string) => `Move "${name}" to`,
  description: "Pick the workspace it should live in.",
  empty: "There's no other workspace to move it to.",
  moved: (doc: string, workspace: string) => `Moved ${doc} to ${workspace}.`,
  failed: "Couldn't move the document. Try again.",
} as const;

/** Home v3 round 2 — the sidebar lists the open workspace's documents and files only. */
export const SIDEBAR_COPY = {
  landmark: "Workspace documents",
  dropHint: (name: string | null) => (name ? `Drop to add to ${name}` : "Drop to add here"),
  open: "Open sidebar",
  close: "Close sidebar",
  /** The foot row: Help, Send feedback (FEEDBACK_COPY.menuItem) and the light/dark switch. */
  help: "Help",
  toDark: "Switch to dark mode",
  toLight: "Switch to light mode",
} as const;

/**
 * Top bar B (4 Nov 2026) — the panel toggles' words (each matches what its panel calls itself: the Moe panel, the
 * Documents pane of simpledocs, decks, spreadsheets and files, the Canvas, the simple.data pane, the Sources pane) and
 * the bar's own menu lines.
 */
export const HEADER_COPY = {
  panels: {
    moe: "Moe",
    documents: "Documents",
    canvas: "Canvas",
    data: "simple.data",
    sources: "Sources",
  },
  /** The demo's chat panel: "Moe" never shows before sign-in. */
  demoChat: "Chat",
  panelsGroup: "Panels",
  hideFromBar: "Hide from the bar",
  showAllPanels: "Show all panels",
  search: "Search",
  /** The account menu's light/dark line, on the pages without a left panel (in a workspace it is at its foot). */
  darkMode: "Dark mode",
  lightMode: "Light mode",
  whoRefreshFailed: "Couldn't refresh who is here. Try again",
} as const;

export const ACCOUNT_COPY = {
  balance: (amount: string) => `Balance: ${amount}`,
  companyBalance: (amount: string) => `Company balance: ${amount}`,
  /** Appended when the balance has gone below zero (same note as the sidebar chip). */
  over: (amount: string) => ` (${amount} over)`,
  addFunds: "Add funds",
  bin: "Bin",
  binTitle: "Bin",
  binDescription: "Documents deleted in the last 30 days. Pick a workspace to restore from.",
  binWorkspace: "Workspace",
  binNoWorkspaces: "You have no workspaces yet, so the bin is empty.",
} as const;

/**
 * The kinds of prompt a chip can carry (the API's and the web's one list, @simplesurface/shared). Exploration kinds
 * ask a question; file kinds ask for a file; `continue` picks up work in a recent workspace.
 */
export type PromptKind = SuggestionKind;

export const PROMPT_KIND_LABEL: Record<PromptKind, string> = {
  continue: "Continue",
  explore: "Explore",
  compare: "Compare",
  sources: "Find sources",
  slides: "Slides",
  spreadsheet: "Spreadsheet",
  document: "Document",
};

/**
 * A prompt chip: what it shows, what goes into Moe's box when it is picked (nothing is sent until the analyst sends)
 * and, on Home, the recent workspace it is about (picking it opens there).
 */
export type PromptChip = SuggestionChip;

/**
 * Fresh prompts, in sets of three; each set mixes exploration prompts and file prompts.
 * "Check a number" prompts are phase 2 (they need a real figure parser).
 */
export const PROMPT_SETS: readonly (readonly PromptChip[])[] = [
  [
    {
      kind: "slides",
      text: "EV charging market in India, 2026–2030",
      fill: "Slides on the EV charging market in India, 2026–2030: how many public chargers get built, who builds them, and what a fast charger earns, for a board deciding where to invest.",
    },
    {
      kind: "explore",
      text: "What is driving coffee prices this year?",
      fill: "What is driving coffee prices this year? The main growing countries against world prices.",
    },
    {
      kind: "sources",
      text: "Container freight rates by trade lane, weekly",
      fill: "Find sources for container freight rates by trade lane, weekly since 2023.",
    },
  ],
  [
    {
      kind: "spreadsheet",
      text: "Coffee prices by origin, monthly since 2022",
      fill: "A spreadsheet of coffee prices by origin, monthly since 2022: the main growing countries against world prices, for a trading desk tracking margins.",
    },
    {
      kind: "compare",
      text: "UK and German heat pump grants, side by side",
      fill: "Compare UK and German heat pump grants side by side: amounts, who qualifies, and what changed in 2026.",
    },
    {
      kind: "document",
      text: "Ammonia sourcing brief for a procurement team",
      fill: "An ammonia sourcing brief for a procurement team: current suppliers, contract terms and price risk over the next four quarters.",
    },
  ],
  [
    {
      kind: "explore",
      text: "Who buys corrugated packaging in Europe?",
      fill: "Who buys corrugated packaging in Europe, and which end uses are growing?",
    },
    {
      kind: "slides",
      text: "Renewable power auctions in Southeast Asia",
      fill: "Slides on renewable power auctions in Southeast Asia, 2026–2030: who wins capacity, at what price, for a management team weighing a bid.",
    },
    {
      kind: "compare",
      text: "Green and grey ammonia costs in 2026",
      fill: "Compare green and grey ammonia production costs in 2026, side by side, by region.",
    },
  ],
  [
    {
      kind: "spreadsheet",
      text: "GPU hour prices by cloud provider, monthly since 2024",
      fill: "A spreadsheet of GPU hour prices by cloud provider, monthly since 2024, for a team budgeting inference.",
    },
    {
      kind: "explore",
      text: "How are UK installers pricing heat pumps this year?",
      fill: "How are UK installers pricing heat pumps this year, and what does a typical install cost?",
    },
    {
      kind: "document",
      text: "Reefer truck fleet brief for an operator in India",
      fill: "A reefer truck fleet brief for an operator in India: fleet sizes, costs per km and who the main lessors are.",
    },
  ],
];
