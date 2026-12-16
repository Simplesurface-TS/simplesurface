/**
 * Launch A-N5 — the run gate's company refusals, as the chat shows them.
 *
 * The API refuses a run with 402 `org_balance_not_set_up` (or `out_of_budget` on an empty company pool) and says who
 * the caller is: an admin is sent to set the balance up, a member is told which admin to ask. `lib/moe-run.ts` turns
 * the body into one plain line; the chat's error block shows that line as it is (never a raw code) and, for an
 * admin, a link to Billing.
 */
import { describe, expect, it } from "vitest";
import { askAdmins, billingRefusalLine, orgRefusalLine, orgRefusalLink } from "../org-billing-copy";
import {
  humanizeMoeError,
  moeErrorAction,
  moeErrorHeading,
  moeErrorLink,
} from "../moe-error-messages";

describe("askAdmins", () => {
  it("names one admin, several, or none on record", () => {
    expect(askAdmins(["Joshua Soans"])).toBe("Ask Joshua Soans, your company's admin,");
    expect(askAdmins(["A", "B", "C", "D"])).toBe("Ask A, B or C, your company's admins,");
    expect(askAdmins([])).toBe("Ask your company's admin");
    expect(askAdmins(undefined)).toBe("Ask your company's admin");
  });
});

describe("the run gate's company refusal in the chat", () => {
  const member = {
    error: "org_balance_not_set_up",
    scope: "org",
    role: "member",
    admins: ["Joshua Soans"],
  };
  const admin = { ...member, role: "admin", admins: [], setupPath: "/settings/billing" };

  it("a member is told which admin to ask; no link, no raw code", () => {
    const line = orgRefusalLine(member)!;
    expect(line).toBe(
      "Your company's shared balance isn't set up yet. Ask Joshua Soans, your company's admin, to set it up."
    );
    expect(humanizeMoeError(line)).toBe(line);
    expect(moeErrorHeading(line)).toBe("Didn't start.");
    expect(moeErrorAction(line)).toBe("Resend");
    expect(moeErrorLink(line)).toBeNull();
  });

  it("an admin gets a direct link to set it up, never 'ask your admin'", () => {
    const line = orgRefusalLine(admin)!;
    expect(line).not.toMatch(/ask/i);
    expect(humanizeMoeError(line)).toBe(line);
    expect(moeErrorLink(line)).toEqual({
      href: "/settings/billing",
      label: "Set up your company's balance",
    });
  });

  it("an empty company pool: a member asks the admin to add funds; the admin is linked to Billing", () => {
    const memberLine = orgRefusalLine({ ...member, error: "out_of_budget" })!;
    expect(memberLine).toBe(
      "Your company's balance has run out. Ask Joshua Soans, your company's admin, to add funds."
    );
    expect(orgRefusalLink(memberLine)).toBeNull();
    const adminLine = orgRefusalLine({ ...admin, error: "out_of_budget" })!;
    expect(moeErrorLink(adminLine)?.href).toBe("/settings/billing");
  });

  it("a personal balance is not a company refusal (the usual words apply)", () => {
    expect(orgRefusalLine({ error: "out_of_budget" })).toBeNull();
    expect(orgRefusalLine({ error: "out_of_budget", scope: "user" })).toBeNull();
    expect(humanizeMoeError("out_of_budget")).toBe(
      "Your balance has run out. Add funds to keep going."
    );
    // A personal balance that ran out gets Add funds, in place of Retry (launch B-6).
    expect(moeErrorLink("out_of_budget")).toEqual({
      href: "/settings/billing",
      label: "Add funds",
    });
  });
});

describe("billingRefusalLine (review S5): any surface that gets a billing refusal", () => {
  it("words a company refusal, a bare company code, and a personal 402; leaves other errors to the caller", () => {
    const err = (status: number, body: unknown) => Object.assign(new Error("x"), { status, body });
    expect(
      billingRefusalLine(
        err(402, { error: "org_balance_not_set_up", scope: "org", role: "member", admins: ["A"] })
      )
    ).toBe(
      "Your company's shared balance isn't set up yet. Ask A, your company's admin, to set it up."
    );
    expect(billingRefusalLine(err(402, { error: "org_balance_not_set_up" }))).toBe(
      "Your company's shared balance isn't set up yet. Ask your company's admin to set it up."
    );
    expect(billingRefusalLine(err(402, { error: "out_of_budget" }))).toBe(
      "Your balance has run out. Add funds to keep going."
    );
    expect(billingRefusalLine(err(500, { error: "internal" }))).toBeNull();
    expect(billingRefusalLine(new Error("network"))).toBeNull();
  });
});
