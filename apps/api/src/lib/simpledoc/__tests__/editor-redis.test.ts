/**
 * The editor's Redis (the Hocuspocus extension) never inherits the shared client's 1 s command limit: its Redlock lock
 * runs before the database save, and a lock call cut off by the limit makes the extension skip the save hooks, so a
 * slow Redis would lose the document's unsaved edits. The real extension is built from `editorRedisOptions` over a
 * client configured like the API's shared one (lazyConnect, so nothing connects).
 */
import { afterEach, describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import { Redis as HocuspocusRedis } from "@hocuspocus/extension-redis";
import { editorRedisOptions } from "../hocuspocus.js";
import { REDIS_COMMAND_TIMEOUT_MS } from "../../redis-timeouts.js";

type Client = { options: { commandTimeout?: number }; disconnect: () => void };

describe("the editor's Redis clients", () => {
  const open: Client[] = [];
  afterEach(() => {
    for (const c of open.splice(0)) c.disconnect();
  });

  it("the extension's pub (the lock) and sub clients have no command limit", () => {
    const shared = new Redis({
      lazyConnect: true,
      enableOfflineQueue: false,
      commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
    });
    open.push(shared as unknown as Client);
    // Why it matters: a plain duplicate of the shared client (what the extension made before) carries the 1 s limit.
    const plain = shared.duplicate() as unknown as Client;
    open.push(plain);
    expect(plain.options.commandTimeout).toBe(REDIS_COMMAND_TIMEOUT_MS);

    const ext = new HocuspocusRedis(editorRedisOptions(shared)) as unknown as {
      pub: Client;
      sub: Client;
    };
    open.push(ext.pub, ext.sub);
    expect(ext.pub).not.toBe(shared);
    expect(ext.pub.options.commandTimeout).toBeUndefined();
    expect(ext.sub.options.commandTimeout).toBeUndefined();
    // Everything else is the shared client's (same server, same offline-queue rule).
    expect((ext.pub.options as { enableOfflineQueue?: boolean }).enableOfflineQueue).toBe(false);
  });
});
