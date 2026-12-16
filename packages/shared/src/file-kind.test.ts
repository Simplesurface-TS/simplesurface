import { describe, expect, it } from "vitest";
import { fileKind, readableUploadMimeType } from "./file-kind.js";

describe("fileKind", () => {
  it.each([
    // [format, mimeType, name, kind]
    ["simpledoc", "application/vnd.simplesurface.simpledoc+json", "Notes", "simpledoc"],
    [
      "simpleslides",
      "application/vnd.simplesurface.simpleslides+json",
      "Battery deck",
      "simpleslides",
    ],
    ["pdf", "application/pdf", "report.pdf", "pdf"],
    ["other", "application/pdf", "report", "pdf"],
    [
      "docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "a.docx",
      "word",
    ],
    [
      "pptx",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "b.pptx",
      "slides",
    ],
    ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "c.xlsx", "data"],
    ["other", "text/csv", "d.csv", "data"],
    ["other", "application/octet-stream", "e.TSV", "data"],
    ["other", "text/tab-separated-values", "e", "data"],
    ["other", "application/json", "f.json", "data"],
    ["other", "text/plain", "g.txt", "text"],
    ["other", "", "h.md", "text"],
    ["other", "text/markdown", "h", "text"],
    ["image", "image/png", "i.png", null],
    ["other", "application/zip", "j.zip", null],
    ["other", "application/octet-stream", "no-extension", null],
  ])("%s / %s / %s → %s", (format, mime, name, kind) => {
    expect(fileKind(format, mime, name)).toBe(kind);
  });
});

describe("readableUploadMimeType", () => {
  it("names the stored MIME type from the extension, whatever the browser said", () => {
    expect(readableUploadMimeType("Notes.MD")).toBe("text/markdown");
    expect(readableUploadMimeType("rows.tsv")).toBe("text/tab-separated-values");
    expect(readableUploadMimeType("deck.pptx")).toBe(
      "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    );
  });
  it("is null for files Moe can't read", () => {
    expect(readableUploadMimeType("photo.png")).toBeNull();
    expect(readableUploadMimeType("archive.zip")).toBeNull();
    expect(readableUploadMimeType("README")).toBeNull();
  });
});
