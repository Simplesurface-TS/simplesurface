/**
 * The "?" key opens the shortcuts help. "?" is Shift+/ on most layouts, so Shift is part of the key and must not block
 * it; only Ctrl, Alt and Meta do (those make other shortcuts).
 */
export function isShortcutsHelpKey(
  e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">
): boolean {
  return e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey;
}
