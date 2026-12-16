import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  applyMarkdownEdit,
  applyMarkdownEditToDoc,
  deriveSnapshot,
  emptyStateUpdate,
  FRAGMENT_KEY,
} from "../yjs.js";
import { docToMarkdown } from "../serialize.js";

const mdOf = (state: Uint8Array): string => docToMarkdown(deriveSnapshot(state).json);

describe("emptyStateUpdate", () => {
  it("produces a loadable Yjs state with one empty paragraph", () => {
    const state = emptyStateUpdate();
    const snap = deriveSnapshot(state);
    expect(snap.json.type).toBe("doc");
    expect(snap.text).toBe("");
    expect(snap.wordCount).toBe(0);
    // The fragment Tiptap's Collaboration extension binds to must exist.
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, state);
    expect(ydoc.getXmlFragment(FRAGMENT_KEY).length).toBeGreaterThan(0);
  });
});

describe("applyMarkdownEdit", () => {
  it("replace swaps the whole document", () => {
    const next = applyMarkdownEdit(emptyStateUpdate(), "replace", "# New\n\nBody text.");
    const snap = deriveSnapshot(next);
    expect(snap.text).toContain("New");
    expect(snap.text).toContain("Body text.");
    expect(mdOf(next)).toContain("# New");
  });

  it("append adds after existing content", () => {
    const first = applyMarkdownEdit(emptyStateUpdate(), "replace", "First paragraph.");
    const second = applyMarkdownEdit(first, "append", "Second paragraph.");
    const md = mdOf(second);
    expect(md.indexOf("First paragraph.")).toBeGreaterThanOrEqual(0);
    expect(md.indexOf("First paragraph.")).toBeLessThan(md.indexOf("Second paragraph."));
  });

  it("prepend adds before existing content", () => {
    const first = applyMarkdownEdit(emptyStateUpdate(), "replace", "Body.");
    const second = applyMarkdownEdit(first, "prepend", "# Heading");
    const md = mdOf(second);
    expect(md.indexOf("# Heading")).toBeLessThan(md.indexOf("Body."));
  });

  it("append onto an empty doc does not leave a leading blank paragraph", () => {
    const next = applyMarkdownEdit(emptyStateUpdate(), "append", "Only line.");
    expect(deriveSnapshot(next).json.content).toHaveLength(1);
  });
});

describe("applyMarkdownEditToDoc + merge behaviour", () => {
  it("mutates a live Y.Doc and passes the transaction origin through", () => {
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, applyMarkdownEdit(emptyStateUpdate(), "replace", "before"));

    const origins: unknown[] = [];
    ydoc.on("update", (_u: Uint8Array, origin: unknown) => origins.push(origin));

    const marker = { source: "local", context: { userId: "u1" } };
    applyMarkdownEditToDoc(ydoc, "append", "after", marker);

    const md = docToMarkdown(deriveSnapshot(Y.encodeStateAsUpdate(ydoc)).json);
    expect(md).toContain("before");
    expect(md.indexOf("before")).toBeLessThan(md.indexOf("after"));
    expect(origins).toContain(marker);
  });

  it("keeps the same doc GUID (an incremental update, not a fresh doc)", () => {
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, emptyStateUpdate());
    const guid = ydoc.guid;
    applyMarkdownEditToDoc(ydoc, "replace", "# New");
    expect(ydoc.guid).toBe(guid);
  });

  it("produces state that still merges with a stale client update", () => {
    const base = applyMarkdownEdit(emptyStateUpdate(), "replace", "shared base");

    // A "client" that has `base` makes its own local edit.
    const client = new Y.Doc();
    Y.applyUpdate(client, base);
    const clientBefore = Y.encodeStateVector(client);
    client.transact(() => {
      const frag = client.getXmlFragment(FRAGMENT_KEY);
      const p = frag.get(0) as Y.XmlElement;
      (p.get(0) as Y.XmlText).insert(0, "LOCAL ");
    });
    const clientDelta = Y.encodeStateAsUpdate(client, clientBefore);

    // Server applies an agent edit to `base` in parallel.
    const serverState = applyMarkdownEdit(base, "append", "agent addition");

    // Both converge when the client delta is applied on top of the server state.
    const merged = new Y.Doc();
    Y.applyUpdate(merged, serverState);
    Y.applyUpdate(merged, clientDelta);
    const mergedText = deriveSnapshot(Y.encodeStateAsUpdate(merged)).text;
    expect(mergedText).toContain("LOCAL");
    expect(mergedText).toContain("agent addition");
  });
});

describe("deriveSnapshot", () => {
  it("returns json/text/wordCount consistent with each other", () => {
    const state = applyMarkdownEdit(emptyStateUpdate(), "replace", "one two three four five");
    const snap = deriveSnapshot(state);
    expect(snap.wordCount).toBe(5);
    expect(snap.text).toBe("one two three four five");
    expect(snap.json.type).toBe("doc");
  });
});
