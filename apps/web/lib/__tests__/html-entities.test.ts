import { describe, expect, it } from "vitest";
import { decodeHtmlEntities } from "../html-entities";

describe("decodeHtmlEntities", () => {
  it("turns the entities a page carries into their characters", () => {
    expect(decodeHtmlEntities("Share, Growth &amp; Trends")).toBe("Share, Growth & Trends");
    expect(decodeHtmlEntities("It&#39;s &quot;big&quot; &#x2014; &nbsp;ok")).toBe(
      'It\'s "big" —  ok'
    );
  });

  it("decodes once: what a page wrote as text stays text", () => {
    expect(decodeHtmlEntities("&amp;lt;b&amp;gt;")).toBe("&lt;b&gt;");
  });

  it("leaves unknown or malformed entities and plain text alone", () => {
    expect(decodeHtmlEntities("AT&T, R&D; &bogus; &#0;")).toBe("AT&T, R&D; &bogus; &#0;");
  });
});
