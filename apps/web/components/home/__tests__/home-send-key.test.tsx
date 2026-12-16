// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HomeSendKey } from "../home-send-key";

afterEach(cleanup);

describe("HomeSendKey", () => {
  it("shows Ctrl↵ when Enter only adds a newline", () => {
    render(<HomeSendKey mode="ctrl_enter" />);
    expect(screen.getByTestId("home-send-key").textContent).toBe("Ctrl↵");
  });

  it("shows Enter when Enter sends", () => {
    render(<HomeSendKey mode="enter" />);
    expect(screen.getByTestId("home-send-key").textContent).toBe("Enter");
  });
});
