// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SentImages } from "../sent-images";

afterEach(cleanup);

describe("SentImages", () => {
  it("shows each photo that was sent", () => {
    render(
      <SentImages
        images={[
          { url: "blob:one", alt: "Chart" },
          { url: "blob:two", alt: "Photo" },
        ]}
      />
    );
    const imgs = screen.getAllByRole("img");
    expect(imgs).toHaveLength(2);
    expect(imgs[0]?.getAttribute("src")).toBe("blob:one");
    expect(imgs[0]?.getAttribute("alt")).toBe("Chart");
    expect(imgs[1]?.getAttribute("alt")).toBe("Photo");
  });
});
