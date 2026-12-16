// @vitest-environment jsdom

/**
 * simpleslides editing spike (phase 0): how the app wires a page for editing from outside its frame. Words are
 * typeable, every figure and chart locked; a click selects a part by its key and never follows anything; a paste is
 * plain text only; the undo puts the page back as it was. (The frame's security is proved in a real browser:
 * frame-edit.chromium.test.ts.)
 */
import { describe, expect, it, vi } from "vitest";
import { wireEditFrame } from "../frame-edit";

const PAGE =
  '<section class="ss-slide"><header class="ss-head"><h1 class="ss-title">Prices fell <span class="fig" data-fig="A1:n2">40%</span></h1></header>' +
  '<main class="ss-body"><div data-part="b1" class="ss-row"><p>Costs fell <span class="fig" data-fig="A1:n3">12%</span> a year.</p>' +
  '<div data-chart="c1" class="ss-chart"><svg><text>2024</text></svg></div></div>' +
  '<table data-part="b2"><tr><td>Row</td></tr></table></main></section>';

function page(): Document {
  const doc = document.implementation.createHTMLDocument("slide");
  doc.body.innerHTML = PAGE;
  return doc;
}

describe("wireEditFrame", () => {
  it("makes the title and text blocks typeable and locks every figure and chart", () => {
    const doc = page();
    wireEditFrame(doc);
    expect(doc.querySelector("h1.ss-title")!.getAttribute("contenteditable")).toBe("true");
    expect(doc.querySelector("p")!.getAttribute("contenteditable")).toBe("true");
    expect(doc.querySelector("td")!.getAttribute("contenteditable")).toBe("true");
    for (const f of doc.querySelectorAll("[data-fig], [data-chart]"))
      expect(f.getAttribute("contenteditable")).toBe("false");
    // Nothing inside a chart is typeable.
    expect(doc.querySelector("[data-chart] text")!.closest("[contenteditable=true]")).toBeNull();
  });

  it("a click selects the part it lands in, by key and kind, and is never followed", () => {
    const doc = page();
    const select = vi.fn();
    wireEditFrame(doc, { select });
    const click = (el: Element) => {
      const e = new MouseEvent("click", { bubbles: true, cancelable: true });
      el.dispatchEvent(e);
      return e;
    };
    expect(click(doc.querySelector("[data-fig='A1:n3']")!).defaultPrevented).toBe(true);
    expect(select).toHaveBeenLastCalledWith({ key: "fig:A1:n3", kind: "figure", text: "12%" });
    click(doc.querySelector("[data-chart] text")!);
    expect(select).toHaveBeenLastCalledWith({ key: "chart:c1", kind: "chart", text: "" });
    click(doc.querySelector("p")!);
    expect(select.mock.lastCall![0]).toMatchObject({ key: "b1", kind: "text" });
    click(doc.querySelector("td")!);
    expect(select.mock.lastCall![0]).toMatchObject({ key: "b2", kind: "table" });
    click(doc.querySelector("h1")!);
    expect(select.mock.lastCall![0]).toMatchObject({ key: "t", kind: "title" });
    expect(doc.querySelectorAll("[data-ss-selected]")).toHaveLength(1);
  });

  it("a paste never puts markup in: its default is stopped and only its plain text is asked for", () => {
    const doc = page();
    const exec = vi.fn(() => true);
    (doc as unknown as { execCommand: typeof exec }).execCommand = exec;
    wireEditFrame(doc);
    const e = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "clipboardData", {
      value: {
        getData: (t: string) =>
          t === "text/plain" ? "grew  fast" : '<img src="https://x.test/a" onerror="alert(1)">',
      },
    });
    doc.querySelector("p")!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(exec).toHaveBeenCalledWith("insertText", false, "grew fast");
    expect(doc.querySelector("img")).toBeNull();
  });

  it("reports a part's words as plain text when they change", () => {
    const doc = page();
    const words = vi.fn();
    wireEditFrame(doc, { words });
    const p = doc.querySelector("p")!;
    p.firstChild!.textContent = "Costs dropped ";
    p.dispatchEvent(new Event("input", { bubbles: true }));
    expect(words).toHaveBeenCalledWith({ key: "b1", text: "Costs dropped 12% a year." });
  });

  it("the undo puts the page back as it was", () => {
    const doc = page();
    const before = doc.documentElement.outerHTML;
    const undo = wireEditFrame(doc, { select: vi.fn() });
    doc.querySelector("p")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    undo();
    expect(doc.documentElement.outerHTML).toBe(before);
  });

  it("a figure, a block and the title are quoted without their source numbers", () => {
    const doc = document.implementation.createHTMLDocument("slide");
    doc.body.innerHTML =
      '<section class="ss-slide"><header class="ss-head"><h1 class="ss-title">Costs fall to <span class="fig" data-fig="A1:n2">USD 207<sup class="ss-cite">2</sup></span>/kWh</h1></header>' +
      '<main class="ss-body"><table data-part="b2"><tr><td><span class="fig" data-fig="A1:n3">150<sup class="ss-cite">1</sup></span> GW</td></tr></table></main></section>';
    const select = vi.fn();
    wireEditFrame(doc, { select });
    const click = (el: Element) =>
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    click(doc.querySelector("[data-fig='A1:n2']")!);
    expect(select).toHaveBeenLastCalledWith({ key: "fig:A1:n2", kind: "figure", text: "USD 207" });
    click(doc.querySelector("td")!);
    expect(select.mock.lastCall![0]).toMatchObject({ key: "b2", kind: "table", text: "150 GW" });
    click(doc.querySelector("h1")!);
    expect(select.mock.lastCall![0]).toMatchObject({ key: "t", text: "Costs fall to USD 207/kWh" });
  });
});
