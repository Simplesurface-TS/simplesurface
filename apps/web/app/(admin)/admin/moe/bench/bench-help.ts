/**
 * The bench's help copy, in one place (tracker w21-next-bench-ease): the "what you can do here" line every tab and
 * panel shows at its top, the short guided tour, and plain words for the bench's few technical terms. The bench is
 * internal and dev-facing, but the CEO edits it by hand: every screen says what it is for, in plain English.
 */

/** One short sentence per screen: what you can do here (and, for Publish, what happens when you do). */
export const HERE_COPY = {
  map: "Every part of Moe, as a map. Ask Moe in the docked chat and watch the parts light up as it works; click a part to see what it did and what you can change.",
  steps:
    "Every step of the turn on screen, in order: what Moe sent to a model, what came back, the searches, the checks and the cost. Open a step for the whole of it.",
  runs: "Turns recorded earlier. Pick one to see it again on the map and in Steps, with the simpledoc and the files it made.",
  evals:
    "Run the fixed eval set: ready-made questions put to Moe, each graded on whether the answer did what it should.",
  workflows:
    "Workflows Moe can run, and the skill library they pick from. Open one to change its steps as a draft; Moe is offered a workflow only once it is published.",
  document:
    "The bench workspace's simpledocs. Open one to see what Moe wrote into it; a filing's parts are highlighted, and Show in the chat brings you here.",
  tests:
    "Check your drafts before they go live: the automatic tests run on every change, and the evals replay recorded turns on live and on your draft, side by side. A draft of the slide theme also lays out a sample deck, draft next to live.",
  versions:
    "Every published version, newest first. Compare two, or roll back: the older content goes live again as a new version.",
  job: "One slides, file or filing job from start to end: what was planned, what was made, every step and its cost.",
  drafts:
    "Your changes that are not live yet. Open one to edit it, Discard to drop it, or run the tests and evals before you publish.",
  editor:
    "Edit the text or the number, then Add to drafts. Nothing goes live until you publish; your docked chat uses the draft while its toggle says Draft.",
  publish:
    "Publishing makes these changes live for every user straight away (their next turn uses them). Versions can roll it back in one click.",
} as const;
export type HereId = keyof typeof HERE_COPY;

/** Plain words for the bench's technical terms, shown as tooltips where the term appears. */
export const TERM_HINTS = {
  liveContent:
    "Live content: text, settings and model picks you can change here. Edits are drafts until you publish them.",
  engineCode:
    "Engine code: how Moe works underneath. It changes only through a code change by a coding agent, never on the bench.",
  sandboxedCode:
    "Code that runs in a safe sandbox: edited here like content, and tested before it can go live.",
  parts:
    "Parts: the pieces of this step you can see and, where marked Editable, change: its prompt, skill text, copy, settings and model picks.",
  automaticTests:
    "Automatic tests: quick checks every draft must pass before it can go live, such as keeping its {{placeholders}}, staying in range, and fitting the length limit.",
  evals:
    "Evals: recorded chat turns replayed on live and on your draft, then graded, so you can see what your change does before it reaches users.",
  tier: "Tier: which set of models Moe uses. A casual chat uses the faster, cheaper set; a serious chat uses the stronger set.",
  lens: "A lens asks one question of every part and colours the map by the answer.",
} as const;

export type TourStep = {
  title: string;
  body: string;
  /** "Show me": the mode and tab the bench switches to. */
  show?: { mode?: "watch" | "build"; tab?: "Map" | "Steps" | "Runs" | "Evals" | "simpledoc" };
};

/** The guided tour: six short steps. */
export const TOUR_STEPS: readonly TourStep[] = [
  {
    title: "Ask Moe and watch",
    body: "Type a question in the chat on the left. Each part of Moe lights up on the map as it works. Click a part to see its prompt, its reply and what it cost.",
    show: { mode: "watch", tab: "Map" },
  },
  {
    title: "See what Moe did",
    body: "Steps lists everything the turn did, in order. Runs keeps earlier turns, so you can open one again later.",
    show: { tab: "Steps" },
  },
  {
    title: "Change a part",
    body: "Switch to Build, click a part on the map and open its Parts tab. Edit a prompt, a skill, some copy or a setting, then Add to drafts. Nothing is live yet.",
    show: { mode: "build", tab: "Map" },
  },
  {
    title: "Try your draft",
    body: "While the chat's toggle says Draft, only your docked chat uses your drafts. Ask Moe again and compare. Everyone else keeps the live version.",
    show: { mode: "build", tab: "Map" },
  },
  {
    title: "Test, then publish",
    body: "Run tests & evals replays recorded turns on live and on your draft, side by side. Publish makes your drafts live for every user; Versions rolls back in one click.",
    show: { mode: "build" },
  },
  {
    title: "See the simpledoc",
    body: "The simpledoc tab opens the bench workspace's simpledoc, with the parts Moe filed highlighted.",
    show: { tab: "simpledoc" },
  },
];

export const TOUR_COPY = {
  open: "How to use the bench",
  title: "How to use the bench",
  step: (i: number, n: number) => `${i + 1} of ${n}`,
  showMe: "Show me",
  back: "Back",
  next: "Next",
  done: "Done",
  close: "Close the tour",
} as const;

/** The browser keeps whether this admin has seen the tour; it opens by itself once, on the first visit. */
export const TOUR_SEEN_KEY = "moe-bench-tour-seen";

export function tourSeen(): boolean {
  try {
    return window.localStorage.getItem(TOUR_SEEN_KEY) === "1";
  } catch {
    // No storage (a private window, blocked site data): treat it as seen, so the tour never nags.
    return true;
  }
}

export function markTourSeen(): void {
  try {
    window.localStorage.setItem(TOUR_SEEN_KEY, "1");
  } catch {
    /* no storage: nothing to remember */
  }
}
