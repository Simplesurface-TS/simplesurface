/**
 * Decks S4b: before Moe changes slides of a file, whatever an open editor has not saved yet is saved first, so the
 * change starts from the analyst's latest work and no save of theirs lands on top of it.
 *
 * The Document Server's command service is asked to force-save the file's editing session (`c: "forcesave"`). Its
 * answer says whether there was anything to save: 0 a save is on its way (the save callback, status 6, writes it and
 * bumps `documents.version`), 4 nothing changed since the last save, 1 no session with that key. The session's key is
 * `${fileId}_v${version}` as of when the editor opened (onlyoffice-config.ts), and a save since bumps the version
 * without changing an open session's key, so the last few versions' keys are asked.
 *
 * Then the save is waited for, a bounded time: `saved` once the version moves, `pending` when it has not in time (the
 * change does not start; the card says to close the editor or wait a moment). With no Document Server configured, or
 * one that does not answer, nothing can be pending in an editor: `none`.
 */
import { signJwt } from "../onlyoffice-config.js";

export type FlushResult = "none" | "saved" | "pending";

/** Versions back whose session key is asked (an editor open across this many saves of its own). */
const KEYS_BACK = 10;

export type FlushDeps = {
  /** The Document Server's base URL; empty: none configured. */
  url: string;
  /** The JWT secret the command is signed with; empty: unsigned (local dev). */
  secret: string;
  fetch?: typeof fetch;
  /** The file's version now (documents.version); null when the file is gone. */
  readVersion: () => Promise<number | null>;
  /**
   * The lowest version whose session is asked (documents.replaced_version): a session keyed below it opened before
   * Moe's last change, and its save is kept aside without moving the version (routes/documents/index.ts).
   */
  floor?: number;
  timeoutMs?: number;
  pollMs?: number;
  /** How long one command to the Document Server is waited for (default 5 s). */
  commandMs?: number;
  /** Test seam. */
  sleep?: (ms: number) => Promise<void>;
};

async function command(deps: FlushDeps, key: string): Promise<number | null> {
  const payload = { c: "forcesave", key };
  const body = deps.secret ? { ...payload, token: signJwt(payload, deps.secret) } : payload;
  try {
    const res = await (deps.fetch ?? fetch)(
      `${deps.url.replace(/\/$/, "")}/coauthoring/CommandService.ashx`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(deps.commandMs ?? 5_000),
      }
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { error?: unknown };
    return typeof json.error === "number" ? json.error : null;
  } catch {
    return null;
  }
}

/** Saves what an open editor holds of the file, and waits (bounded) for that save to land. */
export async function flushEditor(fileId: string, deps: FlushDeps): Promise<FlushResult> {
  if (!deps.url) return "none";
  const start = await deps.readVersion();
  if (start === null) return "none";
  const lowest = Math.max(1, start - KEYS_BACK + 1, deps.floor ?? 1);
  const keys = Array.from(
    { length: Math.max(0, start - lowest + 1) },
    (_, i) => `${fileId}_v${start - i}`
  );
  const answers = await Promise.all(keys.map((k) => command(deps, k)));
  // 0: a save of unsaved changes is on its way.
  if (!answers.includes(0)) return "none";
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const poll = deps.pollMs ?? 500;
  for (let waited = 0; waited < (deps.timeoutMs ?? 10_000); waited += poll) {
    await sleep(poll);
    const now = await deps.readVersion();
    if (now === null || now > start) return "saved";
  }
  return "pending";
}
