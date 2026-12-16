// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const apiFetchMock = vi.fn();
const auth = vi.hoisted(() => ({
  state: { isLoaded: true, isSignedIn: true, sessionId: "sess_1" } as {
    isLoaded: boolean;
    isSignedIn: boolean;
    sessionId: string | null;
  },
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => auth.state }));
const tokenMock = vi.hoisted(() => ({ next: (async () => "tok") as () => Promise<string | null> }));
vi.mock("@/lib/api", () => ({
  apiFetch: (...a: unknown[]) => apiFetchMock(...a),
  getActiveClerkToken: () => tokenMock.next(),
}));

import {
  CHECK_TIMEOUT_MS,
  CONSENT_BODY,
  CONSENT_RELOAD,
  CONSENT_TITLE,
  CONSENT_UPDATED_BODY,
  CONSENT_UPDATED_TITLE,
  CONSENT_RETRY,
  ConsentGate,
  SIGN_IN_STALL_MS,
} from "../consent-gate";

afterEach(() => {
  cleanup();
  apiFetchMock.mockReset();
  auth.state = { isLoaded: true, isSignedIn: true, sessionId: "sess_1" };
  CONSENT_RETRY.baseMs = 1000;
  tokenMock.next = async () => "tok";
});

describe("ConsentGate — consent before first use (review M4)", () => {
  it("shows nothing when consent is stored", async () => {
    apiFetchMock.mockResolvedValue({ accepted: true });
    render(<ConsentGate />);
    await waitFor(() =>
      expect(apiFetchMock).toHaveBeenCalledWith("/user/account/consent", { token: "tok" })
    );
    expect(screen.queryByTestId("consent-gate")).toBeNull();
  });

  it("covers the app when consent is missing; Continue only works once ticked, then records it", async () => {
    const user = userEvent.setup();
    apiFetchMock.mockResolvedValueOnce({ accepted: false });
    render(<ConsentGate />);
    await screen.findByTestId("consent-gate");
    expect(screen.getByRole("link", { name: "Terms of Service" }).getAttribute("href")).toBe(
      "/legal/terms"
    );
    expect(screen.getByRole("link", { name: "Privacy Policy" }).getAttribute("href")).toBe(
      "/legal/privacy"
    );
    const cont = screen.getByTestId("consent-continue") as HTMLButtonElement;
    expect(cont.disabled).toBe(true);

    apiFetchMock.mockResolvedValueOnce({ accepted: true });
    await user.click(screen.getByTestId("consent-tick"));
    await user.click(cont);
    await waitFor(() => expect(screen.queryByTestId("consent-gate")).toBeNull());
    expect(apiFetchMock).toHaveBeenLastCalledWith("/user/account/consent/accept", {
      method: "POST",
    });
  });

  it("fails open: a failed check or a Clerk outage (degraded) never blocks the app", async () => {
    apiFetchMock.mockRejectedValueOnce(new Error("network"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(<ConsentGate />);
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(screen.queryByTestId("consent-gate")).toBeNull();
    cleanup();

    apiFetchMock.mockResolvedValueOnce({ accepted: true, degraded: true });
    render(<ConsentGate />);
    await waitFor(() => expect(apiFetchMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("consent-gate")).toBeNull();
    warn.mockRestore();
  });

  it("an older edition: the step says the agreement has changed; agreeing records it and opens the app (LEG1)", async () => {
    const user = userEvent.setup();
    apiFetchMock.mockResolvedValueOnce({ accepted: false, updated: true });
    render(<ConsentGate />);
    await screen.findByTestId("consent-gate");
    expect(screen.getByRole("heading").textContent).toBe(CONSENT_UPDATED_TITLE);
    expect(screen.getByText(CONSENT_UPDATED_BODY)).toBeTruthy();
    expect(screen.queryByText(CONSENT_BODY)).toBeNull();
    apiFetchMock.mockResolvedValueOnce({ accepted: true });
    await user.click(screen.getByTestId("consent-tick"));
    await user.click(screen.getByTestId("consent-continue"));
    await waitFor(() => expect(screen.queryByTestId("consent-gate")).toBeNull());
  });

  it("a first agreement keeps the first-use words", async () => {
    apiFetchMock.mockResolvedValueOnce({ accepted: false });
    render(<ConsentGate />);
    await screen.findByTestId("consent-gate");
    expect(screen.getByRole("heading").textContent).toBe(CONSENT_TITLE);
    expect(screen.getByText(CONSENT_BODY)).toBeTruthy();
  });

  it("keeps the step up and says so when saving fails", async () => {
    const user = userEvent.setup();
    apiFetchMock.mockResolvedValueOnce({ accepted: false });
    render(<ConsentGate />);
    await screen.findByTestId("consent-gate");
    apiFetchMock.mockRejectedValueOnce(new Error("500"));
    await user.click(screen.getByTestId("consent-tick"));
    await user.click(screen.getByTestId("consent-continue"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByTestId("consent-gate")).toBeTruthy();
  });
});

describe("ConsentGate — nothing usable before the check answers (local walk, 21 Oct)", () => {
  it("keeps the app inert while the check is in flight, then opens it once consent is stored", async () => {
    let answer: (v: unknown) => void = () => {};
    apiFetchMock.mockReturnValueOnce(new Promise((r) => (answer = r)));
    render(
      <ConsentGate>
        <button type="button">Send</button>
      </ConsentGate>
    );
    const app = screen.getByTestId("consent-app");
    expect(app.hasAttribute("inert")).toBe(true);
    expect(app.getAttribute("aria-busy")).toBe("true");

    answer({ accepted: true });
    await waitFor(() =>
      expect(screen.getByTestId("consent-app").hasAttribute("inert")).toBe(false)
    );
    expect(screen.queryByTestId("consent-gate")).toBeNull();
  });

  it("keeps the app inert under the step, and moves keyboard focus into it", async () => {
    apiFetchMock.mockResolvedValueOnce({ accepted: false });
    render(
      <ConsentGate>
        <button type="button">Send</button>
      </ConsentGate>
    );
    await screen.findByTestId("consent-gate");
    expect(screen.getByTestId("consent-app").hasAttribute("inert")).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("consent-tick")));
  });

  it("opens the app if the check never answers (fail open after the timeout)", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      apiFetchMock.mockReturnValueOnce(new Promise(() => {}));
      render(
        <ConsentGate>
          <button type="button">Send</button>
        </ConsentGate>
      );
      expect(screen.getByTestId("consent-app").hasAttribute("inert")).toBe(true);
      // The token arrives (the request is now sent, with it); only then does the server-slow timer run.
      await act(async () => {
        await Promise.resolve();
      });
      await act(async () => {
        vi.advanceTimersByTime(CHECK_TIMEOUT_MS + 1);
      });
      expect(screen.getByTestId("consent-app").hasAttribute("inert")).toBe(false);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("says so when the API answers without recording consent (review N1)", async () => {
    const user = userEvent.setup();
    apiFetchMock.mockResolvedValueOnce({ accepted: false });
    render(<ConsentGate />);
    await screen.findByTestId("consent-gate");
    apiFetchMock.mockResolvedValueOnce({ accepted: false });
    await user.click(screen.getByTestId("consent-tick"));
    await user.click(screen.getByTestId("consent-continue"));
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't save that");
    expect(screen.getByTestId("consent-gate")).toBeTruthy();
  });
});

describe("ConsentGate — a missing sign-in token is never consent (local walk, 22 Oct)", () => {
  const unauthorized = () => Object.assign(new Error("unauthorized"), { status: 401 });

  it("asks nothing and keeps the app locked until Clerk has a session", () => {
    auth.state = { isLoaded: false, isSignedIn: false, sessionId: null };
    render(
      <ConsentGate>
        <button type="button">Send</button>
      </ConsentGate>
    );
    expect(apiFetchMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("consent-app").hasAttribute("inert")).toBe(true);
  });

  it("token wait times out (401), then the token arrives: the consent step is shown, never the app", async () => {
    CONSENT_RETRY.baseMs = 5;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    apiFetchMock.mockRejectedValueOnce(unauthorized()).mockResolvedValueOnce({ accepted: false });
    render(
      <ConsentGate>
        <button type="button">Send</button>
      </ConsentGate>
    );
    await screen.findByTestId("consent-gate");
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("consent-app").hasAttribute("inert")).toBe(true);
    expect(warn).not.toHaveBeenCalledWith(
      "[consent] check failed; not blocking",
      expect.anything()
    );
    warn.mockRestore();
  });

  it("keeps asking with a capped backoff while the token is missing, and stays locked", async () => {
    CONSENT_RETRY.baseMs = 5;
    apiFetchMock.mockRejectedValue(unauthorized());
    render(
      <ConsentGate>
        <button type="button">Send</button>
      </ConsentGate>
    );
    await waitFor(() => expect(apiFetchMock.mock.calls.length).toBeGreaterThanOrEqual(3));
    expect(screen.getByTestId("consent-app").hasAttribute("inert")).toBe(true);
    expect(screen.queryByTestId("consent-gate")).toBeNull();
  });

  it("a server error still fails open (the accepted path)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    apiFetchMock.mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 500 }));
    render(
      <ConsentGate>
        <button type="button">Send</button>
      </ConsentGate>
    );
    await waitFor(() =>
      expect(screen.getByTestId("consent-app").hasAttribute("inert")).toBe(false)
    );
    warn.mockRestore();
  });
});

describe("ConsentGate — waiting for Clerk never counts as a slow server (staging smoke, 22 Oct)", () => {
  it("slow Clerk: the token arrives after 20 s; the 8 s timer has not opened the app, and the step shows", async () => {
    vi.useFakeTimers();
    try {
      let giveToken: (t: string) => void = () => {};
      tokenMock.next = () => new Promise<string>((r) => (giveToken = r));
      apiFetchMock.mockResolvedValueOnce({ accepted: false });
      render(
        <ConsentGate>
          <button type="button">Send</button>
        </ConsentGate>
      );
      await act(async () => {
        vi.advanceTimersByTime(20_000);
      });
      // Still waiting for Clerk: nothing sent, still locked, never failed open.
      expect(apiFetchMock).not.toHaveBeenCalled();
      expect(screen.getByTestId("consent-app").hasAttribute("inert")).toBe(true);
      await act(async () => {
        giveToken("tok_late");
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(apiFetchMock).toHaveBeenCalledWith("/user/account/consent", { token: "tok_late" });
      expect(screen.getByTestId("consent-gate")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("no token at all keeps the app locked and asks again (never fails open)", async () => {
    CONSENT_RETRY.baseMs = 5;
    let calls = 0;
    tokenMock.next = async () => {
      calls += 1;
      return calls >= 3 ? "tok" : null;
    };
    apiFetchMock.mockResolvedValueOnce({ accepted: false });
    render(
      <ConsentGate>
        <button type="button">Send</button>
      </ConsentGate>
    );
    await screen.findByTestId("consent-gate");
    expect(calls).toBe(3);
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("ConsentGate — sign-in that never arrives is said, not a silent lock (review of #910, SF-1)", () => {
  it("Clerk never loads: after 15 s a plain line and Retry (which reloads); the app stays locked", async () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    const saved = CONSENT_RELOAD.reload;
    CONSENT_RELOAD.reload = reload;
    try {
      auth.state = { isLoaded: false, isSignedIn: false, sessionId: null };
      render(
        <ConsentGate>
          <button type="button">Send</button>
        </ConsentGate>
      );
      expect(screen.queryByTestId("consent-stalled")).toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(SIGN_IN_STALL_MS + 1);
      });
      expect(screen.getByTestId("consent-stalled").textContent).toContain(
        "We couldn't load sign-in. Check your connection and try again."
      );
      expect(screen.getByTestId("consent-app").hasAttribute("inert")).toBe(true);
      fireEvent.click(screen.getByTestId("consent-stalled-retry"));
      expect(reload).toHaveBeenCalledTimes(1);
      expect(apiFetchMock).not.toHaveBeenCalled();
    } finally {
      CONSENT_RELOAD.reload = saved;
      vi.useRealTimers();
    }
  });

  it("Clerk loaded but no token ever comes: the same line after 15 s, still locked", async () => {
    vi.useFakeTimers();
    try {
      CONSENT_RETRY.baseMs = 5;
      tokenMock.next = async () => null;
      render(
        <ConsentGate>
          <button type="button">Send</button>
        </ConsentGate>
      );
      await act(async () => {
        vi.advanceTimersByTime(SIGN_IN_STALL_MS + 1);
      });
      expect(screen.getByTestId("consent-stalled")).toBeTruthy();
      expect(screen.getByTestId("consent-app").hasAttribute("inert")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a token in time: no stalled line", async () => {
    vi.useFakeTimers();
    try {
      apiFetchMock.mockResolvedValueOnce({ accepted: true });
      render(
        <ConsentGate>
          <button type="button">Send</button>
        </ConsentGate>
      );
      await act(async () => {
        await Promise.resolve();
      });
      await act(async () => {
        vi.advanceTimersByTime(SIGN_IN_STALL_MS + 1);
      });
      expect(screen.queryByTestId("consent-stalled")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
