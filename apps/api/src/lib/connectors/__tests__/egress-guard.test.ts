/**
 * SSRF / egress-guard unit tests (Phase 2).
 *
 * Covers the three policy layers:
 *   1. classifyAddress — pure IP classification (public vs blocked),
 *      including IPv4-mapped IPv6 unwrapping.
 *   2. assertUrlAllowed — scheme / userinfo / literal-IP rejection
 *      (no DNS) + the hostname-resolution path (DNS mocked).
 *   3. createGuardedLookup — connect-time re-validation + pinning that
 *      defeats DNS rebinding.
 *
 * `node:dns` is mocked so the resolution paths are deterministic and
 * offline.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// Controllable dns.lookup. Default export is what egress-guard imports
// (`import dns from "node:dns"`).
const lookupMock =
  vi.fn<
    (
      host: string,
      opts: unknown,
      cb: (err: Error | null, addresses: Array<{ address: string; family: number }>) => void
    ) => void
  >();

vi.mock("node:dns", () => ({
  default: {
    lookup: (host: string, opts: unknown, cb: never) => lookupMock(host, opts, cb as never),
  },
}));

import {
  assertUrlAllowed,
  classifyAddress,
  createGuardedLookup,
  EgressGuardError,
  isEgressGuardError,
} from "../egress-guard.js";

beforeEach(() => {
  lookupMock.mockReset();
});

describe("classifyAddress", () => {
  it("allows public IPv4 unicast", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34"]) {
      expect(classifyAddress(ip).allowed).toBe(true);
    }
  });

  it("allows public IPv6 unicast", () => {
    expect(classifyAddress("2606:4700:4700::1111").allowed).toBe(true);
  });

  it("blocks loopback", () => {
    expect(classifyAddress("127.0.0.1").allowed).toBe(false);
    expect(classifyAddress("127.99.99.99").allowed).toBe(false);
    expect(classifyAddress("::1").allowed).toBe(false);
  });

  it("blocks private RFC1918 ranges", () => {
    for (const ip of ["10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.1", "192.168.1.1"]) {
      expect(classifyAddress(ip).allowed).toBe(false);
    }
  });

  it("blocks link-local incl. the cloud metadata address", () => {
    expect(classifyAddress("169.254.0.1").allowed).toBe(false);
    expect(classifyAddress("169.254.169.254").allowed).toBe(false); // GCP/AWS metadata
    expect(classifyAddress("fe80::1").allowed).toBe(false);
  });

  it("blocks CGNAT, multicast, reserved/TEST-NET, unspecified, broadcast", () => {
    expect(classifyAddress("100.64.0.1").allowed).toBe(false); // CGNAT
    expect(classifyAddress("224.0.0.1").allowed).toBe(false); // multicast
    expect(classifyAddress("192.0.2.5").allowed).toBe(false); // TEST-NET-1 (reserved)
    expect(classifyAddress("198.51.100.5").allowed).toBe(false); // TEST-NET-2
    expect(classifyAddress("203.0.113.5").allowed).toBe(false); // TEST-NET-3
    expect(classifyAddress("240.0.0.1").allowed).toBe(false); // reserved
    expect(classifyAddress("0.0.0.0").allowed).toBe(false); // unspecified
    expect(classifyAddress("255.255.255.255").allowed).toBe(false); // broadcast
  });

  it("blocks IPv6 ULA and unspecified", () => {
    expect(classifyAddress("fc00::1").allowed).toBe(false); // unique local
    expect(classifyAddress("fd12:3456::1").allowed).toBe(false);
    expect(classifyAddress("::").allowed).toBe(false); // unspecified
  });

  it("unwraps IPv4-mapped IPv6 and blocks an embedded private v4", () => {
    const r = classifyAddress("::ffff:10.0.0.1");
    expect(r.allowed).toBe(false);
    expect(r.range).toContain("ipv4Mapped");
  });

  it("rejects unparseable input", () => {
    expect(classifyAddress("not-an-ip").allowed).toBe(false);
    expect(classifyAddress("").allowed).toBe(false);
  });
});

describe("assertUrlAllowed — synchronous policy (no DNS)", () => {
  it("rejects non-https schemes", async () => {
    await expect(assertUrlAllowed("http://example.com/")).rejects.toMatchObject({
      code: "non_https",
    });
    await expect(assertUrlAllowed("ftp://example.com/")).rejects.toMatchObject({
      code: "non_https",
    });
    await expect(assertUrlAllowed("file:///etc/passwd")).rejects.toBeInstanceOf(EgressGuardError);
  });

  it("rejects embedded credentials", async () => {
    await expect(assertUrlAllowed("https://user:pass@example.com/")).rejects.toMatchObject({
      code: "userinfo_in_url",
    });
  });

  it("rejects a malformed URL", async () => {
    await expect(assertUrlAllowed("not a url")).rejects.toMatchObject({ code: "invalid_url" });
  });

  it("blocks literal private / metadata IP hosts without any DNS call", async () => {
    for (const url of [
      "https://127.0.0.1/admin",
      "https://169.254.169.254/computeMetadata/v1/",
      "https://10.0.0.5/internal",
      "https://192.168.1.1/",
      "https://[::1]:8443/",
    ]) {
      await expect(assertUrlAllowed(url)).rejects.toMatchObject({ code: "egress_blocked" });
    }
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("allows a literal public IP host", async () => {
    const target = await assertUrlAllowed("https://8.8.8.8/resolve");
    expect(target.hostname).toBe("8.8.8.8");
    expect(lookupMock).not.toHaveBeenCalled();
  });
});

describe("assertUrlAllowed — hostname resolution (DNS mocked)", () => {
  it("allows a host that resolves to a public address", async () => {
    lookupMock.mockImplementation((_host, _opts, cb) =>
      cb(null, [{ address: "93.184.216.34", family: 4 }])
    );
    const target = await assertUrlAllowed("https://api.example.com/v1/search");
    expect(target.hostname).toBe("api.example.com");
    expect(lookupMock).toHaveBeenCalledOnce();
  });

  it("blocks a host that resolves to a private address (DNS-result SSRF)", async () => {
    lookupMock.mockImplementation((_host, _opts, cb) =>
      cb(null, [{ address: "10.1.2.3", family: 4 }])
    );
    await expect(assertUrlAllowed("https://evil.example.com/")).rejects.toMatchObject({
      code: "egress_blocked",
    });
  });

  it("blocks if ANY resolved address is non-public (split-result rebinding)", async () => {
    lookupMock.mockImplementation((_host, _opts, cb) =>
      cb(null, [
        { address: "93.184.216.34", family: 4 },
        { address: "169.254.169.254", family: 4 },
      ])
    );
    await expect(assertUrlAllowed("https://mixed.example.com/")).rejects.toMatchObject({
      code: "egress_blocked",
    });
  });

  it("surfaces an unresolvable host", async () => {
    lookupMock.mockImplementation((_host, _opts, cb) => cb(new Error("ENOTFOUND"), []));
    await expect(assertUrlAllowed("https://nope.example.com/")).rejects.toMatchObject({
      code: "unresolvable_host",
    });
  });
});

describe("createGuardedLookup — connect-time pinning", () => {
  it("returns the validated address for a public host (all:false)", async () => {
    lookupMock.mockImplementation((_host, _opts, cb) =>
      cb(null, [{ address: "93.184.216.34", family: 4 }])
    );
    const lookup = createGuardedLookup();
    const result = await new Promise<{ address: string; family?: number }>((resolve, reject) => {
      lookup("api.example.com", { all: false }, (err, address, family) => {
        if (err) reject(err);
        else resolve({ address: address as string, family });
      });
    });
    expect(result.address).toBe("93.184.216.34");
    expect(result.family).toBe(4);
  });

  it("returns the validated list when all:true", async () => {
    lookupMock.mockImplementation((_host, _opts, cb) =>
      cb(null, [
        { address: "93.184.216.34", family: 4 },
        { address: "2606:4700::1", family: 6 },
      ])
    );
    const lookup = createGuardedLookup();
    const result = await new Promise<unknown>((resolve, reject) => {
      lookup("api.example.com", { all: true }, (err, addresses) => {
        if (err) reject(err);
        else resolve(addresses);
      });
    });
    expect(result).toEqual([
      { address: "93.184.216.34", family: 4 },
      { address: "2606:4700::1", family: 6 },
    ]);
  });

  it("errors at connect time if the host rebinds to a blocked address", async () => {
    lookupMock.mockImplementation((_host, _opts, cb) =>
      cb(null, [{ address: "169.254.169.254", family: 4 }])
    );
    const lookup = createGuardedLookup();
    const err = await new Promise<unknown>((resolve) => {
      lookup("rebind.example.com", { all: false }, (e) => resolve(e));
    });
    expect(isEgressGuardError(err)).toBe(true);
    expect((err as EgressGuardError).code).toBe("egress_blocked");
  });
});
