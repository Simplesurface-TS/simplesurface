/**
 * A simpledoc behind a share link: what of it leaves the server, and which pictures belong to it.
 *
 * A shared simpledoc is read live (the link shows the document as it is now). The reader gets
 * `simple_docs.content_json` — the snapshot rewritten on every save — with the internal filing marks taken off
 * (`moeFiling` is the id of the update that added a block, not content). Block ids stay: a chart finds its table by
 * them. Pictures are served only when the document itself shows them (`imageIdsInDoc`), and the share route also
 * checks the picture belongs to the shared document's workspace.
 */
import * as Y from "yjs";
import {
  applyDocJSONToDoc,
  FILING_ATTR,
  printableSources,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";
import { imageIdFromSrc } from "../report-images.js";

type JNode = { type?: string; attrs?: Record<string, unknown>; content?: JNode[] } & Record<
  string,
  unknown
>;

function mapNodes(node: JNode, fn: (n: JNode) => JNode): JNode {
  const next = fn({ ...node });
  if (Array.isArray(next.content)) next.content = next.content.map((c) => mapNodes(c, fn));
  return next;
}

/** The document as a reader may see it: the same content, without the filing marks. */
export function publicSimpleDocJSON(json: unknown): SimpleDocJSON {
  const root = (json && typeof json === "object" ? json : { type: "doc", content: [] }) as JNode;
  const clean = mapNodes(root, (n) => {
    if (n.attrs && FILING_ATTR in n.attrs) {
      const { [FILING_ATTR]: _filing, ...rest } = n.attrs;
      n.attrs = rest;
    }
    return n;
  }) as unknown as SimpleDocJSON;
  // Sources: a link is printed only when it is a web address (an uploaded file shows its name alone).
  return printableSources(clean);
}

/** Ids of our uploaded pictures the document shows (`/api/images/<id>` addresses). */
export function imageIdsInDoc(json: unknown): Set<string> {
  const ids = new Set<string>();
  const walk = (n: JNode | undefined) => {
    if (!n || typeof n !== "object") return;
    if (n.type === "image" && typeof n.attrs?.src === "string") {
      const id = imageIdFromSrc(n.attrs.src);
      if (id) ids.add(id);
    }
    if (Array.isArray(n.content)) n.content.forEach(walk);
  };
  walk(json as JNode);
  return ids;
}

/** The document with each picture address pointed at its copy (`old id -> new id`); other addresses untouched. */
export function withImageIds(
  json: SimpleDocJSON,
  idMap: ReadonlyMap<string, string>
): SimpleDocJSON {
  if (idMap.size === 0) return json;
  return mapNodes(json as unknown as JNode, (n) => {
    if (n.type === "image" && typeof n.attrs?.src === "string") {
      const src = n.attrs.src;
      const id = imageIdFromSrc(src);
      const next = id ? idMap.get(id) : undefined;
      if (id && next) n.attrs = { ...n.attrs, src: src.replace(new RegExp(id, "i"), next) };
    }
    return n;
  }) as unknown as SimpleDocJSON;
}

/** A fresh Yjs state holding `json` — no edit history from the original carried over. */
export function freshYjsState(json: SimpleDocJSON): Uint8Array {
  const ydoc = new Y.Doc();
  try {
    applyDocJSONToDoc(ydoc, json);
    return Y.encodeStateAsUpdate(ydoc);
  } finally {
    ydoc.destroy();
  }
}
