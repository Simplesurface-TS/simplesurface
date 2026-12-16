// @vitest-environment jsdom

/**
 * Live, 17 Nov — a refused edit is read from the provider's own "message" event: these frames go through the real
 * @hocuspocus/provider (4.6.0), byte for byte as the server writes them (OutgoingMessage.writeSyncStatus).
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import {
  isRefusedUpdate,
  isServerReopen,
  rightsOfScope,
  type ReadableMessage,
} from "../collab-rights";

/** lib0 varString: the UTF-8 length as a varUint (one byte here), then the bytes. */
function varString(s: string): number[] {
  const bytes = Array.from(new TextEncoder().encode(s));
  return [bytes.length, ...bytes];
}

/** The server's SyncStatus frame: document name, type 8, then 1 (applied) or 0 (not applied). */
const syncStatus = (name: string, applied: boolean) =>
  new Uint8Array([...varString(name), 8, applied ? 1 : 0]).buffer;
/** An Auth "authenticated" frame (type 2): something that is not a SyncStatus. */
const authFrame = (name: string) =>
  new Uint8Array([...varString(name), 2, 2, ...varString("read-write")]).buffer;

/** A real provider on a socket that never connects, and what its "message" event hands over. */
function received(frame: ArrayBuffer): ReadableMessage {
  const socket = {
    on() {},
    off() {},
    attach() {},
    detach() {},
    send() {},
    destroy() {},
    configuration: {},
  };
  const provider = new HocuspocusProvider({
    name: "doc-1",
    document: new Y.Doc(),
    websocketProvider: socket as never,
  });
  let got: ReadableMessage | null = null;
  provider.on("message", ({ message }: { message: ReadableMessage }) => {
    got = message;
  });
  (provider as unknown as { onMessage(e: { data: ArrayBuffer }): void }).onMessage({ data: frame });
  provider.destroy();
  if (!got) throw new Error("no message event");
  return got;
}

describe("a refused edit (collab-rights)", () => {
  it("is the server's 'not applied' answer", () => {
    expect(isRefusedUpdate(received(syncStatus("doc-1", false)))).toBe(true);
  });

  it("is not an 'applied' answer, nor any other message", () => {
    expect(isRefusedUpdate(received(syncStatus("doc-1", true)))).toBe(false);
    expect(isRefusedUpdate(received(authFrame("doc-1")))).toBe(false);
  });

  it("never throws on a message it cannot read", () => {
    const broken: ReadableMessage = {
      readVarString: () => {
        throw new Error("short");
      },
      readVarUint: () => 0,
    };
    expect(isRefusedUpdate(broken)).toBe(false);
  });
});

describe("rights", () => {
  it("are unknown until the server names a scope", () => {
    expect(rightsOfScope(undefined)).toBe("unknown");
    expect(rightsOfScope("read-write")).toBe("read-write");
    expect(rightsOfScope("readonly")).toBe("readonly");
  });

  it("a re-open is a document closed on a socket that is still up; a dropped socket is not", () => {
    const at = (readyState: number | null) => ({
      configuration: {
        websocketProvider: { webSocket: readyState === null ? null : { readyState } },
      },
    });
    expect(isServerReopen(at(1))).toBe(true);
    expect(isServerReopen(at(3))).toBe(false);
    expect(isServerReopen(at(null))).toBe(false);
  });
});
