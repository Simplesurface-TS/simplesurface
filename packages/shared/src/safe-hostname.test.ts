import { describe, expect, it } from "vitest";
import { EXA_LIBRARY_LABEL, isExaLibraryUrl, safeHostname } from "./safe-hostname.js";

describe("safeHostname", () => {
  it("strips the leading www. from a normal URL", () => {
    expect(safeHostname("https://www.example.com/a/b?c=1")).toBe("example.com");
  });

  it("keeps a bare (non-www) hostname as-is", () => {
    expect(safeHostname("https://news.example.co.in/story")).toBe("news.example.co.in");
  });

  it("falls back to 'web' for a non-absolute URL (e.g. a Bing redirect string)", () => {
    expect(safeHostname("/goto?url=CAESkQEB7keq...")).toBe("web");
  });

  it("falls back to 'web' for an empty string", () => {
    expect(safeHostname("")).toBe("web");
  });

  it("labels an attached image Moe read as 'attached image'", () => {
    expect(safeHostname("attachment://run-1/msg-1/2")).toBe("attached image");
    expect(safeHostname("document://00000000-0000-4000-8000-000000000001")).toBe("attached file");
  });

  it("falls back to 'web' for garbage input", () => {
    expect(safeHostname("not a url at all")).toBe("web");
  });

  it("labels an Exa library page instead of naming exa.ai as the publisher (#53)", () => {
    expect(safeHostname("https://exa.ai/library/publication/supply-chain-bpo-market")).toBe(
      EXA_LIBRARY_LABEL
    );
    expect(safeHostname("https://www.exa.ai/library/organization/zwitch")).toBe(EXA_LIBRARY_LABEL);
  });
});

describe("isExaLibraryUrl", () => {
  it("is true only for pages under exa.ai/library/", () => {
    expect(isExaLibraryUrl("https://exa.ai/library/publication/x")).toBe(true);
    expect(isExaLibraryUrl("https://exa.ai/blog/launch")).toBe(false);
    expect(isExaLibraryUrl("https://notexa.ai/library/x")).toBe(false);
    expect(isExaLibraryUrl("not a url")).toBe(false);
  });
});
