// @vitest-environment jsdom

/**
 * "Open trace" (Langfuse trace viewing, phase 1): the Steps panel links the recorded turn on screen to its trace in the
 * viewer, built from the server's `traceViewer.urlBase` and the round id; no viewer configured, no link.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { TraceStep } from "@simplesurface/shared";

vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(() => Promise.reject(new Error("no reads in this test"))),
  apiDownloadDocument: vi.fn(),
  ApiUnreachableError: class extends Error {},
}));

import { StepsPanel } from "../steps-panel";

const CHAT = "33333333-3333-4333-8333-333333333333";
const ROUND = "4F1C2A3B-5D6E-4F70-8192-A3B4C5D6E7F8";
const BASE = "https://cloud.langfuse.com/project/proj_1/traces/";

const gate: TraceStep = {
  seq: 1,
  parentSeq: null,
  kind: "gate",
  label: "gate",
  startedAt: "2026-10-28T10:00:00.000Z",
  endedAt: null,
  ms: 1,
  model: null,
  host: null,
  tokens: null,
  usd: 0,
  input: null,
  output: null,
};

function panel(over: { traceUrlBase?: string | null; running?: boolean; roundId?: string } = {}) {
  const roundId = over.roundId ?? ROUND;
  return render(
    <StepsPanel
      live={[]}
      steps={over.running ? null : [gate]}
      note={null}
      running={over.running ?? false}
      traceOn
      traceUrlBase={over.traceUrlBase}
      rounds={[roundId]}
      roundId={roundId}
      onSelectRound={() => undefined}
      source={{ runId: CHAT, roundId }}
    />
  );
}

afterEach(() => cleanup());

describe("Open trace", () => {
  it("links the recorded turn to its trace: the viewer's address plus the round id as hex", () => {
    panel({ traceUrlBase: BASE });
    const link = screen.getByTestId("steps-open-trace");
    expect(link.getAttribute("href")).toBe(`${BASE}4f1c2a3b5d6e4f708192a3b4c5d6e7f8`);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link.textContent).toBe("Open trace");
  });

  it("is hidden when no trace viewer is configured", () => {
    panel({ traceUrlBase: null });
    expect(screen.queryByTestId("steps-open-trace")).toBeNull();
  });

  it("is hidden while the turn is still live (nothing recorded yet)", () => {
    panel({ traceUrlBase: BASE, running: true });
    expect(screen.queryByTestId("steps-open-trace")).toBeNull();
  });

  it("is hidden for a round id that is not a UUID (it has no trace)", () => {
    panel({ traceUrlBase: BASE, roundId: "r2" });
    expect(screen.queryByTestId("steps-open-trace")).toBeNull();
  });
});
