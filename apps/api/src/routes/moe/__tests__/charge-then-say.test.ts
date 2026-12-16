import { describe, expect, it } from "vitest";
import { chargeThenSay } from "../charge-then-say.js";

describe("chargeThenSay", () => {
  it("records the charge before the done line is said", async () => {
    const order: string[] = [];
    await chargeThenSay(
      async () => {
        order.push("charge");
      },
      async () => {
        order.push("say");
      }
    );
    expect(order).toEqual(["charge", "say"]);
  });

  it("does not say the line when recording the charge throws", async () => {
    const order: string[] = [];
    await expect(
      chargeThenSay(
        async () => {
          order.push("charge");
          throw new Error("ledger down");
        },
        async () => {
          order.push("say");
        }
      )
    ).rejects.toThrow("ledger down");
    expect(order).toEqual(["charge"]);
  });
});
