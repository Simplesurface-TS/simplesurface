/**
 * Tests for the authorization helpers.
 *
 * We test the pure comparator (`workspaceRoleAtLeast`) directly;
 * the DB-touching helpers are covered by integration tests in a
 * follow-up when we wire them through Fastify inject(). For now
 * the pure logic is the most error-prone part and gets locked in.
 */

import { describe, expect, it } from "vitest";
import { workspaceRoleAtLeast } from "./authz";

describe("workspaceRoleAtLeast", () => {
  it("owner >= any role", () => {
    expect(workspaceRoleAtLeast("owner", "owner")).toBe(true);
    expect(workspaceRoleAtLeast("owner", "editor")).toBe(true);
    expect(workspaceRoleAtLeast("owner", "viewer")).toBe(true);
  });

  it("editor >= editor and viewer, not owner", () => {
    expect(workspaceRoleAtLeast("editor", "owner")).toBe(false);
    expect(workspaceRoleAtLeast("editor", "editor")).toBe(true);
    expect(workspaceRoleAtLeast("editor", "viewer")).toBe(true);
  });

  it("viewer only equals viewer", () => {
    expect(workspaceRoleAtLeast("viewer", "owner")).toBe(false);
    expect(workspaceRoleAtLeast("viewer", "editor")).toBe(false);
    expect(workspaceRoleAtLeast("viewer", "viewer")).toBe(true);
  });
});
