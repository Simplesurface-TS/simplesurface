/**
 * K3: an invite is claimed only with the person's Clerk VERIFIED PRIMARY address. A secondary address, or a primary
 * Clerk has not verified, gives nothing to claim with.
 */
import { describe, expect, it } from "vitest";
import { verifiedPrimaryFromWebhook, verifiedPrimaryOf } from "../clerk-email.js";

describe("verifiedPrimaryOf", () => {
  const addresses = [
    { id: "e1", email: "Joshua@Simplesurface.ai", verified: true },
    { id: "e2", email: "priya.rao.test@gmail.com", verified: true },
    { id: "e3", email: "new@gmail.com", verified: false },
  ];

  it("the verified primary, lower-cased", () => {
    expect(verifiedPrimaryOf(addresses, "e1")).toBe("joshua@simplesurface.ai");
  });

  it("an unverified primary claims nothing", () => {
    expect(verifiedPrimaryOf(addresses, "e3")).toBeNull();
  });

  it("only the primary counts: a verified secondary is never returned", () => {
    expect(verifiedPrimaryOf(addresses, "e1")).not.toBe("priya.rao.test@gmail.com");
    expect(verifiedPrimaryOf(addresses, null)).toBeNull();
    expect(verifiedPrimaryOf(addresses, "missing")).toBeNull();
  });
});

describe("verifiedPrimaryFromWebhook (user.created payload)", () => {
  it("reads Clerk's snake_case addresses and their verification", () => {
    const data = {
      primary_email_address_id: "e1",
      email_addresses: [
        { id: "e1", email_address: "Priya@Ardent.co", verification: { status: "verified" } },
        { id: "e2", email_address: "other@ardent.co", verification: { status: "verified" } },
      ],
    };
    expect(verifiedPrimaryFromWebhook(data)).toBe("priya@ardent.co");
    expect(
      verifiedPrimaryFromWebhook({
        ...data,
        email_addresses: [
          { id: "e1", email_address: "priya@ardent.co", verification: { status: "unverified" } },
        ],
      })
    ).toBeNull();
    expect(verifiedPrimaryFromWebhook({})).toBeNull();
  });
});
