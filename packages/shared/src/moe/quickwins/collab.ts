/**
 * Collaboration V1 (K1, 29 Oct 2026): the switch that turns collaboration on for everyone, and every sentence the
 * analyst reads on its screens (people, shared blocks, Team, the pay hint, check-out). Code decides when a line shows;
 * the Bench owns what it says.
 *
 * The lines' defaults live here, not in the API (the one exception to "metadata only"): the web shows them too, so the
 * API's defineTable and the web's fallback read this one constant. The API serves the table with the Bench's edits
 * merged in (GET /workspaces/collab-lines); the web reads it there and falls back to this.
 *
 * Placeholders are {{name}}, {{time}}, {{count}} and {{max}} (a limit from the settings), plus {{workspace}} and
 * {{link}} in the invite email (K3), {{hours}} (setting:collab.lock_hours) in the line a lapsed check-out shows and
 * {{file}} in Moe's line about a file someone else is editing (K7), and {{role}} (Can edit / Can view) in the invite
 * link's copied line (0144). `busy` (S2) is the shell's line while the server
 * asks the app to wait; it shows for everyone, switch on or off.
 *
 * K3 adds the limits (setting:collab.max_people, max_domains, lock_hours): checked by the People routes. K6 adds
 * setting:collab.team_line_max, the longest Team line.
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const COLLAB = "apps/api/src/moe-content/collab.ts";
const NODE = "screen.chat";

/** Every collaboration line, by entry. The words are the spec's (collab-actions-v2) and mock-up v2's. */
export const COLLAB_LINES_DEFAULT = {
  // Shown while the screens run on sample people (K1 to K8).
  preview: "Preview. Sample people; nothing here is shared yet.",
  can_view: "You can view this workspace: read everything, add notes, change nothing else.",

  // Roles and names
  role_owner: "Owner",
  role_edit: "Can edit",
  role_view: "Can view",
  you: "{{name}} (you)",
  gone: "{{name}} (no longer here)",
  byline: "{{name}}'s",

  // Header
  people_button: "People",
  people_marker: "{{count}} people in this workspace",
  shared_button: "Shared",
  shared_new: "Shared, {{count}} new",
  here_now: "{{name}}, here now",
  not_here: "{{name}}, not here",
  who_is_here: "Who is here",

  // People
  people_title: "People in this workspace",
  people_count: "{{count}} of {{max}} people",
  domain_count: "{{count}} of {{max}} email domains",
  role_head: "Role",
  pays_head: "Workspace pays",
  pay_on: "On",
  pay_off: "Off",
  no_moe: "No Moe",
  add_label: "Add someone by email",
  add_placeholder: "name@company.com",
  add_button: "Add",
  role_help:
    "Can edit: works on everything and asks Moe. Can view: reads everything, adds notes, changes nothing else.",
  not_email: "That isn't an email address.",
  already_here: "{{name}} is already here.",
  full: "This workspace is full: {{max}} people, including you. Remove someone to free a place.",
  domains: "This workspace already has people from {{max}} email domains.",
  invited: "Invited",
  invite_sent: "An invite email has gone to {{name}}.",
  invite_not_sent:
    "{{name}} has a place here, but the email didn't go. Tell them to sign in with that address.",
  cancel_invite: "Cancel the invite to {{name}}",
  cancel_title: "Cancel the invite to {{name}}?",
  cancel_body: "Their place frees up. Signing in with that address no longer opens this workspace.",
  cancel_confirm: "Cancel invite",
  cancelled: "Cancelled. The place is free.",
  owner_role: "The owner stays the owner.",
  owner_leave: "You own this workspace. Delete it, or keep it.",
  leave: "Leave this workspace",
  leave_title: "Leave {{name}}?",
  leave_body: "Your canvas and chats here go with you. Your shared blocks stay.",
  leave_confirm: "Leave",
  people_failed: "That didn't go through. Try again.",
  invite_subject: "{{name}} added you to {{workspace}}",
  invite_body:
    "{{name}} added you to the workspace {{workspace}} on Simplesurface. Sign in with this email address to open it: {{link}} Your place is held for 30 days.",
  // The invite link (0144): People's owner box, and the page the link opens.
  link_label: "Invite link",
  link_copy: "Copy invite link",
  link_copied: "Copied. Anyone with the link can join as {{role}}.",
  link_off: "Turn off link",
  link_off_done: "The link is off. Anyone who opens it now is told it no longer works.",
  link_help:
    "Anyone with the link can join, up to the workspace's limits, and someone you remove can join again while it's on. Turning it off and on makes a new link.",
  link_pays: "People who join with this link can use Moe on the workspace's balance.",
  link_joining: "Opening the workspace…",
  link_dead: "This link no longer works. Ask the person who sent it for a new one.",
  link_full: "This workspace is full. Ask {{name}}, the owner, to free a place.",
  link_domains:
    "This workspace already has people from {{max}} email domains. Ask {{name}}, the owner, to add you.",
  link_unverified: "Verify your email address in your account, then open the link again.",
  link_home: "Go to your workspaces",
  remove_person: "Remove {{name}}",
  remove_title: "Remove {{name}}?",
  remove_body:
    "Their canvas and chats go with them. Their shared blocks stay, marked {{name}} (no longer here).",
  remove_link_on:
    "The invite link is still on, so they can join again with it. Turn it off to stop that.",
  remove_confirm: "Remove",
  removed: "Removed {{name}}. Their place is free.",
  role_now_edit: "{{name}}: Can edit.",
  role_now_view: "{{name}}: Can view.",
  owner_adds: "{{name}}, the owner, adds and removes people.",
  spend_title: "Moe's work here, {{time}}",
  spend_note: "Paid from the workspace's balance, with each person's name on the charge.",
  spend_asks: "{{count}} asks",
  spend_view: "Can view, no Moe",

  // Canvas blocks
  only_you: "Only you",
  shared: "Shared",
  share: "Share",
  unshare: "Unshare",
  make_copy: "Make a copy",
  note: "Note",
  remove_from_canvas: "Remove from my canvas",
  shared_done: "Shared. It's in everyone's Shared list.",
  edit_refused: "{{name}}'s block. Make a copy to change it, or leave a note.",
  owner_took: "{{name}} took this off the workspace. It's still on your canvas.",
  edited_flash: "{{name}} edited",
  edited_at: "edited {{time}}",
  asked_by: "asked by {{name}}",
  sources: "{{count}} source",
  note_shared: "A note everyone with this block sees",
  note_private: "A note only you see",
  note_add: "Add",
  note_remove: "Remove note",
  show: "Show:",
  hide_person: "Hide {{name}}'s blocks",
  show_person: "Show {{name}}'s blocks",
  hidden_count: "{{count}} blocks hidden. Click an avatar above to show them.",

  // The Shared list
  shared_title: "Shared",
  newest_first: "Newest first",
  shared_close: "Close Shared",
  put_on_canvas: "Put on canvas",
  on_my_canvas: "On my canvas",
  hidden: "hidden",
  moe_for: "Moe, asked by {{name}}",
  nothing_shared: "Nothing is shared yet.",

  // Chats and Team
  team: "Team",
  team_sub: "Everyone in this workspace · {{time}}",
  your_chats: "Your chats with Moe",
  team_updated: "Updated {{time}}",
  refresh: "Refresh",
  team_placeholder: "Write to the team",
  send: "Send",
  team_free: "Lines to people cost nothing.",
  team_too_long: "That line is longer than {{max}} characters. Shorten it, or send it in two.",
  team_failed: "That didn't go through. Try again.",
  team_empty: "Nothing here yet. Write the first line.",
  back_to_chats: "Back to chats",
  // Team in the top bar: the button's name with its count, and the panel's ×.
  team_new: "Team, {{count}} new",
  team_close: "Close Team",
  ws_pays: "The workspace pays.",
  you_pay: "Your balance pays.",
  ws_empty: "This workspace's balance is empty. {{name}} can top it up.",
  me_empty: "Your balance is empty. Top up, or ask {{name}} to have the workspace pay.",
  moe_theirs_block: "That's {{name}}'s block, so I've put my version next to it.",

  // Check-out
  no_one_editing: "No one is editing.",
  check_out: "Check out to edit",
  check_in: "Check in",
  you_editing: "You're editing, since {{time}}.",
  releases_at: "It releases itself at {{time}} if you don't check in.",
  holder: "{{name}} is editing this, since {{time}}.",
  holder_ask: "You can read it, or ask {{name}} in Team.",
  editing_short: "Editing: {{name}}, since {{time}}.",
  lock_title: "Editing: {{name}}",
  lock_you: "You",
  release: "Release",
  release_title: "Release {{name}}'s lock?",
  release_body:
    "What {{name}} has is saved as a new version. They can't save more until they check it out again.",
  released: "Released. {{name}}'s work is saved as v{{count}}.",
  checkin_title: "Check in {{name}}",
  checkin_body: "This saves a new version. The earlier versions are kept.",
  checkin_what: "What changed (optional)",
  checkin_placeholder: "Added the 2030 section",
  checked_in: "Checked in as v{{count}}. The earlier versions are kept.",
  expired:
    "Your {{hours}} hours are up. What you had is saved as version {{count}}. Check out again to continue.",
  moe_doc_held:
    "{{name}} is editing the simpledoc, so I've left it alone; only they can check it in. Want it on the canvas instead, or ask them in Team?",
  moe_file_held: "{{name}} is editing {{file}}, so I've left it alone.",

  // The shell's one line while the server asks us to wait (S2): {{count}} is the seconds left, counted down.
  busy: "Busy for a moment; ready again in {{count}} s.",
  moe_changing: "Moe is changing {{what}}. You can edit again once the change is in.",
  // An editor opened before Moe's change saved its copy afterwards: kept as a version, never over the change.
  kept_aside:
    "This file is as Moe's change left it. An editor that was open before the change saved its copy afterwards; that copy is kept as version {{n}}.",
} as const;

