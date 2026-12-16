/**
 * Sprint M2 / PR M2-A leg 3 — unit tests for the leaked block-directive strip.
 * Pins that the live-observed `table:Now…` leak is removed while legitimate
 * prose labels ("Note: …", "Table: …") and mid-string occurrences are untouched.
 */

import { describe, expect, it } from "vitest";
import { hasLeadingBlockDirective, stripLeadingBlockDirective } from "./moe-chat-text.js";

describe("stripLeadingBlockDirective", () => {
  it("strips the live-observed lowercase, no-space lead-in", () => {
    expect(stripLeadingBlockDirective("table:Now let me add a supplementary table.")).toBe(
      "Now let me add a supplementary table."
    );
    expect(stripLeadingBlockDirective("note:Quick observation")).toBe("Quick observation");
    expect(stripLeadingBlockDirective("code:const x = 1")).toBe("const x = 1");
    expect(stripLeadingBlockDirective("image:A cover graphic")).toBe("A cover graphic");
    expect(stripLeadingBlockDirective("text:Some prose")).toBe("Some prose");
  });

  it("leaves legitimate spaced / capitalized labels untouched (false-positive guard)", () => {
    expect(stripLeadingBlockDirective("Note: this figure is approximate.")).toBe(
      "Note: this figure is approximate."
    );
    expect(stripLeadingBlockDirective("Table: Q4 revenue")).toBe("Table: Q4 revenue");
    // spaced lowercase (has a space after the colon) is NOT the leak signature
    expect(stripLeadingBlockDirective("table: see the canvas")).toBe("table: see the canvas");
  });

  it("only strips at the string head, never mid-string", () => {
    expect(stripLeadingBlockDirective("See the table:Now section")).toBe(
      "See the table:Now section"
    );
    expect(stripLeadingBlockDirective("The code:foo variable")).toBe("The code:foo variable");
  });

  it("does not strip unrelated kinds or empty input", () => {
    expect(stripLeadingBlockDirective("chart:Data")).toBe("chart:Data");
    expect(stripLeadingBlockDirective("")).toBe("");
  });

  it("hasLeadingBlockDirective mirrors the strip decision", () => {
    expect(hasLeadingBlockDirective("table:Now")).toBe(true);
    expect(hasLeadingBlockDirective("Table: Q4")).toBe(false);
    expect(hasLeadingBlockDirective("hello world")).toBe(false);
  });
});
