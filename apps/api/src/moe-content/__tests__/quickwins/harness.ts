/**
 * The quick wins' safety net (content/quickwins). Each area composes, through its real sites and from fixed fixtures,
 * every output a quick-win key reaches (golden-quickwins/<area>/*); the golden test pins them byte for byte with an
 * empty store and with every key overridden under the kill switch, and the reach test drafts one key at a time and
 * finds it in its area's output.
 *
 * A key read where no fixture reaches it (a timeout inside a model call, a closure in the turn) is listed in
 * `readAtSite` instead: the reach test checks its getter returns the draft and the site's source reads the getter.
 */
export type AreaHarness = {
  area: string;
  /** Every output this area's keys reach, by fixture name (golden-quickwins/<area>/<name>). */
  compose: () => Promise<Record<string, string>>;
  /** Keys whose effect no fixture reaches: the getter call the site makes, by file (relative to apps/api/src). */
  readAtSite: Readonly<Record<string, { file: string; reads: readonly string[] }>>;
};

export const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
