/**
 * SSRF / egress guard for the BYO-API connector platform (Phase 2).
 *
 * A connector calls a URL the USER supplied. Without a guard, that is a
 * classic Server-Side Request Forgery wire: a malicious (or careless)
 * connector URL could point the API server's network position at
 * internal services, the cloud metadata endpoint
 * (http://169.254.169.254/...), localhost admin ports, or RFC1918
 * peers. This module is the load-bearing defense.
 *
 * # What it enforces
 *
 *   1. **https only** — no http (cleartext would leak the injected
 *      secret), no file:/ftp:/gopher:/etc.
 *   2. **No URL credentials** — `https://user:pass@host` is rejected.
 *   3. **Public destination only** — the hostname is resolved and EVERY
 *      returned address must classify as a public unicast address.
 *      Loopback, private (RFC1918), link-local (incl. the cloud metadata
 *      169.254.169.254), CGNAT, multicast, reserved/TEST-NET, and the
 *      IPv6 equivalents (::1, fc00::/7 ULA, fe80::/10 link-local,
 *      ff00::/8 multicast, documentation, 6to4/teredo/NAT64) are all
 *      blocked. IPv4-mapped IPv6 (::ffff:10.0.0.1) is unwrapped and the
 *      embedded v4 is checked, so an attacker can't smuggle a private v4
 *      through a v6 literal.
 *   4. **DNS rebinding defense** — {@link createGuardedLookup} returns a
 *      `dns.lookup`-shaped function that re-resolves AND re-validates at
 *      socket-connect time, then pins the connection to a validated
 *      address. The TLS SNI / Host header still use the real hostname so
 *      certificate validation is unaffected. Passing this as the
 *      `lookup` option to `https.request` means the address actually
 *      connected to is the address we validated — closing the
 *      time-of-check/time-of-use window between our pre-flight resolve
 *      and the kernel's connect.
 *
 * Redirect re-validation is the caller's job (the executor follows
 * redirects manually and calls {@link assertUrlAllowed} on every hop) —
 * keeping this module a pure, synchronously-testable policy layer.
 *
 * IP classification uses `ipaddr.js` (the de-facto standard) rather than
 * hand-rolled CIDR math: IPv6 special-range handling is subtle and a
 * single off-by-one in a security boundary is unacceptable.
 */

import dns from "node:dns";
import net from "node:net";
import ipaddr from "ipaddr.js";

/** Only https — http would leak the injected secret in cleartext. */
const ALLOWED_PROTOCOLS = new Set(["https:"]);

/**
 * Typed egress failure. `code` is a stable discriminant the routes/Test
 * endpoint surface to the UI (`egress_blocked`, `non_https`, …) without
 * leaking internal detail.
 */
export class EgressGuardError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "EgressGuardError";
    this.code = code;
  }
}

export function isEgressGuardError(err: unknown): err is EgressGuardError {
  return err instanceof EgressGuardError;
}

/** Strip the `[...]` brackets Node may keep around an IPv6 URL hostname. */
function stripBrackets(host: string): string {
  if (host.startsWith("[") && host.endsWith("]")) {
    return host.slice(1, -1);
  }
  return host;
}

/**
 * Classify a single literal IP. Allowed only when the address is a
 * public unicast address. IPv4-mapped / translated IPv6 is unwrapped to
 * the embedded IPv4 and that is classified instead.
 */
export function classifyAddress(ip: string): { allowed: boolean; range: string } {
  let addr: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    addr = ipaddr.parse(ip);
  } catch {
    return { allowed: false, range: "unparseable" };
  }

  if (addr.kind() === "ipv6") {
    const v6 = addr as ipaddr.IPv6;
    // ::ffff:a.b.c.d and other v4-in-v6 encodings — classify the v4.
    if (v6.isIPv4MappedAddress()) {
      const v4range = v6.toIPv4Address().range();
      return { allowed: v4range === "unicast", range: `ipv4Mapped:${v4range}` };
    }
  }

  const range = addr.range();
  // `unicast` is ipaddr.js's catch-all for "ordinary routable address".
  // Everything else (loopback, private, linkLocal, uniqueLocal,
  // carrierGradeNat, multicast, reserved, 6to4, teredo, …) is blocked.
  return { allowed: range === "unicast", range };
}

