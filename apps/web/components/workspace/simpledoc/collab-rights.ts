/**
 * What the server lets this person do with the open simpledoc, and how a refused edit is recognised.
 *
 * Seen on live (17 Nov): in a workspace of two or more, a simpledoc is read-only to anyone who does not hold its
 * check-out (K7, apps/api/src/lib/simpledoc/hocuspocus.ts). The editor started out editable and only turned read-only
 * once the server said so, so a few keystrokes got in first; the server answered each with "not applied", the
 * provider never counted them as saved, and the bar said "Saving…" for ever.
 *
 * Now the editor stays closed until the server has said which it is (`unknown` → `read-write` | `readonly`), and goes
 * back to `unknown` whenever the server re-opens the document because the rights moved (a check-out taken, handed
 * back or run out). A plain network drop keeps the rights it last had, so typing goes on offline once they were
 * confirmed in this session.
 */

export type CollabRights = "unknown" | "read-write" | "readonly";

/** The provider's "authenticated" scope, as rights. */
export function rightsOfScope(scope: string | undefined): CollabRights {
  if (scope === "read-write") return "read-write";
  if (scope === "readonly") return "readonly";
  return "unknown";
}

/** Hocuspocus's SyncStatus message (@hocuspocus/provider 4.6.0, MessageType.SyncStatus). */
const SYNC_STATUS = 8;

/** The part of the provider's `IncomingMessage` this reads. */
export interface ReadableMessage {
  readVarString(): string;
  readVarUint(): number;
}

/**
 * True when the message is the server saying it did NOT apply an update this browser sent: a SyncStatus whose flag is
 * 0. The provider drops that answer without an event (it only counts the "applied" ones), so it is read here from the
 * provider's "message" event, which hands over a fresh copy of every incoming message.
 */
export function isRefusedUpdate(message: ReadableMessage): boolean {
  try {
    message.readVarString(); // the document's name
    if (message.readVarUint() !== SYNC_STATUS) return false;
    return message.readVarUint() === 0;
  } catch {
    return false;
  }
}

/** The part of the provider that tells a re-open from a dropped socket. */
export interface ReopenableProvider {
  readonly configuration: {
    readonly websocketProvider: { readonly webSocket?: { readonly readyState: number } | null };
  };
}

/**
 * True when the document was closed while the socket stayed up: the server let go of it because the rights changed,
 * and it is about to be opened again (simpledoc-editor.tsx). A socket that dropped is not a re-open.
 */
export function isServerReopen(provider: ReopenableProvider): boolean {
  return provider.configuration.websocketProvider.webSocket?.readyState === 1;
}
