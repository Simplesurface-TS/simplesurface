// @vitest-environment jsdom

/**
 * PR-B2 — readable tool-result card contract tests. Renders MoeToolCards with
 * a mocked connectors list + canvas helper so we lock down name resolution,
 * copy, send-to-canvas, collapse/expand, and JSON rendering in isolation.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { connectorToolName } from "@simplesurface/shared";

vi.mock("@/lib/moe-studio/use-connectors", () => ({ useConnectors: vi.fn() }));
vi.mock("@/lib/tool-card-canvas", () => ({ sendToolOutputToCanvas: vi.fn() }));

import { useConnectors } from "@/lib/moe-studio/use-connectors";
import { sendToolOutputToCanvas } from "@/lib/tool-card-canvas";
import { MoeToolCards } from "../moe-tool-card";

const ID = "11111111-1111-1111-1111-111111111111";
const NAME = connectorToolName(ID);

beforeEach(() => {
  vi.mocked(useConnectors).mockReturnValue({
    connectors: [{ id: ID, name: "Weather API", description: "" }],
  } as never);
  vi.mocked(sendToolOutputToCanvas).mockReset();
});
afterEach(cleanup);

describe("MoeToolCards", () => {
  it("renders the connector's human name, the input summary, and the output", () => {
    render(
      <MoeToolCards
        calls={[
          {
            tool_use_id: "t1",
            name: NAME,
            input: { city: "London" },
            output: "Sunny, 22C",
            latency_ms: 1200,
          },
        ]}
      />
    );
    expect(screen.getByText("Weather API")).toBeTruthy();
    expect(screen.getByText(/city: London/)).toBeTruthy();
    expect(screen.getByTestId("moe-tool-card-output").textContent).toContain("Sunny, 22C");
  });

  it("copies the raw output to the clipboard", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<MoeToolCards calls={[{ tool_use_id: "t1", name: NAME, output: "RAW DATA" }]} />);
    fireEvent.click(screen.getByText("Copy"));
    expect(writeText).toHaveBeenCalledWith("RAW DATA");
  });

  it("sends the output to the canvas under the connector name", () => {
    render(<MoeToolCards calls={[{ tool_use_id: "t1", name: NAME, output: "RAW DATA" }]} />);
    fireEvent.click(screen.getByText("Send to canvas"));
    expect(sendToolOutputToCanvas).toHaveBeenCalledWith("Weather API", "RAW DATA");
  });

  it("falls back to 'Connector' when the connector was deleted", () => {
    vi.mocked(useConnectors).mockReturnValue({ connectors: [] } as never);
    render(<MoeToolCards calls={[{ tool_use_id: "t1", name: NAME, output: "X" }]} />);
    expect(screen.getByText("Connector")).toBeTruthy();
  });

  it("collapses long output behind a Show more toggle, expanding on click", () => {
    const long = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
    render(<MoeToolCards calls={[{ tool_use_id: "t1", name: NAME, output: long }]} />);
    const out = () => screen.getByTestId("moe-tool-card-output").textContent || "";
    expect(out()).toContain("…");
    expect(out()).not.toContain("line 29");
    fireEvent.click(screen.getByText("Show more"));
    expect(out()).toContain("line 29");
  });

  it("pretty-prints object output as JSON", () => {
    render(
      <MoeToolCards
        calls={[{ tool_use_id: "t1", name: NAME, output: { temp: 22, city: "London" } }]}
      />
    );
    const out = screen.getByTestId("moe-tool-card-output").textContent || "";
    expect(out).toContain('"temp": 22');
    expect(out).toContain('"city": "London"');
  });

  it("renders nothing for an empty calls array", () => {
    const { container } = render(<MoeToolCards calls={[]} />);
    expect(container.querySelector('[data-testid="moe-tool-cards"]')).toBeNull();
  });
});
