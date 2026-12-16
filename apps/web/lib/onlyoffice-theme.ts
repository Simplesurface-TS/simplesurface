/**
 * D20 — which bundled Document Server theme an editor opens with.
 *
 * Sprint 28.E.1 locked every editor to `theme-classic-light` whatever
 * the workspace theme, on the argument that toggling the theme
 * mid-session flashed. The result was a white editor sitting beside
 * dark chrome whenever the analyst turned dark mode on — the jarring
 * case the lock was meant to prevent. Dark mode now reaches the editor;
 * light mode keeps `theme-classic-light`, whose merit (the most muted of
 * the bundled themes, least "OnlyOffice blue") is untouched by this.
 *
 * The ids are DS's own. The installed server's `api.js` documents
 * `uiTheme: 'theme-dark' // set interface theme: id or
 * default-dark/default-light`, and the four bundled themes are
 * `theme-classic-light`, `theme-light`, `theme-dark` and
 * `theme-contrast-dark` (docs/SPRINT_28_E_DESIGN.md). No custom theme
 * JSON is mounted on the DS VM — Sprint 28.E.2 scoped one and shipped
 * nothing — so those four are all there is.
 *
 * Seen 09-19, and the reason D20 is parked: DS's own page reads the
 * theme id stored in ITS origin's localStorage (`ui-theme-id`) before it
 * looks at our parameter — `!window.uitheme.id && set_id(localStorage…)`
 * then `if (!window.uitheme.id && params.uitheme)` — so in a browser
 * that already holds a stored choice our value is ignored, and the host
 * page has no supported way to override it. Dark is sent as
 * `default-dark`: the literal `theme-dark` is DS's IE-legacy id, and a
 * literal id takes a branch that never adds the dark type class.
 *
 * The value reaches the editor as the `&uitheme=` parameter on the
 * iframe URL at construction, and the DocEditor object DS returns
 * exposes no method to change it afterwards: the caller therefore reads
 * this at MOUNT only. See onlyoffice-editor.tsx.
 */
export function onlyOfficeUiTheme(darkMode: boolean): string {
  return darkMode ? "default-dark" : "theme-classic-light";
}
