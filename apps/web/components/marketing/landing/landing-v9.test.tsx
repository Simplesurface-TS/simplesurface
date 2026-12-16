// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { STARTING_BALANCE_LABEL } from "@/components/marketing/pricing-copy";
import { AUTH_SLOT_WAIT_MS } from "@/components/marketing/account-links";
import { LANDING_FOOTER_NOTICE } from "@/components/marketing/marketing-labels";
import { EXAMPLE_LABEL, STORY_BEATS, landingStartCta } from "./landing-v9-copy";

const authState = vi.hoisted(() => ({
  isLoaded: true,
  isSignedIn: false as boolean | undefined,
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: authState.isLoaded, isSignedIn: authState.isSignedIn }),
  useClerk: () => ({ openSignUp: vi.fn(), openSignIn: vi.fn() }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("next/font/local", () => ({
  default: () => ({ variable: "ff-landing", className: "ff-landing" }),
}));

vi.mock("@/lib/workspace-actions", () => ({
  startWorkspaceFromHome: vi.fn(),
}));

import { LandingV9 } from "./LandingV9";

function mockMatchMedia(matching: (q: string) => boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: matching(query),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      onchange: null,
    }),
  });
}

async function renderPage() {
  const utils = render(<LandingV9 />);
  await act(async () => {
    vi.advanceTimersByTime(AUTH_SLOT_WAIT_MS + 1);
  });
  return utils;
}

beforeEach(() => {
  authState.isLoaded = true;
  authState.isSignedIn = false;
  mockMatchMedia(() => false);
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("LandingV9 nav and account links", () => {
  it("shows Sign in and Start with $2 when signed out, pointing at the auth routes", async () => {
    await renderPage();
    const signIn = screen.getByTestId("nav-sign-in");
    const start = screen.getByTestId("nav-start-cta");
    expect(signIn.textContent).toBe("Sign in");
    expect(signIn.getAttribute("href")).toBe("/sign-in");
    expect(start.textContent).toBe(landingStartCta());
    expect(start.getAttribute("href")).toBe("/sign-up");
    expect(screen.queryByTestId("nav-open-app")).toBeNull();
  });

  it("shows Open the app when signed in", async () => {
    authState.isSignedIn = true;
    await renderPage();
    expect(screen.getAllByTestId("nav-open-app")[0]!.getAttribute("href")).toBe("/dashboard");
    expect(screen.queryByTestId("nav-sign-in")).toBeNull();
    expect(screen.queryByTestId("pricing-start-cta")).toBeNull();
  });

  it("sends Pricing to the price section and Docs to /docs", async () => {
    await renderPage();
    expect(screen.getByTestId("nav-pricing").getAttribute("href")).toBe("#pricing");
    expect(document.getElementById("pricing")).toBe(screen.getByTestId("landing-price"));
    expect(screen.getByTestId("nav-docs").getAttribute("href")).toBe("/docs");
  });

  it("links the footer to the real pricing, docs, privacy and terms pages", async () => {
    await renderPage();
    const footer = document.querySelector("footer")!;
    const hrefs = [...footer.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["/pricing", "/docs", "/legal/privacy", "/legal/terms"]);
    const notice = within(footer).getByTestId("trademark-notice").textContent;
    expect(notice).toBe("© 2026 Simplesurface · Simplesurface and Moe are trademarks.");
    expect(notice).toBe(LANDING_FOOTER_NOTICE);
    expect(notice).not.toMatch(/Joshua|Soans/);
  });
});

describe("LandingV9 hero", () => {
  it("has the standing line as the page's one h1", async () => {
    await renderPage();
    const h1s = document.querySelectorAll("h1");
    expect(h1s).toHaveLength(1);
    expect(h1s[0]!.textContent).toBe("AI Workspace for Forward Deployed Analysts");
    expect(screen.getByTestId("landing-positioning-line").textContent).toBe(
      "Market Researchers and Consultants use Simplesurface to collaborate and create information-dense reports, spreadsheets, presentations, whitepapers, advisories and more."
    );
  });

  it("opens the sign-up sheet carrying the typed question when signed out", async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText("Your question"), {
      target: { value: "Coffee prices this year" },
    });
    fireEvent.click(screen.getByTestId("landing-ask-send"));
    const sheet = screen.getByTestId("landing-signup-sheet");
    expect(sheet.textContent).toContain("Coffee prices this year");
  });

  it("opens the sign-up sheet with an empty box too", async () => {
    await renderPage();
    fireEvent.submit(screen.getByTestId("landing-ask-box"));
    expect(screen.getByTestId("landing-signup-sheet")).toBeTruthy();
  });

  it("uses the shorter example question on a narrow screen", async () => {
    mockMatchMedia((q) => q.includes("max-width: 520px"));
    await renderPage();
    expect(screen.getByLabelText("Your question").getAttribute("placeholder")).toBe(
      "EV charging in Europe to 2030"
    );
  });
});

