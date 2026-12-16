/**
 * One check-out bar for every kind (lib/collab/checkout-kind.ts): which check-out a format has, as the API's leaseTypeOf
 * says; and the work an editor registers to be saved before a check-in.
 */
import { describe, expect, it } from "vitest";
import { checkoutKindOf, onBeforeCheckIn, runBeforeCheckIn } from "../checkout-kind";

describe("checkoutKindOf", () => {
  it("a simpledoc has its own; every stored file with check-out is a file, a deck included", () => {
    expect(checkoutKindOf("simpledoc")).toBe("simpledoc");
    for (const f of ["docx", "xlsx", "pptx", "simpleslides"])
      expect(checkoutKindOf(f)).toBe("file");
    for (const f of ["pdf", "image", "other"]) expect(checkoutKindOf(f)).toBeNull();
  });
});

describe("before check-in", () => {
  it("runs the document's registered work once, never throws, and stops after undo", async () => {
    let n = 0;
    const undo = onBeforeCheckIn("d1", async () => {
      n += 1;
      throw new Error("save failed");
    });
    await runBeforeCheckIn("d1");
    await runBeforeCheckIn("d2");
    expect(n).toBe(1);
    undo();
    await runBeforeCheckIn("d1");
    expect(n).toBe(1);
  });
});
