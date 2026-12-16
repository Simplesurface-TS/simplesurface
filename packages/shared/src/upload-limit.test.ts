import { describe, expect, it } from "vitest";
import {
  MAX_UPLOAD_BYTES,
  splitByUploadLimit,
  uploadNetworkLine,
  uploadSizeText,
  uploadTooBigLine,
} from "./upload-limit.js";

const MB = 1024 * 1024;

describe("upload limit", () => {
  it("is 30 MB", () => {
    expect(MAX_UPLOAD_BYTES).toBe(30 * MB);
  });

  it("names a file over the limit with its size and the limit", () => {
    expect(uploadTooBigLine("big-report.pdf", 41 * MB)).toBe(
      "big-report.pdf is 41 MB. Files can be up to 30 MB."
    );
  });

  it("rounds a just-over file up, never down to the limit", () => {
    expect(uploadSizeText(30 * MB + 1)).toBe("31 MB");
  });

  it("takes a file of exactly 30 MB", () => {
    const { fit, tooBig } = splitByUploadLimit([{ name: "a.pdf", size: 30 * MB }]);
    expect(fit).toHaveLength(1);
    expect(tooBig).toHaveLength(0);
  });

  it("refuses one file over the limit", () => {
    const { fit, lines } = splitByUploadLimit([{ name: "big-report.pdf", size: 41 * MB }]);
    expect(fit).toEqual([]);
    expect(lines).toEqual(["big-report.pdf is 41 MB. Files can be up to 30 MB."]);
  });

  it("sends the ones that fit and names the ones that don't", () => {
    const files = [
      { name: "a.pdf", size: 2 * MB },
      { name: "b.xlsx", size: 33 * MB },
      { name: "c.docx", size: 29 * MB },
      { name: "d.pptx", size: 60 * MB },
    ];
    const { fit, lines } = splitByUploadLimit(files);
    expect(fit.map((f) => f.name)).toEqual(["a.pdf", "c.docx"]);
    expect(lines).toEqual([
      "b.xlsx is 33 MB. Files can be up to 30 MB.",
      "d.pptx is 60 MB. Files can be up to 30 MB.",
    ]);
  });

  it("words a network failure plainly", () => {
    expect(uploadNetworkLine("a.pdf")).toBe(
      "Couldn't upload a.pdf. Check your connection and try again."
    );
  });
});
