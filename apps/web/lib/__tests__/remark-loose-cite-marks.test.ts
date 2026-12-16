import { describe, expect, it } from "vitest";
import { markerNumbers, splitLooseMarks } from "../remark-loose-cite-marks";

const known = new Set([1, 2, 3, 10, 11, 12]);
const joined = (parts: { value?: string }[] | null) =>
  (parts ?? []).map((p) => p.value ?? "").join("");

describe("splitLooseMarks", () => {
  it("returns null when the text holds no marker", () => {
    expect(splitLooseMarks("Revenue grew 4% in [2024] only.", known)).toBeNull();
  });

  it("turns a Source-column list of shown numbers into one chip node", () => {
    const parts = splitLooseMarks("[10, 11, 12]", known)!;
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({
      type: "looseCiteMark",
      data: { hName: "loose-cite-mark", hProperties: { "data-numbers": "10,11,12" } },
    });
  });

  it("keeps the words around a chip and drops numbers no source is shown under", () => {
    const parts = splitLooseMarks("India grew [2, 99] last year.", known)!;
    expect(parts.map((p) => p.type)).toEqual(["text", "looseCiteMark", "text"]);
    expect(parts[1]!.data).toMatchObject({ hProperties: { "data-numbers": "2" } });
  });

  it("takes out a raw harness marker and the space in front of it", () => {
    expect(joined(splitLooseMarks("Sales hit $4bn [S3.1].", known))).toBe("Sales hit $4bn.");
    expect(joined(splitLooseMarks("Both [S3.1, S7] agree [C2]", known))).toBe("Both agree");
  });

  it("takes out a number no source answers to, leaving no raw [7]", () => {
    expect(joined(splitLooseMarks("A claim [7] stands", known))).not.toMatch(/\[/);
  });

  it("with no sources at all, every marker goes", () => {
    const parts = splitLooseMarks("See [1] and [2, 3].", new Set())!;
    expect(parts.every((p) => p.type === "text")).toBe(true);
    expect(joined(parts)).not.toMatch(/\[/);
  });
});

describe("markerNumbers", () => {
  it("reads lists and ranges, and flags letter-style items", () => {
    expect(markerNumbers("2, 4-6")).toEqual({ numbers: [2, 4, 5, 6], hasOther: false });
    expect(markerNumbers("S3.1, 2")).toEqual({ numbers: [2], hasOther: true });
  });
});
