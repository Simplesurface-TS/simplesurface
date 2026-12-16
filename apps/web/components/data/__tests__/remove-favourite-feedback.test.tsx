// @vitest-environment jsdom

/**
 * SPRINTER-BRIEF-SIMPLE-DATA-MIGRATIONS.md §2 — the remove path had no
 * error handling: a failed `removeFavourite` gave the user nothing (no
 * toast, row still on screen). This pins down that a failed removal now
 * surfaces an honest error toast, and a successful one still confirms —
 * matching the save path's existing try/catch + toast contract.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@simplesurface/ui", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));
import { toast } from "@simplesurface/ui";

import { removeFavouriteWithFeedback } from "../simple-data-pane";

afterEach(() => {
  vi.clearAllMocks();
});

describe("removeFavouriteWithFeedback", () => {
  it("shows an error toast, not silence, when removal fails", async () => {
    const remove = vi.fn().mockRejectedValue(new Error("network down"));

    await removeFavouriteWithFeedback(remove, 1);

    expect(remove).toHaveBeenCalledWith(1);
    expect(toast.error).toHaveBeenCalledWith("Couldn't remove this indicator — try again");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("shows a success toast when removal succeeds", async () => {
    const remove = vi.fn().mockResolvedValue(undefined);

    await removeFavouriteWithFeedback(remove, 1);

    expect(remove).toHaveBeenCalledWith(1);
    expect(toast.success).toHaveBeenCalledWith("Removed from Saved");
    expect(toast.error).not.toHaveBeenCalled();
  });
});
