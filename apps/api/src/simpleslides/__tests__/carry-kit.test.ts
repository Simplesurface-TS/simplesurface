/**
 * A deck's kit is kept beside the document, keyed by its workspace and id (deck.ts kitPath). A copy of the document
 * (duplicate, a workspace cloned from a template) or a move to another workspace must carry it, or the copy can be read
 * but never changed ("no_kit"). Proved on the local file store with the battery deck.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { putFile } from "../../lib/file-store.js";
import { kitBytes, kitPath, rebuildDeck } from "../deck.js";
import { carryKit, readDeckKit } from "../store.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

const A = "00000000-0000-0000-0000-0000000ca001";
const B = "00000000-0000-0000-0000-0000000ca002";
const DOC = "00000000-0000-0000-0000-0000000ca0d1";
const COPY = "00000000-0000-0000-0000-0000000ca0d2";
const MIME = "application/vnd.simplesurface.simpleslides+json";

describe("carryKit: a deck's kit goes with a copy or a move of the document", () => {
  let dir: string;
  const deck = rebuildDeck(batteryWritten({ pages: 2 }), KIT).deck;
  const at = `workspaces/${A}/deck.json`;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "ss-h-kit-"));
    process.env.LOCAL_FILE_STORE_DIR = dir;
    delete process.env.GCS_BUCKET_NAME;
    await putFile(at, Buffer.from(JSON.stringify(deck)), MIME);
    await putFile(kitPath(A, DOC, deck.kit!.sha)!, kitBytes(KIT).bytes, "application/json");
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("without it a copy has no kit; duplicated in its workspace, the copy's kit is there", async () => {
    expect(await readDeckKit(A, COPY, deck)).toBeNull();
    expect(
      await carryKit({ workspaceId: A, documentId: DOC }, { workspaceId: A, documentId: COPY }, at)
    ).toBe(true);
    expect(await readDeckKit(A, COPY, deck)).toEqual(KIT);
    // A second carry leaves it as it is.
    expect(
      await carryKit({ workspaceId: A, documentId: DOC }, { workspaceId: A, documentId: COPY }, at)
    ).toBe(false);
  });

  it("moved to another workspace (same id), or cloned into one, the kit is there", async () => {
    expect(await readDeckKit(B, DOC, deck)).toBeNull();
    expect(
      await carryKit({ workspaceId: A, documentId: DOC }, { workspaceId: B, documentId: DOC }, at)
    ).toBe(true);
    expect(await readDeckKit(B, DOC, deck)).toEqual(KIT);
  });

  it("a v1 deck, a missing deck and the same place carry nothing", async () => {
    const v1 = `workspaces/${A}/v1.json`;
    await putFile(v1, Buffer.from(JSON.stringify({ ...deck, v: 1 })), MIME);
    expect(
      await carryKit({ workspaceId: A, documentId: DOC }, { workspaceId: B, documentId: COPY }, v1)
    ).toBe(false);
    expect(
      await carryKit(
        { workspaceId: A, documentId: DOC },
        { workspaceId: B, documentId: COPY },
        null
      )
    ).toBe(false);
    expect(
      await carryKit({ workspaceId: A, documentId: DOC }, { workspaceId: A, documentId: DOC }, at)
    ).toBe(false);
  });
});
