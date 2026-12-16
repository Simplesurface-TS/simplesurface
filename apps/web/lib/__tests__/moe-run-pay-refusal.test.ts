/**
 * K6 — in a workspace with more than one person, an empty paying balance reaches the chat as the Bench's line (the
 * workspace's balance, or my own), shown as it is: no "Try again", and Add funds only for my own balance.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { COLLAB_LINES_DEFAULT } from "@simplesurface/shared";
import { runMoe } from "../moe-run";
import {
  humanizeMoeError,
  moeErrorHeading,
  moeErrorLink,
  moeErrorRetryable,
} from "../moe-error-messages";
import { billingRefusalLine } from "../org-billing-copy";

afterEach(() => {
  vi.restoreAllMocks();
});

const WS = COLLAB_LINES_DEFAULT.ws_empty.replace("{{name}}", "Priya");
const ME = COLLAB_LINES_DEFAULT.me_empty.replace("{{name}}", "Priya");

async function errorLineFor(body: Record<string, unknown>): Promise<string> {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify(body), {
      status: 402,
      headers: { "Content-Type": "application/json" },
    })
  );
  const onError = vi.fn();
  runMoe({
    workspaceId: "ws-1",
    token: "tok",
    prompt: "hello",
    apiBase: "http://localhost:8080",
    onError,
  });
  await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
  return String(onError.mock.calls[0]![0]);
}

describe("runMoe — an empty paying balance in a shared workspace", () => {
  it("the workspace's balance: its line, no Add funds (the owner tops it up), no retry", async () => {
    const line = await errorLineFor({
      error: "out_of_budget",
      line: "ws_empty",
      vars: { name: "Priya" },
      message: WS,
    });
    expect(line).toBe(WS);
    expect(humanizeMoeError(line)).toBe(WS);
    expect(moeErrorHeading(line)).toBe("Out of funds.");
    expect(moeErrorLink(line)).toBeNull();
    expect(moeErrorRetryable(line)).toBe(false);
  });

  it("my own balance: its line, with Add funds", async () => {
    const line = await errorLineFor({
      error: "out_of_budget",
      line: "me_empty",
      vars: { name: "Priya" },
      message: ME,
    });
    expect(line).toBe(ME);
    expect(humanizeMoeError(line)).toBe(ME);
    expect(moeErrorLink(line)).toMatchObject({ label: "Add funds" });
  });

  it("a file or review refusal reads the same line", () => {
    expect(
      billingRefusalLine({
        status: 402,
        body: { error: "out_of_budget", line: "ws_empty", message: WS },
      })
    ).toBe(WS);
  });
});
