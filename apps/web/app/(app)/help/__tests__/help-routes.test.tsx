// @vitest-environment jsdom

/**
 * Help routes (Comms): /help lists every page under its heading; /help/<slug> is built for each page and nothing else
 * (any other slug is a 404); help links stay in the app; the colleagues page and its index entry wait for the switch.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

/** The switch as the help pages read it: on, off, or not known yet (null: the server's render, the first paint). */
const collab: { on: boolean | null } = { on: false };
vi.mock("@/lib/collab/use-collab", () => ({
  useCollabEnabled: () => collab.on === true,
  useCollabSwitch: () => collab.on,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

import HelpIndexPage from "../page";
import HelpPage, { dynamicParams, generateStaticParams } from "../[slug]/page";
import { NOT_SWITCHED_ON } from "@/components/help/help-body";
import { helpPages } from "@/lib/help-content";

const open = async (slug: string) => render(await HelpPage({ params: Promise.resolve({ slug }) }));

afterEach(() => {
  cleanup();
  collab.on = false;
});

describe("/help", () => {
  it("lists every page under its heading, each linking to /help/<slug>", () => {
    collab.on = true;
    render(<HelpIndexPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Help" })).toBeDefined();
    const groups = screen.getAllByTestId("help-group");
    expect(groups).toHaveLength(6);
    expect(within(groups[0]!).getByRole("heading", { level: 2 }).textContent).toBe(
      "Getting started"
    );
    for (const p of helpPages())
      expect(
        screen.getByRole("link", { name: new RegExp(`^${p.title}`) }).getAttribute("href")
      ).toBe(`/help/${p.slug}`);
  });

  it("leaves out People and roles while working with colleagues is off", () => {
    render(<HelpIndexPage />);
    expect(screen.queryByRole("link", { name: /^People and roles/ })).toBeNull();
    expect(screen.getByRole("link", { name: /^Asking Moe/ })).toBeDefined();
  });
});

describe("/help/[slug]", () => {
  it("is built for every page and no other", () => {
    expect(generateStaticParams()).toEqual(helpPages().map((p) => ({ slug: p.slug })));
    expect(dynamicParams).toBe(false);
  });

  it("shows the page's title and body, with links to other help pages kept in the app", async () => {
    await open("your-first-simpledoc");
    expect(screen.getByRole("heading", { level: 1, name: "Your first simpledoc" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Asking Moe" }).getAttribute("href")).toBe(
      "/help/asking-moe"
    );
    expect(screen.getByRole("link", { name: /Help · Getting started/ }).getAttribute("href")).toBe(
      "/help"
    );
  });

  it("is a 404 for a page that doesn't exist", async () => {
    await expect(open("tour")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("People and roles says it isn't available while the switch is off, and shows its body when on", async () => {
    await open("people-and-roles");
    expect(screen.getByText(NOT_SWITCHED_ON)).toBeDefined();
    expect(screen.queryByTestId("help-body")).toBeNull();
    cleanup();
    collab.on = true;
    await open("people-and-roles");
    expect(screen.getByTestId("help-body").textContent).toContain("Can view");
  });

  // Staging read 12 Nov: the server's render said "isn't available" to people who have it, until the app loaded.
  it("before the app knows (the server's render), People and roles shows its body, never 'not available'", async () => {
    collab.on = null;
    await open("people-and-roles");
    expect(screen.queryByText(NOT_SWITCHED_ON)).toBeNull();
    expect(screen.getByTestId("help-body").textContent).toContain("Can view");
    cleanup();
    render(<HelpIndexPage />);
    expect(screen.getByRole("link", { name: /^People and roles/ })).toBeDefined();
  });
});
