import { describe, expect, it } from "vitest";
import { fileKind, MAX_PASSAGES_PER_FILE, readerFor } from "../index.js";
import { fileKind as sharedFileKind } from "@simplesurface/shared";

const text = (s: string) => ({
  name: "notes.txt",
  mimeType: "text/plain",
  bytes: new TextEncoder().encode(s),
});

describe("readers index", () => {
  it("re-exports the shared fileKind", () => {
    expect(fileKind).toBe(sharedFileKind);
    expect(fileKind("other", "text/csv", "rows.csv")).toBe("data");
  });

  it("reads plain text into passages", async () => {
    expect(await readerFor("text")(text("One.\n\nTwo."))).toEqual({
      ok: true,
      passages: ["One.", "Two."],
    });
  });

  it("says when a long text file was only partly read", async () => {
    const long = Array.from(
      { length: MAX_PASSAGES_PER_FILE + 5 },
      (_, i) => `Paragraph ${i + 1}.`
    ).join("\n\n");
    const reading = await readerFor("text")(text(long));
    expect(reading.ok && reading.passages.length).toBe(MAX_PASSAGES_PER_FILE);
    expect(reading.ok && reading.note).toBe(
      "Read the first part of the file only; it is too long to read in full."
    );
  });

  it("says an empty text file is empty", async () => {
    expect(await readerFor("text")(text(" \n "))).toEqual({
      ok: false,
      reason: "The file is empty.",
    });
  });
});
