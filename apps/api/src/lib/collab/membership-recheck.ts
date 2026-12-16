/**
 * K3 — a collaboration socket outlives the membership that opened it unless something looks again. Removing a person
 * (or their leaving the company) deletes their member row, but `closeConnections` only reaches sockets on the same
 * Cloud Run instance. So every collaboration server re-checks, on its own instance, every MEMBERSHIP_RECHECK_MS:
 *
 *   - no longer a member → the connection is closed (reset); the client's reconnect is refused at onAuthenticate;
 *   - the role changed across read-only (Can edit ↔ Can view) → closed the same way, and it reopens under the new role.
 *
 * Removal is therefore complete within a minute on every instance, with no cross-instance channel. One lookup per
 * tick for all of the instance's connections; a tick with no connections asks nothing. A failed lookup keeps every
 * connection (a database blip must not throw everyone out) and the next tick tries again.
 */
import type { Connection, Hocuspocus } from "@hocuspocus/server";

export const MEMBERSHIP_RECHECK_MS = 60_000;

/** The (user, document) pairs open on this instance. */
export interface OpenPair {
  userId: string;
  documentName: string;
}

/** Each pair's current role, keyed by `pairKey`; a pair absent from the map is no longer a member. */
export type MembershipLookup = (pairs: OpenPair[]) => Promise<Map<string, string>>;

export const pairKey = (userId: string, documentName: string) => `${userId}\u0000${documentName}`;

/** Hocuspocus's own reset close (code 4205), as closeConnections uses: the client reconnects and is re-authenticated. */
const RESET: Parameters<Connection["close"]>[0] = { code: 4205, reason: "Reset Connection" };

interface Log {
  info: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
}

/** One pass: look up every open connection's membership and close the ones that no longer hold. */
async function recheckMemberships(
  hocuspocus: Hocuspocus,
  lookup: MembershipLookup,
  isReadOnlyRole: (role: string, documentName: string) => boolean,
  log: Log
): Promise<number> {
  const open: Array<{ connection: Connection; userId: string; documentName: string }> = [];
  for (const [documentName, document] of hocuspocus.documents) {
    for (const connection of document.getConnections()) {
      const userId = (connection.context as { userId?: unknown } | undefined)?.userId;
      if (typeof userId === "string") open.push({ connection, userId, documentName });
    }
  }
  if (open.length === 0) return 0;

  let roles: Map<string, string>;
  try {
    roles = await lookup(open.map(({ userId, documentName }) => ({ userId, documentName })));
  } catch (err) {
    log.warn({ err, connections: open.length }, "collab: membership re-check failed; kept open");
    return 0;
  }

  let closed = 0;
  for (const { connection, userId, documentName } of open) {
    const role = roles.get(pairKey(userId, documentName));
    const reason = !role
      ? "not_a_member"
      : isReadOnlyRole(role, documentName) !== connection.readOnly
        ? "role_changed"
        : null;
    if (!reason) continue;
    connection.close(RESET);
    closed++;
    log.info({ userId, documentName, reason }, "collab: connection closed on membership re-check");
  }
  return closed;
}

/** Start the timer; returns its stop. Unref'd, so it never keeps the process alive. */
export function startMembershipRecheck(
  hocuspocus: Hocuspocus,
  lookup: MembershipLookup,
  /** Whether this role opens this document read-only (K5: a live canvas is read-only for every role). */
  isReadOnlyRole: (role: string, documentName: string) => boolean,
  log: Log,
  intervalMs = MEMBERSHIP_RECHECK_MS
): () => void {
  let running = false;
  const timer = setInterval(() => {
    // A slow lookup never overlaps the next tick.
    if (running) return;
    running = true;
    void recheckMemberships(hocuspocus, lookup, isReadOnlyRole, log).finally(() => {
      running = false;
    });
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