export type CollabLineId = keyof typeof COLLAB_LINES_DEFAULT;
export type CollabLines = Record<CollabLineId, string>;

/** The placeholders each entry holds: the contract keeps them through an edit. */
const placeholdersOf = (text: string): string[] => [
  ...new Set([...text.matchAll(/\{\{([A-Za-z0-9_]+)\}\}/g)].map((m) => m[1]!)),
];

export const SLOTS: readonly QwSlot[] = [
  {
    node: NODE,
    id: "config:collab-limits",
    kind: "config",
    label: "Collaboration: people, email domains, check-out hours, Team line length",
    path: COLLAB,
    anchor: "setting:collab.max_people",
  },
  {
    node: NODE,
    id: "config:collab",
    kind: "config",
    label: "Collaboration: off or on for everyone",
    path: COLLAB,
    anchor: "setting:collab.enabled",
  },
  {
    node: NODE,
    id: "copy:collab-lines",
    kind: "copy",
    label: "Collaboration: every line on its screens",
    path: COLLAB,
    anchor: "copy:collab.LINES",
  },
];

export const KEYS: readonly QwKey[] = [
  {
    ...at(NODE, "config:collab-limits").num(
      "collab.max_people",
      "Collaboration: most people in a workspace, owner and invites included",
      1,
      50
    ),
    group: "Chat",
    where: "Checked when the owner adds someone on People. Lowering it removes nobody.",
  },
  {
    ...at(NODE, "config:collab-limits").num(
      "collab.max_domains",
      "Collaboration: most email domains in a workspace (a public address is its own)",
      1,
      10
    ),
    group: "Chat",
    where: "Checked when the owner adds someone on People. Lowering it removes nobody.",
  },
  {
    ...at(NODE, "config:collab-limits").num(
      "collab.lock_hours",
      "Collaboration: hours a check-out lasts before it releases itself",
      1,
      24
    ),
    group: "Chat",
    where:
      "How long one person can hold a simpledoc or file checked out before it releases itself and saves a version.",
  },
  {
    ...at(NODE, "config:collab-limits").num(
      "collab.team_line_max",
      "Collaboration: longest line in a workspace's Team thread, in characters",
      100,
      10000
    ),
    group: "Chat",
    where:
      "Checked when someone sends a line in Team. A longer line is refused with the Bench's line.",
  },
  {
    ...at(NODE, "config:collab").num("collab.enabled", "Collaboration: off or on", 0, 1),
    choices: ["Off", "On"],
    group: "Chat",
    where: "Turns on people, shared blocks, Team and check-out in every workspace.",
  },
  {
    ...at(NODE, "copy:collab-lines").copyTable(
      "collab.LINES",
      "Collaboration lines: people, shared blocks, Team, who pays, check-out",
      {
        entries: Object.fromEntries(
          Object.entries(COLLAB_LINES_DEFAULT).map(([id, text]) => [id, placeholdersOf(text)])
        ),
      }
    ),
    group: "Chat",
    where: "Shows up on the collaboration screens: People, the Shared list, Team and check-out.",
  },
];
