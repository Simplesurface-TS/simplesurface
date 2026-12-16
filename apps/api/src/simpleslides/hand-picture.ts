/**
 * A picture placed by hand (23 Nov): Add, Replace and Remove, on one slide's written form, by code only. The picture's
 * bytes are already stored (pictures.ts); this puts its id in the slide's slot, and the deck is then drawn again
 * through the same guard (deck.ts rebuildDeck), which keeps a slot only for one of the deck's pictures.
 *
 *   Add      a page with no picture gets one beside its body: the body on the left, the picture on the right
 *            (the kit's half-page picture); a page that has one gets the new one in the same place (Replace).
 *            On the cover, the picture goes behind the cover's words.
 *   Replace  the slot's id becomes the new picture's; the slot stays where the page put it, at its size.
 *   Remove   the slot goes from the written form; a page made with a picture beside its body keeps its body.
 */
import { parseDocument } from "htmlparser2";
import render from "dom-serializer";
import { Element, type ChildNode, type ParentNode } from "domhandler";
import { pictureIdsIn, type SimpleDeck, type SimplePicture } from "@simplesurface/shared";
import { BODY_H } from "./frame.js";

type PictureRefusal = "not_found" | "sources_slide" | "picture_slot";

/** The body, then the picture beside it: what Add writes on a page with no picture (the kit's half-page picture). */
const beside = (body: string, id: string) =>
  `<div class="ss-row ss-pictured-row" style="height:${BODY_H}px">` +
  `<div class="ss-grow" style="flex:3;display:flex;flex-direction:column;gap:16px">${body}</div>` +
  `<figure class="ss-picture" data-picture="${id}" style="flex:2;height:${BODY_H}px"></figure>` +
  `</div>`;

/** The written form's body with the slot naming `id` taken out (a row Add made around the body is undone). */
function withoutSlot(html: string, id: string): string {
  const doc = parseDocument(html, { decodeEntities: true });
  const drop = (parent: ParentNode): boolean => {
    for (const n of [...parent.children]) {
      if (!(n instanceof Element)) continue;
      if (n.attribs["data-picture"] === id) {
        parent.children.splice(parent.children.indexOf(n), 1);
        return true;
      }
      if (drop(n)) return true;
    }
    return false;
  };
  drop(doc);
  // Add's row, now holding only the body: the body as it was.
  const only = doc.children.filter((c) => !(c.type === "text" && !c.data.trim()));
  const row = only.length === 1 && only[0] instanceof Element ? only[0] : null;
  if (row && / ss-pictured-row /.test(` ${row.attribs.class ?? ""} `)) {
    const kids = row.children.filter((c): c is Element => c instanceof Element);
    if (kids.length === 1)
      return render(kids[0]!.children as ChildNode[], { encodeEntities: "utf8" });
  }
  return render(doc.children, { encodeEntities: "utf8" });
}

/**
 * One picture change on a slide (not drawn: the caller draws it with rebuildDeck). `slot` names the picture the slide
 * shows now (Replace, Remove); absent, a new one (Add). `id` and `pic`: the new picture (absent: Remove).
 */
export function placePicture(
  deck: SimpleDeck,
  slideId: string,
  slot: string | null,
  next: { id: string; pic: SimplePicture } | null
): { deck: SimpleDeck } | { refused: PictureRefusal } {
  const i = deck.slides.findIndex((s) => s.id === slideId);
  if (i < 0) return { refused: "not_found" };
  const slide = deck.slides[i]!;
  if (slide.end) return { refused: "sources_slide" };
  const pictures = { ...(deck.pictures ?? {}), ...(next ? { [next.id]: next.pic } : {}) };
  const slides = [...deck.slides];
  if (i === 0) {
    if (!slide.cover) return { refused: "not_found" };
    if (slot && slide.cover.picture !== slot) return { refused: "picture_slot" };
    const { picture: _was, ...form } = slide.cover;
    slides[0] = { ...slide, cover: next ? { ...form, picture: next.id } : form, by: "hand" };
    return { deck: { ...deck, slides, pictures } };
  }
  if (!slide.env) return { refused: "not_found" };
  const html = slide.env.html;
  const shown = pictureIdsIn(html);
  if (slot && !shown.includes(slot)) return { refused: "picture_slot" };
  // Add on a page that already shows a picture replaces its first one (a page holds one picture of its own).
  const target = slot ?? shown[0] ?? null;
  let out: string;
  if (!next) out = target ? withoutSlot(html, target) : html;
  else if (target) out = html.split(`data-picture="${target}"`).join(`data-picture="${next.id}"`);
  else out = beside(html, next.id);
  slides[i] = { ...slide, env: { ...slide.env, html: out }, by: "hand" };
  return { deck: { ...deck, slides, pictures } };
}
