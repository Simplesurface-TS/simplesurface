// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const apiFetchMock = vi.fn();
vi.mock("@/lib/api", () => ({ apiFetch: (...a: unknown[]) => apiFetchMock(...a) }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));

import AdminDevopsPage from "../page";

function response(mode: "off" | "warn" | "enforce" | null, warning: string | null) {
  return {
    deploy: {
      revision: null,
      service: null,
      commitSha: null,
      nodeEnv: "production",
      nodeVersion: "v22",
      uptimeSeconds: 1,
    },
    health: { db: "ok" },
    config: {
      enforcementMode: mode,
      enforcementPinned: mode === "enforce",
      enforcementWarning: warning,
      sseResume: true,
      redisConfigured: true,
      cronConfigured: true,
      gatewayConfigured: true,
    },
    cicd: { available: false, note: "n/a" },
  };
}

afterEach(() => {
  cleanup();
  apiFetchMock.mockReset();
});

describe("/admin/devops — credit enforcement readout (review H2)", () => {
  it("flags anything other than enforce with the API's plain warning", async () => {
    apiFetchMock.mockResolvedValue(
      response("warn", "Credit enforcement is 'warn', not 'enforce': balances can run below $0.")
    );
    render(<AdminDevopsPage />);
    const alert = await screen.findByTestId("devops-enforcement-warning");
    expect(alert.textContent).toMatch(/'warn', not 'enforce'/);
  });

  it("shows no warning when the switch reads enforce", async () => {
    apiFetchMock.mockResolvedValue(response("enforce", null));
    render(<AdminDevopsPage />);
    await screen.findByText("enforce");
    expect(screen.queryByTestId("devops-enforcement-warning")).toBeNull();
  });
});
