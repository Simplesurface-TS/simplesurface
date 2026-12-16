/**
 * A drawn page's runs of words as the editor reads them in the browser (the shared slideRuns reader, here on
 * htmlparser2's tree), each sent back unchanged: what a test types into.
 */
import { DomUtils, parseDocument } from "htmlparser2";
import { Element, Text, type ChildNode } from "domhandler";
import { slideRuns, type SimpleSlidesWordsPiece } from "@simplesurface/shared";

export function runsOf(html: string, cover = false): SimpleSlidesWordsPiece[] {
  const doc = parseDocument(html, { decodeEntities: true });
  const find = (test: (e: Element) => boolean) =>
    DomUtils.findOne(test, doc.children as ChildNode[], true);
  const title = find((e) => e.name === "h1" && (e.attribs.class ?? "").includes("ss-title"));
  // On the cover, its sentence stands where a page's body is (the web's words.ts, the renderer's measure).
  const body =
    find((e) => e.name === "main" && (e.attribs.class ?? "").includes("ss-body")) ??
    (cover
      ? find((e) => e.name === "div" && (e.attribs.class ?? "").split(" ").includes("ss-sub"))
      : null);
  return slideRuns<ChildNode>([title, body], {
    kids: (n) => (n instanceof Element ? n.children : []),
    text: (n) => (n instanceof Text ? n.data : null),
    attr: (n, name) => (n instanceof Element ? (n.attribs[name] ?? null) : null),
    cls: (n) => (n instanceof Element ? (n.attribs.class ?? "") : ""),
    tag: (n) => (n instanceof Element ? n.name.toLowerCase() : null),
  }).map((r) => ({ k: r.k, was: r.segs, now: [...r.segs] }));
}
