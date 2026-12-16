/**
 * Wave 1 — loadFiles: the files a turn was given, each read by its reader, in order, scoped to the run's workspace.
 * The readers are the committed stubs (pdf/word/slides/data/simpledoc say plainly they can't read yet); plain text
 * is read by the foundation itself, so it is the readable file here.
 */
import { describe, expect, it, vi } from "vitest";
import { loadFiles, type FileRow, type FileSourceDeps } from "../load-files.js";

const WS = "11111111-1111-4111-8111-111111111111";
const OTHER_WS = "22222222-2222-4222-8222-222222222222";

const row = (id: string, over: Partial<FileRow> = {}): FileRow => ({
  id,
  workspaceId: WS,
  title: `${id}.txt`,
  format: "other",
  mimeType: "text/plain",
  storagePath: `workspaces/${WS}/${id}.txt`,
  ...over,
});

function deps(
  rows: FileRow[],
  bytes: Record<string, string>,
  markdown: Record<string, string> = {}
) {
  return {
    findDocuments: vi.fn(async (ids: string[]) => rows.filter((r) => ids.includes(r.id))),
    simpleDocMarkdown: vi.fn(async (id: string) => markdown[id] ?? null),
    readBytes: vi.fn(async (path: string) =>
      path in bytes ? new TextEncoder().encode(bytes[path]) : null
    ),
  } satisfies FileSourceDeps;
}

describe("loadFiles", () => {
  it("reads several files in the order given, each with its own reading", async () => {
    const d = deps([row("b"), row("a"), row("deck", { title: "Plan.pptx", format: "pptx" })], {
      [`workspaces/${WS}/a.txt`]: "Revenue was $1.2 billion.\n\nCosts were $0.4 billion.",
      [`workspaces/${WS}/b.txt`]: "Second file.",
      [`workspaces/${WS}/deck.txt`]: "ignored",
    });
    const files = await loadFiles(["a", "b", "deck"], WS, d);
    expect(files.map((f) => f.name)).toEqual(["a.txt", "b.txt", "Plan.pptx"]);
    // Each read file carries its document id, so its citations can open it.
    expect(files.map((f) => f.documentId)).toEqual(["a", "b", "deck"]);
    expect(files[0]?.reading).toEqual({
      ok: true,
      passages: ["Revenue was $1.2 billion.", "Costs were $0.4 billion."],
    });
    expect(files[1]?.reading).toEqual({ ok: true, passages: ["Second file."] });
    // The slides reader is still the stub: a plain reason, not a throw.
    expect(files[2]?.reading.ok).toBe(false);
    expect(d.findDocuments).toHaveBeenCalledTimes(1);
  });

  it("reads a simpleslides deck Moe made (it no longer says it can't read this kind of file)", async () => {
    const deck = JSON.stringify({
      kind: "simpleslides",
      v: 1,
      theme: "classic",
      title: "Battery deck",
      css: "",
      slides: [
        {
          id: "p2",
          html:
            '<section class="ss-slide"><h1 class="ss-title">Costs fell <em>40%</em></h1>' +
            '<main class="ss-body"><p>Pack prices fell to $139/kWh.</p></main>' +
            '<footer class="ss-foot"><div class="ss-source">Source: BNEF (2024)</div>' +
            '<div class="ss-page">02 / 05</div></footer></section>',
          refs: [],
          charts: [],
        },
      ],
    });
    const d = deps(
      [
        row("deck", {
          title: "Battery deck",
          format: "simpleslides",
          mimeType: "application/vnd.simplesurface.simpleslides+json",
          storagePath: `workspaces/${WS}/deck.json`,
        }),
      ],
      { [`workspaces/${WS}/deck.json`]: deck }
    );
    const [file] = await loadFiles(["deck"], WS, d);
    expect(file?.kind).toBe("simpleslides");
    expect(file?.reading).toEqual({
      ok: true,
      passages: ["Slide 1: Costs fell 40%: Pack prices fell to $139/kWh.\nSource: BNEF (2024)"],
    });
  });

  it("refuses a file from another workspace without naming it", async () => {
    const d = deps(
      [row("mine"), row("theirs", { workspaceId: OTHER_WS, title: "Secret plan.txt" })],
      {
        [`workspaces/${WS}/mine.txt`]: "Mine.",
        [`workspaces/${WS}/theirs.txt`]: "Not yours.",
      }
    );
    const files = await loadFiles(["theirs", "mine"], WS, d);
    expect(files[0]).toEqual({
      name: "An attached file",
      reading: { ok: false, reason: "Moe couldn't find this file in this workspace." },
    });
    expect(files[1]?.reading.ok).toBe(true);
    expect(d.readBytes).not.toHaveBeenCalledWith(`workspaces/${WS}/theirs.txt`);
  });

  it("says plainly when a file can't be read", async () => {
    const d = deps(
      [
        row("img", { title: "photo.png", format: "image", mimeType: "image/png" }),
        row("gone"),
        row("blank", { storagePath: null }),
        row("empty"),
      ],
      { [`workspaces/${WS}/empty.txt`]: "   " }
    );
    const files = await loadFiles(["img", "gone", "blank", "empty", "missing"], WS, d);
    expect(files.map((f) => f.reading)).toEqual([
      { ok: false, reason: "Moe can't read this kind of file yet." },
      { ok: false, reason: "The file's contents could not be found in storage." },
      { ok: false, reason: "This file has no content yet." },
      { ok: false, reason: "The file is empty." },
      { ok: false, reason: "Moe couldn't find this file in this workspace." },
    ]);
  });

  it("reads a simple.doc through its markdown, never through stored bytes", async () => {
    const d = deps(
      [row("sd", { title: "Notes", format: "simpledoc", storagePath: null })],
      {},
      {
        sd: "# Notes\n\nRevenue was $1.2 billion.",
      }
    );
    const files = await loadFiles(["sd"], WS, d);
    expect(d.simpleDocMarkdown).toHaveBeenCalledWith("sd");
    expect(d.readBytes).not.toHaveBeenCalled();
    expect(files[0]).toMatchObject({ name: "Notes", reading: { ok: true } });
    const reading = files[0]!.reading;
    expect(reading.ok && reading.passages.join("\n")).toContain("Revenue was $1.2 billion.");
  });

  it("turns a storage failure into a plain reason and reports it", async () => {
    const d = deps([row("a")], {});
    d.readBytes.mockRejectedValueOnce(new Error("ECONNRESET"));
    const onError = vi.fn();
    const files = await loadFiles(["a"], WS, d, onError);
    expect(files[0]?.reading).toEqual({ ok: false, reason: "Moe couldn't open this file." });
    expect(onError).toHaveBeenCalledWith(expect.any(Error), "a");
  });

  it("reads nothing when given no ids", async () => {
    const d = deps([], {});
    expect(await loadFiles([], WS, d)).toEqual([]);
    expect(d.findDocuments).not.toHaveBeenCalled();
  });
});