describe("LandingV9 honesty", () => {
  it("labels the slide wall and the board as example work", async () => {
    await renderPage();
    const labels = screen.getAllByText(EXAMPLE_LABEL);
    expect(labels).toHaveLength(2);
    expect(within(screen.getByTestId("landing-wall")).getByText(EXAMPLE_LABEL)).toBeTruthy();
    expect(within(screen.getByTestId("landing-board")).getByText(EXAMPLE_LABEL)).toBeTruthy();
  });

  it("drops the design's review banner and the claims the product cannot back", async () => {
    await renderPage();
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/Concept for review|placeholder|Not the live site/i);
    // "Open as PPTX" is live since 24 Nov (#1240), so the slide wall may now name it (#1241).
    expect(text).not.toContain("New from Moe");
    expect(text).not.toContain("$1.20");
    expect(text).not.toMatch(/opens to its source/i);
  });

  it("names file formats by extension only and keeps the house's banned words off the page", async () => {
    await renderPage();
    const main = document.body.cloneNode(true) as HTMLElement;
    main.querySelector("[data-testid='trademark-notice']")?.remove();
    const text = [
      main.textContent ?? "",
      ...[...main.querySelectorAll("[aria-label]")].map((e) => e.getAttribute("aria-label") ?? ""),
    ].join("\n");
    expect(text).not.toMatch(
      /\b(Word|Excel|PowerPoint|Microsoft|verified|hallucination|defensible|AI-powered|credits?|open source|collaborative)\b/i
    );
  });

  it("prices in US dollars from pricing-copy", async () => {
    await renderPage();
    const price = screen.getByTestId("landing-price");
    expect(price.querySelector("h2")!.textContent).toBe(`${STARTING_BALANCE_LABEL} to begin.`);
    expect(price.textContent).toContain("US dollars");
    expect(screen.getByTestId("pricing-start-cta").getAttribute("href")).toBe("/sign-up");
  });
});

describe("LandingV9 storyboard", () => {
  it("offers the eight steps as buttons, with the app frame hidden from assistive tech", async () => {
    await renderPage();
    const sb = screen.getByTestId("landing-storyboard");
    const steps = within(sb).getAllByRole("button", { name: /^Step \d:/ });
    expect(steps).toHaveLength(STORY_BEATS.length);
    expect(steps[0]!.getAttribute("aria-current")).toBe("step");
    const frame = screen.getByTestId("landing-storyboard-frame");
    expect(frame.getAttribute("aria-hidden")).toBe("true");
    expect(frame.hasAttribute("inert")).toBe(true);
  });

  it("moves between steps with the arrow keys and on click", async () => {
    await renderPage();
    const steps = within(screen.getByTestId("landing-storyboard")).getAllByRole("button", {
      name: /^Step \d:/,
    });
    fireEvent.keyDown(steps[0]!, { key: "ArrowRight" });
    expect(steps[1]!.getAttribute("aria-current")).toBe("step");
    expect(steps[0]!.hasAttribute("aria-current")).toBe(false);
    fireEvent.keyDown(steps[1]!, { key: "ArrowLeft" });
    fireEvent.keyDown(steps[0]!, { key: "ArrowLeft" });
    expect(steps[7]!.getAttribute("aria-current")).toBe("step");
    fireEvent.click(steps[4]!);
    expect(steps[4]!.getAttribute("aria-current")).toBe("step");
    expect(screen.getByTestId("landing-storyboard-frame").dataset.doc).toBe("doc");
    fireEvent.click(steps[3]!);
    expect(screen.getByTestId("landing-storyboard-frame").dataset.doc).toBe("canvas");
  });

  it("toggles Pause and Play, and Replay goes back to step 1", async () => {
    await renderPage();
    const pause = screen.getByRole("button", { name: "Pause the storyboard" });
    fireEvent.click(pause);
    expect(pause.getAttribute("aria-label")).toBe("Play the storyboard");
    expect(pause.textContent).toBe("Play");
    const steps = within(screen.getByTestId("landing-storyboard")).getAllByRole("button", {
      name: /^Step \d:/,
    });
    fireEvent.click(steps[5]!);
    fireEvent.click(screen.getByRole("button", { name: "Replay from the start" }));
    expect(steps[0]!.getAttribute("aria-current")).toBe("step");
    expect(pause.getAttribute("aria-label")).toBe("Pause the storyboard");
  });

  it("starts paused under reduced motion", async () => {
    mockMatchMedia((q) => q.includes("prefers-reduced-motion"));
    await renderPage();
    expect(screen.getByRole("button", { name: "Play the storyboard" })).toBeTruthy();
  });

  it("announces the current step politely", async () => {
    await renderPage();
    const live = document.getElementById("live")!;
    expect(live.getAttribute("aria-live")).toBe("polite");
    expect(live.textContent).toBe(
      `Step 1 of 8, Ask. ${STORY_BEATS[0]!.line} ${STORY_BEATS[0]!.value}`
    );
  });
});
