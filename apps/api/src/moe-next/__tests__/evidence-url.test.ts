import { describe, expect, it } from "vitest";
import { newEvidence, normUrl, webSource } from "../evidence.js";

describe("normUrl", () => {
  it("keeps the query string, so different pages stay different", () => {
    expect(normUrl("https://x.com/report?id=1")).not.toBe(normUrl("https://x.com/report?id=2"));
  });

  it("ignores scheme, www, trailing slash, fragment, tracking params and param order", () => {
    const a = normUrl("https://www.X.com/a/?b=2&a=1&utm_source=nl#top");
    expect(a).toBe(normUrl("http://x.com/a?a=1&b=2"));
    expect(a).toBe("x.com/a?a=1&b=2");
  });

  it("drops a query made only of tracking params", () => {
    expect(normUrl("https://x.com/a?utm_medium=email&fbclid=abc")).toBe("x.com/a");
  });
});

describe("webSource", () => {
  it("gives two pasted links that differ only by query their own sources", () => {
    const ev = newEvidence();
    const one = webSource(ev, { url: "https://x.com/report?id=1" });
    const two = webSource(ev, { url: "https://x.com/report?id=2" });
    const again = webSource(ev, { url: "https://www.x.com/report?id=1#s2" });
    expect(one.id).not.toBe(two.id);
    expect(again.id).toBe(one.id);
  });
});
