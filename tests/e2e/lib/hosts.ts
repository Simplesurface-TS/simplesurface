/**
 * The address an e2e run talks to, always given explicitly. There is no default: the `blitz-v3-*-staging-…run.app`
 * names these files used to fall back to are the LIVE services, so a run started without its address would sign in to
 * live and wipe a live workspace in its cleanup step. A run with no address refuses to start instead.
 *
 * The Playwright configs only read the address (tools such as knip load them without running anything); the refusal is
 * the run's global setup (this file's default export, or global-setup.ts) and each spec that talks to the API.
 */
const WEB = ["STAGING_BASE_URL", "E2E_BASE_URL"] as const;
const API = ["STAGING_API_BASE_URL", "E2E_API_BASE_URL"] as const;

const firstSet = (names: readonly string[]): string | undefined => {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value.replace(/\/+$/, "");
  }
  return undefined;
};

function requiredHost(names: readonly string[], what: string): string {
  const value = firstSet(names);
  if (value) return value;
  throw new Error(
    `The e2e run needs the ${what} address: set ${names.join(" or ")}. There is no default (the old one was live).`
  );
}

/** The web app under test, for a config's baseURL: undefined when unset (the run's global setup then refuses). */
export const webHostIfSet = (): string | undefined => firstSet(WEB);

/** The web app under test. */
export const webHost = (): string => requiredHost(WEB, "web app");

/** The API under test. */
export const apiHost = (): string => requiredHost(API, "API");

/** As a Playwright global setup: refuse the run unless both addresses are set. */
export default function requireHosts(): void {
  webHost();
  apiHost();
}
