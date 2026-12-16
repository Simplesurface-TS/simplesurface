/**
 * Loud check on the credit enforcement switch (review H2, launch
 * blocker 4). billing_settings.enforcement_mode must read 'enforce' on
 * every real deployment, or nobody is stopped at $0. Migration 0123 pins
 * it; this makes any later drift impossible to miss:
 *   - checked once at API startup (server.ts), logged at error level in
 *     production and warn elsewhere;
 *   - surfaced on /admin/devops (routes/admin/devops.ts).
 * It never throws and never blocks startup.
 */
import type { Database } from "../../db/index.js";
import { getBillingPolicy } from "./metered-usage.js";

export const REQUIRED_ENFORCEMENT_MODE = "enforce";

export interface EnforcementCheck {
  /** The mode read from billing_settings, or null when it could not be read. */
  mode: string | null;
  /** True only when the mode is 'enforce'. */
  pinned: boolean;
  /** Plain explanation when not pinned; null when all is well. */
  warning: string | null;
}

export function describeEnforcement(mode: string | null): EnforcementCheck {
  if (mode === REQUIRED_ENFORCEMENT_MODE) return { mode, pinned: true, warning: null };
  return {
    mode,
    pinned: false,
    warning:
      mode === null
        ? "Could not read the credit enforcement setting."
        : `Credit enforcement is '${mode}', not 'enforce': balances can run below $0. Set it to 'enforce' on Admin → Billing.`,
  };
}

interface MinimalLogger {
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export async function checkEnforcementAtStartup(
  db: Database,
  log: MinimalLogger,
  nodeEnv: string | undefined = process.env.NODE_ENV
): Promise<EnforcementCheck> {
  let mode: string | null = null;
  try {
    mode = (await getBillingPolicy(db)).enforcementMode;
  } catch {
    mode = null;
  }
  const check = describeEnforcement(mode);
  if (!check.pinned) {
    const entry = { event: "credit_enforcement_not_pinned", mode: check.mode };
    if (nodeEnv === "production") log.error(entry, check.warning!);
    else log.warn(entry, check.warning!);
  }
  return check;
}
