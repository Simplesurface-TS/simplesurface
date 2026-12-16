/**
 * Items 16 and 17: every source number on the screen is a link, and no raw marker is left in the words.
 *
 * Moe's answer carries its citations as chips (cite segments). Three kinds of marker can still be left in the text:
 *  - a bare display number: a table's Source column holds "[10, 11, 12]", the numbers the chips under it show;
 *  - a harness marker the server could not turn into a chip ("[S3.1]", "[C2]", "[F1.4]"): nothing to open;
 *  - a lower-case session id ("[s3]") that no source answers to.
 *
 * This plugin finds them in the text of the markdown. A number that one of the answer's sources is shown under
 * becomes a `loose-cite-mark` element (the renderer draws it as the same chip the answer uses); every other marker is
 * taken out, with the space in front of it, so nothing raw reaches the screen. Code, links and definitions are left
 * alone. Pure and dependency-free: it works on the little of mdast it needs.
 */

/** The element name a number becomes; the renderer maps it to a chip. */
export const LOOSE_CITE_TAG = "loose-cite-mark";
/** The attribute holding the display numbers, comma separated. */
export const LOOSE_CITE_NUMBERS_ATTR = "data-numbers";

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: Record<string, unknown>;
}

const SKIP = new Set(["code", "inlineCode", "link", "linkReference", "definition", "html", "math"]);

const ITEM = String.raw`(?:[SFCIsfci]\d+(?:\.\d+)?|\d{1,3}(?:\s*[-–]\s*\d{1,3})?)`;
/** "[2]", "[2, 3]", "[2-4]", "[S3.1]", "[S3.1, S7]", "[C2; F1.4]": brackets holding only citation items. */
const MARKER_RE = new RegExp(String.raw`\[\s*(${ITEM}(?:\s*[,;]\s*${ITEM})*)\s*\]`, "g");

/** The display numbers a marker names, ranges expanded ("2-4" → 2, 3, 4); letters-and-digits items are not numbers. */
export function markerNumbers(inner: string): { numbers: number[]; hasOther: boolean } {
  const numbers: number[] = [];
  let hasOther = false;
  for (const part of inner.split(/[,;]/)) {
    const t = part.trim();
    const range = /^(\d{1,3})\s*[-–]\s*(\d{1,3})$/.exec(t);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      if (b >= a && b - a <= 20) for (let n = a; n <= b; n += 1) numbers.push(n);
      else hasOther = true;
    } else if (/^\d{1,3}$/.test(t)) numbers.push(Number(t));
    else hasOther = true;
  }
  return { numbers, hasOther };
}

/** Text with a taken-out marker's leftovers put right: no space left in front of it, none before closing marks. */
function trimBeforeGap(text: string, next: string | undefined): string {
  if (next === undefined || next === "" || /^[\s.,;:!?)\]}"'”’]/.test(next)) {
    return text.replace(/[ \t]+$/, "");
  }
  return text;
}

/**
 * Splits one text value into text and chip nodes. `known` is the set of display numbers the answer's sources are
 * shown under; a marker's numbers that are in it become one chip node, the rest of the marker is dropped.
 */
export function splitLooseMarks(value: string, known: ReadonlySet<number>): MdNode[] | null {
  MARKER_RE.lastIndex = 0;
  if (!MARKER_RE.test(value)) return null;
  MARKER_RE.lastIndex = 0;
  const out: MdNode[] = [];
  let last = 0;
  const pushText = (t: string) => {
    if (t) out.push({ type: "text", value: t });
  };
  for (const m of value.matchAll(MARKER_RE)) {
    const before = value.slice(last, m.index);
    const after = value.slice(m.index! + m[0].length);
    const { numbers } = markerNumbers(m[1]!);
    const shown = [...new Set(numbers.filter((n) => known.has(n)))];
    if (shown.length > 0) {
      pushText(before);
      out.push({
        type: "looseCiteMark",
        data: {
          hName: LOOSE_CITE_TAG,
          hProperties: { [LOOSE_CITE_NUMBERS_ATTR]: shown.join(",") },
        },
      });
    } else {
      pushText(trimBeforeGap(before, after));
    }
    last = m.index! + m[0].length;
  }
  pushText(value.slice(last));
  return out;
}

function walk(node: MdNode, known: ReadonlySet<number>): void {
  if (!node.children || SKIP.has(node.type)) return;
  const next: MdNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string") {
      const parts = splitLooseMarks(child.value, known);
      if (parts) next.push(...parts);
      else next.push(child);
    } else {
      walk(child, known);
      next.push(child);
    }
  }
  node.children = next;
}

/** A remark plugin for the answer whose sources are shown under the display numbers in `known`. */
export function remarkLooseCiteMarks(known: ReadonlySet<number>) {
  return () =>
    (tree: MdNode): void =>
      walk(tree, known);
}
