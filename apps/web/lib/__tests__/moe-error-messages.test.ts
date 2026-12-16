import { describe, expect, it } from "vitest";

import {
  balanceOverLine,
  humanizeMoeError,
  moeErrorAction,
  moeErrorHeading,
  moeErrorLink,
  moeErrorRetryable,
  MOE_NOT_STARTED,
  MOE_SIGNED_OUT,
} from "../moe-error-messages";

describe("humanizeMoeError", () => {
  it("turns the raw firecrawl_timeout leak into plain, actionable English", () => {
    const out = humanizeMoeError("firecrawl_timeout: search foo exceeded 30000ms");
    expect(out).toMatch(/web search took too long/i);
    expect(out).not.toMatch(/firecrawl_timeout|30000ms/);
  });

  it("maps billing/access errors to add-funds copy, in balance terms (never credits or a trial)", () => {
    for (const code of ["trial_expired", "insufficient_budget", "out_of_budget"]) {
      expect(humanizeMoeError(code)).toMatch(/add funds/i);
      expect(humanizeMoeError(code)).not.toMatch(/credit|trial/i);
    }
  });

  it("only a real 402 or our own balance codes say the balance ran out", () => {
    expect(humanizeMoeError("402")).toMatch(/add funds/i);
    expect(humanizeMoeError("402 Payment Required")).toMatch(/balance has run out/i);
    expect(humanizeMoeError("out_of_budget")).toMatch(/balance has run out/i);
  });

  it("a provider failure never reads as a balance problem, whatever words it carries", () => {
    const transient = [
      "503 Service Unavailable",
      "500 Internal Server Error: upstream said insufficient credit",
      "OpenRouter 402: insufficient credits on the host account",
      "request timed out after 60000ms",
      "ETIMEDOUT",
      "fetch failed",
      "TypeError: network error",
      "socket hang up econnreset",
    ];
    for (const raw of transient) {
      const out = humanizeMoeError(raw);
      expect(out, raw).toMatch(/try again/i);
      expect(out, raw).not.toMatch(/add funds|top up|balance|credit|buy/i);
    }
  });

  it("explains what the new research engine can't do yet", () => {
    expect(humanizeMoeError("agents_paused")).toMatch(/Custom agents are paused/);
  });

  it("maps rate-limit, cancel, and server errors", () => {
    expect(humanizeMoeError("429 rate limit exceeded")).toMatch(/rate-limited/i);
    expect(humanizeMoeError("AbortError: aborted")).toBe("Stopped.");
    expect(humanizeMoeError("502 Bad Gateway")).toMatch(/our side/i);
  });

  it("falls back to a calm generic message — never the raw code — for unknowns", () => {
    const raw = "TypeError: Cannot read properties of undefined (reading 'x')";
    const out = humanizeMoeError(raw);
    expect(out).toMatch(/couldn't finish that reply/i);
    expect(out).not.toMatch(/rephras/i);
    expect(out).not.toContain("TypeError");
    expect(out).not.toContain("undefined");
  });

  it("words the server's model-service failure plainly, never as a wording problem", () => {
    const out = humanizeMoeError("model_unavailable");
    expect(out).toBe(
      "Moe's model service isn't responding right now. Please try again in a few minutes."
    );
    expect(humanizeMoeError("run_errored")).not.toMatch(/rephras/i);
  });

  it("a second Retry while the first is running says so plainly", () => {
    expect(humanizeMoeError("retry_running")).toBe(
      "Moe is already trying this question again. The answer will appear here when it's ready."
    );
  });

  it("a question sent while the chat is still answering says so, and offers to send it again", () => {
    expect(humanizeMoeError("run_running")).toMatch(/^Moe is still answering in this chat\./);
    expect(moeErrorHeading("run_running")).toBe("Didn't start.");
    expect(moeErrorAction("run_running")).toBe("Resend");
  });

  it("a turn stopped at its whole-turn deadline says it timed out (B-2)", () => {
    expect(humanizeMoeError("turn_deadline")).toMatch(/took too long and timed out/);
    expect(moeErrorHeading("turn_deadline")).toBe("Couldn't complete.");
    expect(moeErrorAction("turn_deadline")).toBe("Retry");
  });

  // Launch B-6: under the billing rule the balance gate is the only money stop, so its refusal must lead somewhere.
  it("a balance that ran out has its own heading and Add funds in place of Retry", () => {
    for (const code of ["out_of_budget", "insufficient_budget", "insufficient_credit", "402"]) {
      expect(moeErrorHeading(code), code).toBe("Out of funds.");
      expect(moeErrorHeading(code), code).not.toMatch(/something went wrong/i);
      expect(moeErrorLink(code), code).toEqual({ href: "/settings/billing", label: "Add funds" });
      expect(moeErrorRetryable(code), code).toBe(false);
    }
    expect(humanizeMoeError("out_of_budget")).toBe(
      "Your balance has run out. Add funds to keep going."
    );
  });

  it("the same for trial_expired, in dollars-and-funds words only", () => {
    expect(moeErrorHeading("trial_expired")).toBe("Funds needed.");
    expect(moeErrorLink("trial_expired")).toEqual({
      href: "/settings/billing",
      label: "Add funds",
    });
    expect(moeErrorRetryable("trial_expired")).toBe(false);
    const shown = `${moeErrorHeading("trial_expired")} ${humanizeMoeError("trial_expired")}`;
    expect(shown).not.toMatch(/trial|plan|credit/i);
  });

  it("every other failure keeps its Retry, and a provider's 402 in a longer error is not a balance refusal", () => {
    expect(moeErrorRetryable("model_unavailable")).toBe(true);
    expect(moeErrorRetryable("run_running")).toBe(true);
    expect(moeErrorLink("model_unavailable")).toBeNull();
    expect(moeErrorRetryable("together 402: credit limit reached")).toBe(true);
    expect(moeErrorLink("together 402: credit limit reached")).toBeNull();
  });

  it("handles empty / nullish input", () => {
    expect(humanizeMoeError("")).toMatch(/something went wrong/i);
    expect(humanizeMoeError(null)).toMatch(/something went wrong/i);
    expect(humanizeMoeError(undefined)).toMatch(/something went wrong/i);
  });
});

describe("each cause the server names has its own plain line, and says what to do", () => {
  const refusals: [string, RegExp][] = [
    ["invalid_request:too_many_files", /up to 5 files.*send it again/i],
    ["invalid_request:too_many_images", /up to 5 images.*send it again/i],
    ["invalid_request:prompt_too_long", /over 4,000 characters.*shorten it/i],
    ["invalid_request:image_too_large", /images is too large/i],
    ["invalid_request:image_type", /PNG, JPEG, WebP and GIF/],
    ["payload_too_large", /fewer or smaller files/i],
    ["chat_too_long", /this chat is too long/i],
    ["llm_not_configured", /try again in a few minutes/i],
    ["no_models_available", /try again in a few minutes/i],
    ["model_not_available", /Start a new chat/i],
    ["tier_not_allowed", /isn't available on your account/i],
  ];
  it("a refusal reads 'Didn't start.' with its reason, and the button is Resend", () => {
    for (const [code, line] of refusals) {
      expect(moeErrorHeading(code), code).toBe("Didn't start.");
      expect(humanizeMoeError(code), code).toMatch(line);
      expect(humanizeMoeError(code), code).not.toMatch(/something went wrong|couldn't finish/i);
      expect(moeErrorAction(code), code).toBe("Resend");
    }
  });

  it("a failure that ran says so: model service down, answer not saved, server restarted", () => {
    expect(moeErrorHeading("model_unavailable")).toBe("Couldn't complete.");
    expect(humanizeMoeError("model_unavailable")).toMatch(/model service isn't responding/);
    expect(moeErrorHeading("run_not_saved")).toBe("Couldn't save the answer.");
    expect(humanizeMoeError("run_not_saved")).toBe(
      "Moe finished, but the answer wasn't saved. Send your question again."
    );
    expect(humanizeMoeError("run_interrupted")).toMatch(
      /server restarted.*send your question again/i
    );
    for (const code of ["model_unavailable", "run_not_saved", "run_interrupted"])
      expect(moeErrorAction(code)).toBe("Retry");
  });

  it("the lines the chat writes itself (another question running, the daily limit) are shown as they are", () => {
    for (const line of [
      "Another of your questions is still running. Ask this one when it finishes.",
      "2 of your questions are still running. Ask this one when one of them finishes.",
      "You've reached today's limit on Moe. It resets in 3h.",
      "Too many requests — try again in 5s.",
      "Rate limited — try again shortly.",
    ]) {
      expect(humanizeMoeError(line)).toBe(line);
      expect(moeErrorHeading(line)).toBe("Didn't start.");
      expect(moeErrorAction(line)).toBe("Resend");
    }
  });

  it("only an error nobody named gets the generic words", () => {
    expect(moeErrorHeading("TypeError: x is undefined")).toBe(
      "Couldn't complete — something went wrong"
    );
    expect(humanizeMoeError("TypeError: x is undefined")).toBe(
      "Moe couldn't finish that reply. Please try again."
    );
  });
});

describe("a turn that never started (point 67)", () => {
  it("reads 'Didn't start.' with a Resend button, and no line repeating the button", () => {
    expect(moeErrorHeading(MOE_NOT_STARTED)).toBe("Didn't start.");
    expect(humanizeMoeError(MOE_NOT_STARTED)).toBe("");
    expect(moeErrorAction(MOE_NOT_STARTED)).toBe("Resend");
  });

  it("leaves other failures as they were", () => {
    expect(moeErrorHeading("run_errored")).toBe("Couldn't complete — something went wrong");
    expect(moeErrorAction("run_errored")).toBe("Retry");
  });
});

describe("a lapsed sign-in", () => {
  it("reads 'You're signed out. Sign in again, then resend.'", () => {
    expect(`${moeErrorHeading(MOE_SIGNED_OUT)} ${humanizeMoeError(MOE_SIGNED_OUT)}`).toBe(
      "You're signed out. Sign in again, then resend."
    );
    expect(moeErrorAction(MOE_SIGNED_OUT)).toBe("Resend");
  });
});

describe("balanceOverLine: under Out of funds when the balance is below zero (walk 11 Nov)", () => {
  it("says the amount over comes off the next funds added", () => {
    expect(balanceOverLine(-0.23)).toBe("The $0.23 over comes off the next funds you add.");
    expect(balanceOverLine(-1.5)).toBe("The $1.50 over comes off the next funds you add.");
  });

  it("says nothing when the balance is not over, or not known", () => {
    expect(balanceOverLine(0)).toBeNull();
    expect(balanceOverLine(0.4)).toBeNull();
    expect(balanceOverLine(null)).toBeNull();
    expect(balanceOverLine(undefined)).toBeNull();
    expect(balanceOverLine(-0.001)).toBeNull();
  });
});
