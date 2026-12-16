import { describe, expect, it } from "vitest";
import { isPlainFileDoc, plainFileKind, prettyPrintJson } from "../plain-file";

describe("plainFileKind", () => {
  it("picks the view from the file name", () => {
    expect(plainFileKind({ format: "other", title: "Orbit price list.csv" })).toBe("csv");
    expect(plainFileKind({ format: "other", title: "rows.TSV" })).toBe("tsv");
    expect(plainFileKind({ format: "other", title: "export.json" })).toBe("json");
    expect(plainFileKind({ format: "other", title: "notes.txt" })).toBe("txt");
    expect(plainFileKind({ format: "other", title: "readme.md" })).toBe("md");
    expect(plainFileKind({ format: "other", title: "readme.markdown" })).toBe("md");
  });

  it("falls back to the MIME type when the name has no known extension", () => {
    expect(plainFileKind({ format: "other", title: "Prices", mimeType: "text/csv" })).toBe("csv");
    expect(
      plainFileKind({ format: "other", title: "Prices", mimeType: "text/csv; charset=utf-8" })
    ).toBe("csv");
    expect(
      plainFileKind({ format: "other", title: "Prices", mimeType: "text/tab-separated-values" })
    ).toBe("tsv");
    expect(plainFileKind({ format: "other", title: "Data", mimeType: "application/json" })).toBe(
      "json"
    );
    expect(plainFileKind({ format: "other", title: "Log", mimeType: "text/plain" })).toBe("txt");
    expect(plainFileKind({ format: "other", title: "Doc", mimeType: "text/markdown" })).toBe("md");
  });

  it("lets the name win over a generic MIME type", () => {
    expect(
      plainFileKind({ format: "other", title: "rows.csv", mimeType: "application/octet-stream" })
    ).toBe("csv");
  });

  it("returns null for files with no plain view", () => {
    expect(
      plainFileKind({ format: "other", title: "bundle.zip", mimeType: "application/zip" })
    ).toBe(null);
    expect(plainFileKind({ format: "other", title: "", mimeType: "" })).toBe(null);
  });

  it("only applies to files stored as other — a PDF or Office file keeps its own viewer", () => {
    expect(plainFileKind({ format: "pdf", title: "report.csv" })).toBe(null);
    expect(plainFileKind({ format: "xlsx", title: "model.csv" })).toBe(null);
    expect(plainFileKind({ format: "simpledoc", title: "notes.md" })).toBe(null);
    expect(isPlainFileDoc({ format: "other", title: "a.csv" })).toBe(true);
    expect(isPlainFileDoc({ format: "docx", title: "a.csv" })).toBe(false);
  });
});

describe("prettyPrintJson", () => {
  it("indents objects and arrays", () => {
    expect(prettyPrintJson('{"a":1,"b":[1,2],"c":{"d":null}}')).toBe(
      [
        "{",
        '  "a": 1,',
        '  "b": [',
        "    1,",
        "    2",
        "  ],",
        '  "c": {',
        '    "d": null',
        "  }",
        "}",
      ].join("\n")
    );
  });

  it("keeps numbers exactly as written", () => {
    expect(prettyPrintJson('{"price":1.10,"id":12345678901234567890,"n":1E3}')).toBe(
      ["{", '  "price": 1.10,', '  "id": 12345678901234567890,', '  "n": 1E3', "}"].join("\n")
    );
  });

  it("leaves punctuation inside strings alone", () => {
    expect(prettyPrintJson('{"a":"x, y: {z} \\" [w]"}')).toBe('{\n  "a": "x, y: {z} \\" [w]"\n}');
  });

  it("keeps empty containers on one line", () => {
    expect(prettyPrintJson('{"a":{},"b":[ ]}')).toBe('{\n  "a": {},\n  "b": []\n}');
  });

  it("handles a bare value and a leading byte-order mark", () => {
    expect(prettyPrintJson("42")).toBe("42");
    expect(prettyPrintJson('﻿{"a":1}')).toBe('{\n  "a": 1\n}');
  });

  it("returns null when the text is not valid JSON", () => {
    expect(prettyPrintJson("{not json")).toBe(null);
    expect(prettyPrintJson("")).toBe(null);
    expect(prettyPrintJson("a,b\n1,2")).toBe(null);
  });
});
