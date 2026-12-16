import { describe, expect, it } from "vitest";
import { appRedirects } from "./app-redirects";

describe("app redirects", () => {
  it("sends /terms and /privacy to the legal pages", () => {
    const bySource = Object.fromEntries(appRedirects.map((r) => [r.source, r.destination]));
    expect(bySource["/terms"]).toBe("/legal/terms");
    expect(bySource["/privacy"]).toBe("/legal/privacy");
  });

  it("sends the old Looks help page to Styles, in the app and on the public docs", () => {
    const bySource = Object.fromEntries(appRedirects.map((r) => [r.source, r.destination]));
    expect(bySource["/help/looks"]).toBe("/help/styles");
    expect(bySource["/docs/looks"]).toBe("/docs/styles");
  });
});
