import { describe, expect, it } from "vitest";
import { collabRoleOf, dbRoleOf, emailDomainKey, isEmailAddress } from "./collab-people.js";

describe("emailDomainKey", () => {
  it("a company address counts by its domain", () => {
    expect(emailDomainKey("Priya@Ardent.co")).toBe("ardent.co");
    expect(emailDomainKey("rahul@ardent.co")).toBe(emailDomainKey("priya@ardent.co"));
  });

  it("a gmail.com address is its own domain: two gmail people are two domains", () => {
    expect(emailDomainKey("priya.rao.test@gmail.com")).toBe("priya.rao.test@gmail.com");
    expect(emailDomainKey("a@gmail.com")).not.toBe(emailDomainKey("b@gmail.com"));
    expect(emailDomainKey("someone@outlook.com")).toBe("someone@outlook.com");
  });
});

describe("isEmailAddress", () => {
  it.each([
    ["a@b.co", true],
    ["a@b", false],
    ["a b@c.co", false],
    ["", false],
  ])("%s → %s", (email, ok) => expect(isEmailAddress(email)).toBe(ok));
});

describe("roles", () => {
  it("map between the screens' names and the database's", () => {
    expect(collabRoleOf("owner")).toBe("owner");
    expect(collabRoleOf("editor")).toBe("edit");
    expect(collabRoleOf("viewer")).toBe("view");
    expect(dbRoleOf("edit")).toBe("editor");
    expect(dbRoleOf("view")).toBe("viewer");
  });
});
