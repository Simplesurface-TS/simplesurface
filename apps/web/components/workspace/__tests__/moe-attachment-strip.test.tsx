// @vitest-environment jsdom

/**
 * Sprint 36C — multimodal Moe input (Phase 1 MVP).
 *
 * Unit tests for the staged-image attachment chip strip plus the
 * pure helpers it leans on:
 *   - `formatAttachmentSize` — KB / MB rounding
 *   - `MoeAttachmentStrip` — chip render + remove button wiring
 *   - `validateAttachmentFile` — format + size gate
 *
 * The full MoePrompt mount path (paste handler, paperclip → file
 * input, async base64 encode → runMoe) is covered by the e2e
 * staging suite; pulling all of MoePrompt into a unit test would
 * mean booting ~20 zustand stores + react-markdown for two
 * assertions, which dominates test runtime. The pieces tested
 * here are the load-bearing surfaces a developer touching this
 * code is most likely to break.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  MoeAttachmentStrip,
  formatAttachmentSize,
  type StagedAttachment,
} from "../moe-attachment-strip";
import {
  MOE_ALLOWED_IMAGE_TYPES,
  MOE_MAX_ATTACHMENTS,
  MOE_MAX_IMAGE_BYTES,
  validateAttachmentFile,
} from "../moe-prompt";

afterEach(() => cleanup());

// jsdom doesn't ship URL.createObjectURL — stub it just enough so
// the StagedAttachment fixtures can carry a string preview URL.
const ORIGINAL_CREATE_OBJECT_URL = global.URL.createObjectURL;
beforeAll(() => {
  global.URL.createObjectURL = vi.fn(() => "blob:mock-preview");
});
afterAll(() => {
  global.URL.createObjectURL = ORIGINAL_CREATE_OBJECT_URL;
});

function makeFixture(
  id: string,
  size: number,
  type = "image/png",
  name = "screenshot.png"
): StagedAttachment {
  const file = new File(["x".repeat(Math.min(size, 1024))], name, { type });
  // jsdom File constructor sets size from the blob parts — for our
  // tests we need a controlled size. Override via Object.defineProperty
  // so the strip's `sizeMB` math reads the intended value.
  Object.defineProperty(file, "size", { value: size, configurable: true });
  return {
    id,
    file,
    previewUrl: "blob:mock-preview",
    sizeMB: size / 1024 / 1024,
  };
}

describe("formatAttachmentSize", () => {
  it("renders sub-100KB sizes in KB, rounded up to whole numbers", () => {
    expect(formatAttachmentSize(0.05)).toBe("51 KB"); // 0.05 MB ≈ 51.2 KB → 51
  });

  it("renders MB-scale sizes with one decimal", () => {
    expect(formatAttachmentSize(2.456)).toBe("2.5 MB");
    expect(formatAttachmentSize(0.1)).toBe("0.1 MB");
  });

  it("never produces a 0 KB caption for non-empty files", () => {
    // Smallest legitimate file we'd surface in the chip strip.
    expect(formatAttachmentSize(0.0001)).toBe("1 KB");
  });
});

describe("validateAttachmentFile", () => {
  it("accepts each allowed mime type at small sizes", () => {
    for (const mt of MOE_ALLOWED_IMAGE_TYPES) {
      const f = new File(["x"], "img", { type: mt });
      Object.defineProperty(f, "size", { value: 1024 });
      expect(validateAttachmentFile(f)).toBeNull();
    }
  });

  it("rejects an image larger than the 8 MB per-image cap", () => {
    const f = new File(["x"], "huge.png", { type: "image/png" });
    Object.defineProperty(f, "size", { value: MOE_MAX_IMAGE_BYTES + 1 });
    const err = validateAttachmentFile(f);
    expect(err).toContain("too large");
    expect(err).toContain("8 MB");
  });

  it("rejects unsupported formats with a clear message", () => {
    const f = new File(["x"], "vector.svg", { type: "image/svg+xml" });
    Object.defineProperty(f, "size", { value: 1024 });
    const err = validateAttachmentFile(f);
    expect(err).toContain("Unsupported");
  });
});

describe("MoeAttachmentStrip", () => {
  it("renders nothing when the attachments array is empty", () => {
    const { container } = render(<MoeAttachmentStrip attachments={[]} onRemove={() => {}} />);
    expect(container.querySelector("[data-testid='moe-attachment-strip']")).toBeNull();
  });

  it("renders one chip per attachment with size caption", () => {
    const a = makeFixture("a-1", 1024 * 1024); // 1 MB
    const b = makeFixture("a-2", 50 * 1024); // 50 KB — below the 0.1 MB threshold
    render(<MoeAttachmentStrip attachments={[a, b]} onRemove={() => {}} />);

    expect(screen.getByTestId("moe-attachment-strip")).toBeTruthy();
    expect(screen.getByTestId("moe-attachment-a-1")).toBeTruthy();
    expect(screen.getByTestId("moe-attachment-a-2")).toBeTruthy();
    const stripText = screen.getByTestId("moe-attachment-strip").textContent ?? "";
    expect(stripText).toContain("1.0 MB");
    // 50 KB (under the 0.1 MB threshold) renders as KB caption.
    expect(stripText).toContain("50 KB");
  });

  it("calls onRemove with the attachment id when its X button is clicked", () => {
    const a = makeFixture("a-target", 512 * 1024);
    const onRemove = vi.fn();
    render(<MoeAttachmentStrip attachments={[a]} onRemove={onRemove} />);

    const removeBtn = screen.getByTestId("moe-attachment-remove-a-target");
    fireEvent.click(removeBtn);
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledWith("a-target");
  });

  it("supports up to MOE_MAX_ATTACHMENTS chips simultaneously", () => {
    // Render exactly the cap. The cap-enforcement logic lives in
    // MoePrompt.tryStageFiles; the strip just needs to handle the
    // rendered list without crashing.
    const fixtures = Array.from({ length: MOE_MAX_ATTACHMENTS }, (_, i) =>
      makeFixture(`max-${i}`, 50 * 1024)
    );
    render(<MoeAttachmentStrip attachments={fixtures} onRemove={() => {}} />);
    for (let i = 0; i < MOE_MAX_ATTACHMENTS; i += 1) {
      expect(screen.getByTestId(`moe-attachment-max-${i}`)).toBeTruthy();
    }
  });
});
