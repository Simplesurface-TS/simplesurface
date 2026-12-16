import { describe, expect, it } from "vitest";
import { MODEL_REGISTRY } from "../../lib/model-registry.js";
import { compatibilityForModel, compatibilityForProvider } from "../compatibility.js";
import { isUserSelectableChatModel, providerForModel } from "../provider-for-model.js";

describe("provider compatibility contract", () => {
  it("defines compatibility for every cataloged model provider", () => {
    for (const info of Object.values(MODEL_REGISTRY)) {
      const compatibility = compatibilityForModel(info.id);
      expect(compatibility, info.id).not.toBeNull();
      expect(compatibility!.provider).toBe(info.provider);
      expect(compatibility!.outputCanonicalizedByAdapter).toBe(true);
    }
  });

  it("attaches compatibility to every currently selectable chat model", () => {
    for (const info of Object.values(MODEL_REGISTRY)) {
      if (!isUserSelectableChatModel(info.id)) continue;
      const resolved = providerForModel(info.id);
      expect(resolved, info.id).not.toBeNull();
      expect(resolved!.compatibility.provider).toBe(info.provider);
      expect(resolved!.compatibility.outputCanonicalizedByAdapter).toBe(true);
    }
  });

  it("keeps future Gemini models cataloged but not chat-exposable until an adapter exists", () => {
    expect(compatibilityForProvider("gemini").provider).toBe("gemini");
    expect(compatibilityForProvider("gemini").supportsForcedToolChoice).toBe(false);
    expect(providerForModel("gemini-2.5-flash")).toBeNull();
    expect(isUserSelectableChatModel("gemini-2.5-flash")).toBe(false);
  });
});
