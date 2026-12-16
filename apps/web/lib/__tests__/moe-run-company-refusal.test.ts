/**
 * Launch A-N5 — the run gate's company refusal reaches the chat as one plain line, never a raw code.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { runMoe } from "../moe-run";

afterEach(() => {
  vi.restoreAllMocks();
});

function refusal(body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status: 402,
    headers: { "Content-Type": "application/json" },
  });
}

async function errorLineFor(body: Record<string, unknown>): Promise<string> {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(refusal(body));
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

describe("runMoe — a company with no shared balance (402 org_balance_not_set_up)", () => {
  it("a member's line names the admin to ask", async () => {
    const line = await errorLineFor({
      error: "org_balance_not_set_up",
      scope: "org",
      role: "member",
      admins: ["Joshua Soans"],
    });
    expect(line).toBe(
      "Your company's shared balance isn't set up yet. Ask Joshua Soans, your company's admin, to set it up."
    );
  });

  it("an admin's line sends them to set it up", async () => {
    const line = await errorLineFor({
      error: "org_balance_not_set_up",
      scope: "org",
      role: "admin",
      admins: [],
      setupPath: "/settings/billing",
    });
    expect(line).toBe(
      "Your company's shared balance isn't set up yet. Set it up to start running research."
    );
  });

  it("a personal out_of_budget keeps its code (the chat words it as before)", async () => {
    const line = await errorLineFor({ error: "out_of_budget", balance: 0 });
    expect(line).toBe("out_of_budget");
  });
});
