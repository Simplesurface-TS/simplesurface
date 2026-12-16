/** How much of a canvas block Ask Moe puts on a quote card. The rest stays on the canvas. */
export const CANVAS_QUOTE_CHARS = 240;

/** A short quote of a block's text: one line, cut with an ellipsis when it is long. */
export function canvasQuoteText(text: string, max = CANVAS_QUOTE_CHARS): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return "";
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1).trimEnd()}…`;
}

/** The short ask a text block's Summarize / Expand buttons put in the box, beside the quote card. */
export function canvasAskPrompt(action: "summarize" | "expand"): string {
  return action === "summarize" ? "Summarize this." : "Expand on this.";
}
