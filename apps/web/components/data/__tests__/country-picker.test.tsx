// @vitest-environment jsdom

/**
 * Countries brief §2/§4 — the picker must be searchable and fully
 * keyboard-operable (Tab in, type to filter, Enter to select, Escape to
 * dismiss), and it must never be handed an aggregate to render in the
 * first place (that exclusion is asserted at the query level in
 * packages/simple-data/test/countries.test.ts — this file only covers
 * the component's own behaviour over whatever list it's given).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CountryPicker } from "../simple-data-pane";
import type { SimpleDataCountry } from "@/lib/simple-data";

afterEach(() => {
  cleanup();
});

// Names are the REAL World Bank catalog values, verified against the synced
// `databank` on 2026-08-05 — not tidied-up English. "Viet Nam" carries a
// space and "Turkiye" is spelled the Turkish way. An earlier version of this
// fixture said "Vietnam", which let the picker's name-substring filter pass a
// test while failing in production for the exact country the test named.
const COUNTRIES: SimpleDataCountry[] = [
  { iso3: "IND", name: "India" },
  { iso3: "VNM", name: "Viet Nam" },
  { iso3: "TUR", name: "Turkiye" },
  { iso3: "NPL", name: "Nepal" },
  { iso3: "CHL", name: "Chile" },
  { iso3: "RWA", name: "Rwanda" },
];

describe("<CountryPicker>", () => {
  it("is reachable by Tab and shows the current selection", () => {
    render(<CountryPicker countries={COUNTRIES} value="IND" onChange={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "Country" });
    expect(trigger.textContent).toContain("India");
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
  });

  it("opens on click, focuses the search input, and lists every option", async () => {
    const user = userEvent.setup();
    render(<CountryPicker countries={COUNTRIES} value="IND" onChange={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Country" }));
    const search = screen.getByRole("textbox", { name: "Search countries" });
    await waitFor(() => expect(document.activeElement).toBe(search));
    expect(screen.getAllByRole("option")).toHaveLength(COUNTRIES.length);
  });

  it("typing filters the list — 'vie' finds Viet Nam only", async () => {
    const user = userEvent.setup();
    render(<CountryPicker countries={COUNTRIES} value="IND" onChange={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Country" }));
    await user.type(screen.getByRole("textbox", { name: "Search countries" }), "vie");
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]?.textContent).toContain("Viet Nam");
  });

  /**
   * The everyday name, not the catalog's. Measured on the real 217-country
   * list: 10 of 21 common names returned nothing under a plain substring
   * match. An analyst typing "vietnam" and getting "no countries match" reads
   * it as "we don't have Vietnam" — the same silent-mis-scoping failure the
   * rest of this pane is designed against.
   */
  it("finds countries by the name people actually type, not the catalog's", async () => {
    const user = userEvent.setup();
    render(<CountryPicker countries={COUNTRIES} value="IND" onChange={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Country" }));
    const box = screen.getByRole("textbox", { name: "Search countries" });

    await user.type(box, "vietnam");
    expect(screen.getAllByRole("option")[0]?.textContent).toContain("Viet Nam");

    await user.clear(box);
    await user.type(box, "turkey");
    expect(screen.getAllByRole("option")[0]?.textContent).toContain("Turkiye");
  });

  it("Enter selects the highlighted option and closes the menu", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<CountryPicker countries={COUNTRIES} value="IND" onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "Country" }));
    await user.type(screen.getByRole("textbox", { name: "Search countries" }), "vie");
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("VNM");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ArrowDown moves the highlighted option before Enter selects it", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<CountryPicker countries={COUNTRIES} value="IND" onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "Country" }));
    // No filter: India, Viet Nam, Turkiye, Nepal, Chile, Rwanda — ArrowDown
    // twice lands on Turkiye.
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledWith("TUR");
  });

  it("Escape dismisses without selecting", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<CountryPicker countries={COUNTRIES} value="IND" onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "Country" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("never renders an aggregate that wasn't in its input", async () => {
    const user = userEvent.setup();
    render(<CountryPicker countries={COUNTRIES} value="IND" onChange={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Country" }));
    for (const aggregateName of ["World", "Africa", "Arab World", "East Asia & Pacific"]) {
      expect(screen.queryByText(aggregateName)).toBeNull();
    }
  });
});
