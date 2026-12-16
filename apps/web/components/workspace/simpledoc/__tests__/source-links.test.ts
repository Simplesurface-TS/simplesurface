// @vitest-environment jsdom

/**
 * Every plain left click on a web link in a simple.doc reaches `openSourceInPane`, which is where the chat chip
 * sends one too — so the document never swallows a click the way the editable editor did on its own. Modifier
 * clicks and non-web links are left to the browser.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const openSourceInPane = vi.fn();
vi.mock("@/components/citation/open-source", () => ({
  openSourceInPane: (...a: unknown[]) => openSourceInPane(...a),
}));

import { handleSourceLinkClick } from "../source-links";

/** An anchor in the document, and a click landing on the text inside it. */
function clickOn(href: string, init: MouseEventInit = {}): MouseEvent {
  document.body.innerHTML = `<a href="${href}"><span id="inner">a source</span></a>`;
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
  document.getElementById("inner")!.dispatchEvent(event);
  return event;
}

describe("handleSourceLinkClick", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  // The source opener decides from the url whether this lands in the reader or a new tab; the click's job is to
  // reach it and to stop the editor acting on the same click.
  it("hands a web link to the app's source opener and takes the click", () => {
    const event = clickOn("https://example.com/report");
    expect(handleSourceLinkClick(event)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(openSourceInPane).toHaveBeenCalledWith("https://example.com/report");
  });

  // The defect this replaced: a url the workspace holds no source for did nothing at all, because the editable
  // editor swallows a plain click on an anchor.
  it("hands a url the workspace holds no source for to the same opener, not to nothing", () => {
    const event = clickOn("https://investingnews.com/some-article");
    expect(handleSourceLinkClick(event)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(openSourceInPane).toHaveBeenCalledWith("https://investingnews.com/some-article");
  });

  // Staging 12 Nov, thread a44793f8: a Sources entry citing the uploaded annual report opened the workspace page.
  it("opens a workspace file a Sources entry cites (document://<id>) as that file", () => {
    const href = "document://22222222-2222-4222-8222-222222222222";
    const event = clickOn(href);
    expect(handleSourceLinkClick(event)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(openSourceInPane).toHaveBeenCalledWith(href);
  });

  it("passes the href as it was written, which is what the by-url lookup matches", () => {
    handleSourceLinkClick(clickOn("https://example.com/report/#results"));
    expect(openSourceInPane).toHaveBeenCalledWith("https://example.com/report/#results");
  });

  it("leaves a modifier or middle click to the browser, so the live url is one gesture away", () => {
    for (const init of [
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
    ]) {
      const event = clickOn("https://example.com/report", init);
      expect(handleSourceLinkClick(event)).toBe(false);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(openSourceInPane).not.toHaveBeenCalled();
  });

  it("leaves a link that can never be a source alone", () => {
    for (const href of ["mailto:someone@example.com", "#section-2", "/relative/path"]) {
      const event = clickOn(href);
      expect(handleSourceLinkClick(event)).toBe(false);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(openSourceInPane).not.toHaveBeenCalled();
  });

  it("ignores a click that landed on no link at all", () => {
    document.body.innerHTML = `<p id="prose">plain text</p>`;
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    document.getElementById("prose")!.dispatchEvent(event);
    expect(handleSourceLinkClick(event)).toBe(false);
    expect(openSourceInPane).not.toHaveBeenCalled();
  });
});
