/**
 * Launch A-N5 — the words the filing gate and file jobs say server-side for a company's shared balance.
 */
import { describe, expect, it } from "vitest";
import { askAdmins, orgRefusalWords, orgRoleOf } from "../org-billing.js";

describe("askAdmins", () => {
  it("names one admin, several admins, or none on record", () => {
    expect(askAdmins(["Joshua Soans"])).toBe("Ask Joshua Soans, your company's admin,");
    expect(askAdmins(["A", "B"])).toBe("Ask A or B, your company's admins,");
    expect(askAdmins(["A", "B", "C", "D"])).toBe("Ask A, B or C, your company's admins,");
    expect(askAdmins([])).toBe("Ask your company's admin");
  });
});

describe("orgRefusalWords", () => {
  it("a member is told which admin to ask; never to add funds themselves", () => {
    expect(
      orgRefusalWords(
        { role: "member", admins: ["Joshua Soans"] },
        "not_set_up",
        "so nothing was added"
      )
    ).toBe(
      "Your company's shared balance isn't set up yet, so nothing was added. Ask Joshua Soans, your company's admin, to set it up."
    );
    expect(orgRefusalWords({ role: "member", admins: [] }, "empty", "so nothing was added")).toBe(
      "Your company's balance is empty, so nothing was added. Ask your company's admin to add funds."
    );
  });

  it("an admin is never told to contact their admin", () => {
    const words = orgRefusalWords(
      { role: "admin", admins: [] },
      "not_set_up",
      "so nothing was added"
    );
    expect(words).toBe(
      "Your company's shared balance isn't set up yet, so nothing was added. Set it up in Settings, Billing."
    );
    expect(words).not.toMatch(/admin/i);
  });
});

describe("orgRoleOf", () => {
  it("only Clerk's admin role is an admin", () => {
    expect(orgRoleOf("admin")).toBe("admin");
    expect(orgRoleOf("member")).toBe("member");
    expect(orgRoleOf("billing_manager")).toBe("member");
    expect(orgRoleOf(null)).toBe("member");
  });
});
