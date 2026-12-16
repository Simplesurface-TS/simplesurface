/**
 * The workflow runtime's bench keys and the dynamic kinds (workflow:, library:): every default is defined and passes
 * its own contract, the getters read the content scope, and the bench can create a workflow or a library skill by
 * name with no code (only the type, size, secret and NUL checks apply to them).
 */
import { describe, expect, it } from "vitest";
import { WORKFLOW_KEYS, contentKeyMeta, ContentKeySchema } from "@simplesurface/shared";
import { WORKFLOW_DEFAULTS, wfCopy, wfSetting } from "../keys.js";
import {
  EMPTY_SNAPSHOT,
  defineDynamic,
  dynamicKeys,
  dynamicValue,
  registeredDefaults,
  withContentScope,
  __unregisterDynamicForTests,
} from "../../moe-content/store.js";
import { failed, runContract } from "../../moe-content/contract.js";

const draft = <T>(drafts: Record<string, unknown>, fn: () => T): T =>
  withContentScope(
    { snap: EMPTY_SNAPSHOT, drafts: new Map(Object.entries(drafts)), draftOf: "admin" },
    fn
  );

describe("the runtime's keys", () => {
  it("every key has a repo default, registered, inside its range, passing its contract", () => {
    expect(Object.keys(WORKFLOW_DEFAULTS).sort()).toEqual(WORKFLOW_KEYS.map((k) => k.key).sort());
    for (const meta of WORKFLOW_KEYS) {
      const def = registeredDefaults().get(meta.key);
      expect(def, meta.key).toBe(WORKFLOW_DEFAULTS[meta.key as keyof typeof WORKFLOW_DEFAULTS]);
      const tests = runContract(meta.key, def, { def });
      expect(failed(tests), `${meta.key}: ${JSON.stringify(tests.filter((t) => !t.ok))}`).toBe(
        false
      );
    }
  });

  it("settings and copy read the content scope (a draft changes them)", () => {
    expect(wfSetting("signoff_cents")).toBe(400);
    expect(draft({ "setting:wf.signoff_cents": 600 }, () => wfSetting("signoff_cents"))).toBe(600);
    expect(wfCopy("STOPPED", { kept: 9, units: "sections", cost: "95¢" })).toBe(
      "Stopped. 9 sections kept. 95¢."
    );
    expect(
      draft({ "copy:wf.STOPPED": "Halted with {{kept}} {{units}}; {{charged}}." }, () =>
        wfCopy("STOPPED", { kept: 2, units: "parts", charged: "$0.10" })
      )
    ).toBe("Halted with 2 parts; $0.10.");
  });
});

describe("dynamic keys: created on the bench by name", () => {
  it("workflow:<id> and library:<name> are content keys with json values", () => {
    for (const k of ["workflow:compare-five", "library:market-size"]) {
      expect(ContentKeySchema.safeParse(k).success, k).toBe(true);
      expect(contentKeyMeta(k)).toMatchObject({ key: k, value: "json" });
    }
    expect(contentKeyMeta("workflow:Bad Name")).toBeUndefined();
    expect(contentKeyMeta("library:")).toBeUndefined();
  });

  it("only type, size, secret and NUL checks apply: a malformed definition still saves (its draft run fails)", () => {
    const tests = runContract("workflow:anything", { steps: "not a list" }, { def: undefined });
    expect(failed(tests)).toBe(false);
    const secret = runContract(
      "library:leak",
      { when: "x", body: "sk-abcdefghijklmnopqrstuvwxyz123456" },
      { def: undefined }
    );
    expect(secret.find((t) => t.id === "no_secrets")?.ok).toBe(false);
  });

  it("a draft creates a key; the repo can seed one; a null draft removes an unseeded one", () => {
    expect(dynamicKeys("library:")).toEqual([]);
    const entry = { when: "Sizing a market", body: "…" };
    draft({ "library:market-size": entry }, () => {
      expect(dynamicKeys("library:")).toEqual(["library:market-size"]);
      expect(dynamicValue("library:market-size")).toEqual(entry);
    });
    defineDynamic("library:seeded", entry);
    try {
      expect(dynamicKeys("library:")).toEqual(["library:seeded"]);
      draft({ "library:new-one": entry }, () =>
        expect(dynamicKeys("library:")).toEqual(["library:new-one", "library:seeded"])
      );
      draft({ "library:new-one": null }, () => expect(dynamicValue("library:new-one")).toBeNull());
    } finally {
      __unregisterDynamicForTests("library:seeded");
    }
  });
});
