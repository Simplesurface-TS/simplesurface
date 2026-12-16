/**
 * Put content on the clipboard in two flavours at once, so each paste target takes the one it understands:
 * `text/html` for an editor that keeps structure (OnlyOffice, Word, Google Docs, a simple.doc), `text/plain` for
 * anything that does not (a terminal, a spreadsheet cell grid, a text field).
 *
 * `ClipboardItem` is unavailable in some browsers (and in jsdom) — there the plain flavour goes out on its own
 * rather than nothing at all. A failing clipboard throws; the caller says so.
 */

/** True when this browser can write more than one flavour in a single clipboard item. */
export function canWriteRichClipboard(): boolean {
  return (
    typeof ClipboardItem !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function"
  );
}

/**
 * Write `text` (always) and `html` (where the browser can carry it). `html` may be a function so a caller that has
 * to build it (and may have to import a renderer to do so) only pays for it when it will actually be used.
 */
export async function writeRichClipboard(input: {
  text: string;
  html: string | (() => string | Promise<string>);
}): Promise<void> {
  if (!canWriteRichClipboard()) {
    await navigator.clipboard.writeText(input.text);
    return;
  }
  const html = typeof input.html === "function" ? await input.html() : input.html;
  await navigator.clipboard.write([
    new ClipboardItem({
      "text/html": new Blob([html], { type: "text/html" }),
      "text/plain": new Blob([input.text], { type: "text/plain" }),
    }),
  ]);
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * A bare `<table>` pastes into Word, Google Docs and OnlyOffice with no gridlines at all, which reads as run-on
 * text. These attributes are the oldest, most portable way to say "draw cell borders" — every paste target
 * understands them where inline CSS is sometimes dropped.
 */
export const TABLE_OPEN_TAG = '<table border="1" cellspacing="0" cellpadding="4">';

/** Give every `<table>` in an HTML string visible borders (see {@link TABLE_OPEN_TAG}). */
export function withTableBorders(html: string): string {
  return html.replace(/<table(?:\s[^>]*)?>/g, TABLE_OPEN_TAG);
}
