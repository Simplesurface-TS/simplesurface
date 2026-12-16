/**
 * Founder alerts (23 Nov 2026): the emails the business sends its founder (apps/api/src/lib/founder-alerts.ts), one
 * Bench switch per kind, each on by default. Off sends nothing of that kind, at once, with no deploy. Metadata only:
 * the API registers the defaults. No prompt reads these keys, so they sit in no registry slot.
 */
import type { ContentKeyMeta } from "./content.js";

/** The kinds the founder can switch on or off, each with what it emails. */
export const FOUNDER_ALERT_SWITCHES = {
  signup:
    "Email the founder on each new sign-up (an hourly summary while more than 10 sign up in an hour)",
  balance_used: "Email the founder when a user who never paid has used up the starting balance",
  payment: "Email the founder on each payment (first payment or top-up) and each failed payment",
  feedback: "Email the founder each piece of feedback as it arrives",
  host: "Email the founder when a model or search host is out of credit or refuses our key, and when it recovers",
  run_failed:
    "Email the founder when a user's chat turn or file job fails (at most one email per 15 minutes)",
  digest: "Email the founder the daily digest at 08:00 India time",
} as const;

export type FounderAlertSwitch = keyof typeof FOUNDER_ALERT_SWITCHES;

export const founderAlertKey = (s: FounderAlertSwitch) => `setting:founder_alerts.${s}` as const;

export const FOUNDER_ALERT_KEYS: readonly ContentKeyMeta[] = (
  Object.entries(FOUNDER_ALERT_SWITCHES) as [FounderAlertSwitch, string][]
).map(([s, label]) => ({
  key: founderAlertKey(s),
  kind: "setting",
  label,
  value: "number",
  min: 0,
  max: 1,
  step: 1,
  choices: ["Off", "On"],
  unslotted: true,
}));
