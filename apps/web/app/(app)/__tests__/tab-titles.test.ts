/** Local walk, 21 Oct: Billing and Organization tabs use the app's "<page> · Simplesurface" title. */
import { describe, expect, it } from "vitest";
import { metadata as billing } from "../settings/billing/layout";
import { metadata as organization } from "../organization/layout";

describe("app tab titles", () => {
  it("Billing and Organization read as the page, never the marketing line", () => {
    expect(billing.title).toBe("Billing · Simplesurface");
    expect(organization.title).toBe("Organization · Simplesurface");
  });
});
