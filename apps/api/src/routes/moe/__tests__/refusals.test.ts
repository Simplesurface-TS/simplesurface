import { describe, expect, it } from "vitest";
import { z } from "zod";
import { concurrentRunsMessage, refusalReason, RUN_LIMITS } from "../refusals.js";

const schema = z.object({
  prompt: z.string().min(1).max(RUN_LIMITS.promptChars),
  documentIds: z.array(z.string().uuid()).max(RUN_LIMITS.filesPerPrompt).optional(),
  attachments: z
    .array(
      z.object({
        mediaType: z
          .string()
          .refine((v) => v === "image/png", { message: "unsupported_media_type" }),
        dataBase64: z.string().min(1).max(10),
      })
    )
    .max(RUN_LIMITS.imagesPerPrompt)
    .optional(),
});
const reasonOf = (body: unknown) => {
  const r = schema.safeParse(body);
  return r.success ? "ok" : refusalReason(r.error.issues as never);
};
const id = "6f9619ff-8b86-d011-b42d-00c04fc964ff";

describe("which limit a refused run request broke", () => {
  it("names each limit the analyst can hit", () => {
    expect(reasonOf({ prompt: "x".repeat(4001) })).toBe("prompt_too_long");
    expect(reasonOf({ prompt: "q", documentIds: Array(6).fill(id) })).toBe("too_many_files");
    const img = { mediaType: "image/png", dataBase64: "a" };
    expect(reasonOf({ prompt: "q", attachments: Array(6).fill(img) })).toBe("too_many_images");
    expect(reasonOf({ prompt: "q", attachments: [{ ...img, dataBase64: "a".repeat(11) }] })).toBe(
      "image_too_large"
    );
    expect(reasonOf({ prompt: "q", attachments: [{ ...img, mediaType: "image/bmp" }] })).toBe(
      "image_type"
    );
  });

  it("an empty question or anything else is `other`", () => {
    expect(reasonOf({ prompt: "" })).toBe("other");
    expect(reasonOf({})).toBe("other");
  });

  it("matches the limits the route enforces", () => {
    expect(RUN_LIMITS).toEqual({ promptChars: 4000, filesPerPrompt: 5, imagesPerPrompt: 5 });
  });
});

describe("the concurrent-runs line", () => {
  it("says another question is running, and what to do, in the analyst's words", () => {
    expect(concurrentRunsMessage(1)).toBe(
      "Another of your questions is still running. Ask this one when it finishes."
    );
    expect(concurrentRunsMessage(3)).toBe(
      "3 of your questions are still running. Ask this one when one of them finishes."
    );
    for (const n of [1, 3]) expect(concurrentRunsMessage(n)).not.toMatch(/rate|limit/i);
  });
});