/** Resolve a hostname to all A/AAAA records (verbatim order). */
function resolveAll(hostname: string): Promise<dns.LookupAddress[]> {
  return new Promise((resolve, reject) => {
    dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
      if (err) {
        reject(new EgressGuardError("unresolvable_host", `Could not resolve host: ${hostname}`));
        return;
      }
      resolve(addresses);
    });
  });
}

export interface ValidatedTarget {
  url: URL;
  /** The bare hostname (no brackets), for the connect-time pinned lookup. */
  hostname: string;
}

/**
 * Pre-flight policy check for a connector URL. Validates scheme +
 * userinfo synchronously, then (for hostnames) resolves and rejects if
 * ANY resolved address is non-public. For literal-IP hosts it validates
 * the literal directly. Throws {@link EgressGuardError} on any failure.
 *
 * Strict posture: if a hostname resolves to a mix of public and
 * blocked addresses, the WHOLE host is rejected — a legitimate public
 * API never resolves to an RFC1918 peer, and a split result is the
 * signature of a rebinding setup.
 */
export async function assertUrlAllowed(rawUrl: string): Promise<ValidatedTarget> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new EgressGuardError("invalid_url", "Connector URL is not a valid absolute URL");
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new EgressGuardError("non_https", `Connector URL must use https (got "${url.protocol}")`);
  }
  if (url.username !== "" || url.password !== "") {
    throw new EgressGuardError("userinfo_in_url", "Connector URL must not embed credentials");
  }

  const hostname = stripBrackets(url.hostname);
  if (hostname === "") {
    throw new EgressGuardError("invalid_url", "Connector URL is missing a host");
  }

  // Literal IP host: classify directly, no DNS.
  if (net.isIP(hostname) !== 0) {
    const { allowed, range } = classifyAddress(hostname);
    if (!allowed) {
      throw new EgressGuardError(
        "egress_blocked",
        `Connector host ${hostname} is in a blocked range (${range})`
      );
    }
    return { url, hostname };
  }

  // Hostname: resolve + validate every record.
  const addresses = await resolveAll(hostname);
  if (addresses.length === 0) {
    throw new EgressGuardError("unresolvable_host", `Host ${hostname} did not resolve`);
  }
  for (const a of addresses) {
    const { allowed, range } = classifyAddress(a.address);
    if (!allowed) {
      throw new EgressGuardError(
        "egress_blocked",
        `Host ${hostname} resolves to a blocked address (${a.address}, ${range})`
      );
    }
  }

  return { url, hostname };
}

/**
 * `dns.lookup`-shaped function for the `lookup` option of
 * `https.request`. Re-resolves AND re-validates at connect time and
 * pins the socket to a validated address — defeating DNS rebinding
 * between the pre-flight {@link assertUrlAllowed} resolve and the actual
 * connect. If ANY resolved address is blocked, the connection errors
 * before a single byte leaves the host.
 *
 * Honors both `all:true` (returns the validated list) and `all:false`
 * (returns the first validated address), since Node's connect path may
 * call either shape depending on `autoSelectFamily`.
 */
export type GuardedLookup = (
  hostname: string,
  options: dns.LookupAllOptions | dns.LookupOptions,
  callback: (
    err: NodeJS.ErrnoException | null,
    address: string | dns.LookupAddress[],
    family?: number
  ) => void
) => void;

export function createGuardedLookup(): GuardedLookup {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
      if (err) {
        callback(err, "", undefined);
        return;
      }
      for (const a of addresses) {
        const { allowed, range } = classifyAddress(a.address);
        if (!allowed) {
          callback(
            new EgressGuardError(
              "egress_blocked",
              `Blocked connect to ${hostname} (${a.address}, ${range})`
            ),
            "",
            undefined
          );
          return;
        }
      }
      if ((options as dns.LookupAllOptions).all === true) {
        callback(null, addresses);
      } else {
        const first = addresses[0];
        callback(null, first.address, first.family);
      }
    });
  };
}
