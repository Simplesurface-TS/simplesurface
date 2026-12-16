/**
 * OnlyOffice bridge: which editor a plugin message belongs to. Every mounted editor listens on the page window, and
 * each editor's bridge plugin posts to the page, so with two editors open (a Word doc and a deck side by side) each
 * one hears both plugins. A message is this editor's only when it comes from a frame inside this editor's own iframe.
 */
export function isFromOwnPlugin(
  source: MessageEventSource | null,
  ownEditorWindow: Window | null | undefined
): boolean {
  if (!source || !ownEditorWindow) return false;
  try {
    return (source as Window).parent === ownEditorWindow;
  } catch {
    return false;
  }
}
