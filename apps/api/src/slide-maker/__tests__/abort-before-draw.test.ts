/**
 * Stop during the draw: an aborted signal must not build the PowerPoint and must not send pages to the visual render.
 */
import { describe, expect, it } from "vitest";
import type { MakerDeps } from "../types.js";
import { fakeModel, sampleFacts, makeDeck } from "./fake-model.js";

const DATE = "13 October 2026";

function deps(
  model: ReturnType<typeof fakeModel>["model"],
  extra: Partial<MakerDeps> = {}
): MakerDeps {
  return { model, signal: new AbortController().signal, ...extra };
}

describe("an aborted slide make", () => {
  it("does not build the file", async () => {
    const facts = sampleFacts();
    const opts = { pages: 2, date: DATE };
    const live = fakeModel();
    let previewed = false;
    const made = await makeDeck(
      facts,
      opts,
      deps(live.model, {
        onPreview: () => {
          previewed = true;
        },
      })
    );
    expect(previewed).toBe(true);
    expect(made.pptx.byteLength).toBeGreaterThan(0);

    const fake = fakeModel();
    const controller = new AbortController();
    let built = false;
    await expect(
      makeDeck(
        facts,
        opts,
        deps(fake.model, {
          signal: controller.signal,
          onStep: (step) => {
            if (step >= 3) controller.abort();
          },
          onPreview: () => {
            built = true;
          },
        })
      )
    ).rejects.toThrow(/stopped/);
    expect(built).toBe(false);
  }, 30_000);

  it("does not render pages that were already drawn", async () => {
    const fake = fakeModel();
    const controller = new AbortController();
    let rendered = 0;
    await expect(
      makeDeck(
        sampleFacts(),
        { pages: 2, date: DATE },
        deps(fake.model, {
          signal: controller.signal,
          onPreview: () => controller.abort(),
          render: async () => {
            rendered += 1;
            return [];
          },
          review: async () => ({ flags: [] }),
        })
      )
    ).rejects.toThrow(/stopped/);
    expect(rendered).toBe(0);
  }, 30_000);
});
