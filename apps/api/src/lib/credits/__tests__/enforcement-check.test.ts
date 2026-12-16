import { describe, expect, it, vi } from "vitest";
import type { Database } from "../../../db/index.js";

const policyMock = vi.fn();
vi.mock("../metered-usage.js", () => ({
  getBillingPolicy: (...a: unknown[]) => policyMock(...a),
}));

import { checkEnforcementAtStartup, describeEnforcement } from "../enforcement-check.js";

const db = {} as Database;
const log = () => ({ warn: vi.fn(), error: vi.fn() });

describe("credit enforcement check (review H2)", () => {
  it("only 'enforce' counts as pinned; anything else gets a plain warning", () => {
    expect(describeEnforcement("enforce")).toEqual({
      mode: "enforce",
      pinned: true,
      warning: null,
    });
    for (const mode of ["warn", "off", null]) {
      const r = describeEnforcement(mode);
      expect(r.pinned).toBe(false);
      expect(r.warning).toBeTruthy();
    }
    expect(describeEnforcement("warn").warning).toMatch(/below \$0/);
  });

  it("is silent at startup when the row reads enforce", async () => {
    policyMock.mockResolvedValueOnce({ enforcementMode: "enforce" });
    const l = log();
    expect((await checkEnforcementAtStartup(db, l, "production")).pinned).toBe(true);
    expect(l.error).not.toHaveBeenCalled();
    expect(l.warn).not.toHaveBeenCalled();
  });

  it("logs at ERROR in production when the row reads warn, WARN elsewhere", async () => {
    policyMock.mockResolvedValue({ enforcementMode: "warn" });
    const prod = log();
    await checkEnforcementAtStartup(db, prod, "production");
    expect(prod.error).toHaveBeenCalledTimes(1);
    expect(prod.error.mock.calls[0]![0]).toMatchObject({
      event: "credit_enforcement_not_pinned",
      mode: "warn",
    });
    const dev = log();
    await checkEnforcementAtStartup(db, dev, "development");
    expect(dev.warn).toHaveBeenCalledTimes(1);
    expect(dev.error).not.toHaveBeenCalled();
  });

  it("never throws when the setting can't be read; flags it instead", async () => {
    policyMock.mockRejectedValueOnce(new Error("db down"));
    const l = log();
    const r = await checkEnforcementAtStartup(db, l, "production");
    expect(r).toMatchObject({ mode: null, pinned: false });
    expect(l.error).toHaveBeenCalledTimes(1);
  });
});
