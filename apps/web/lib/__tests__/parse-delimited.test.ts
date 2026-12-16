import { describe, expect, it } from "vitest";
import { parseDelimited } from "../parse-delimited";

describe("parseDelimited", () => {
  it("splits plain rows and cells", () => {
    expect(parseDelimited("a,b,c\n1,2,3\n")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
  });

  it("keeps every cell as the text written — no number or date conversion", () => {
    expect(parseDelimited("sku,price,qty\n007,1250.00,1e3\n")).toEqual([
      ["sku", "price", "qty"],
      ["007", "1250.00", "1e3"],
    ]);
  });

  it("reads a quoted cell that holds the delimiter", () => {
    expect(parseDelimited('name,price\n"Orbit, large",12.50\n')).toEqual([
      ["name", "price"],
      ["Orbit, large", "12.50"],
    ]);
  });

  it("reads a quoted cell that holds line breaks, in LF and CRLF form", () => {
    expect(parseDelimited('a,b\n"line one\nline two",x\n')).toEqual([
      ["a", "b"],
      ["line one\nline two", "x"],
    ]);
    expect(parseDelimited('a,b\r\n"one\r\ntwo",x\r\n')).toEqual([
      ["a", "b"],
      ["one\r\ntwo", "x"],
    ]);
  });

  it("reads doubled quotes inside a quoted cell as one quote", () => {
    expect(parseDelimited('a\n"He said ""hi"""\n')).toEqual([["a"], ['He said "hi"']]);
  });

  it("handles CRLF and lone CR line endings", () => {
    expect(parseDelimited("a,b\r\n1,2\r\n3,4")).toEqual([
      ["a", "b"],
      ["1", "2"],
      ["3", "4"],
    ]);
    expect(parseDelimited("a,b\r1,2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("drops a leading byte-order mark", () => {
    expect(parseDelimited("﻿name,qty\nbolt,4")).toEqual([
      ["name", "qty"],
      ["bolt", "4"],
    ]);
  });

  it("skips empty lines but keeps rows that only have empty cells", () => {
    expect(parseDelimited("a,b\n\n1,2\n\n\n,\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
      ["", ""],
    ]);
  });

  it("keeps a final row that has no line ending", () => {
    expect(parseDelimited("a,b\n1,2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("keeps empty cells in the middle and at the end of a row", () => {
    expect(parseDelimited("a,,c,\n")).toEqual([["a", "", "c", ""]]);
  });

  it("splits tab-separated text and leaves commas alone", () => {
    expect(parseDelimited("name\tprice\nOrbit, large\t12.50\n", "\t")).toEqual([
      ["name", "price"],
      ["Orbit, large", "12.50"],
    ]);
  });

  it("reads an empty quoted cell as a cell, not a blank line", () => {
    expect(parseDelimited('""\n')).toEqual([[""]]);
  });

  it("returns no rows for empty text", () => {
    expect(parseDelimited("")).toEqual([]);
    expect(parseDelimited("\n\n")).toEqual([]);
  });

  it("keeps the rest of the file as one cell when a quote is never closed", () => {
    expect(parseDelimited('a,"open\nstill open')).toEqual([["a", "open\nstill open"]]);
  });
});
