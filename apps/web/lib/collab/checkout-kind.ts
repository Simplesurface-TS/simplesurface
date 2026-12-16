/**
 * Which check-out a document has, by its format: the web's copy of the API's leaseTypeOf (lib/collab/leases.ts). One
 * bar (components/collab/checkout-bar.tsx) serves every kind: a simpledoc's ("simpledoc"), and every stored file's
 * ("file": Word, Excel, PowerPoint, a simpleslides deck). A format added to the API's check-out is added here too.
 */

const FILE = new Set(["docx", "xlsx", "pptx", "simpleslides"]);

export function checkoutKindOf(format: string): "simpledoc" | "file" | null {
  if (format === "simpledoc") return "simpledoc";
  return FILE.has(format) ? "file" : null;
}

/**
 * Work that must be saved before a check-in ends the holder's lease (a deck's words still waiting on their pause), by
 * document id. The bar runs it, whichever editor registered it; one per document.
 */
const beforeCheckIn = new Map<string, () => Promise<void>>();

/** Register `fn` to run before the document is checked in; returns the undo. */
export function onBeforeCheckIn(documentId: string, fn: () => Promise<void>): () => void {
  beforeCheckIn.set(documentId, fn);
  return () => {
    if (beforeCheckIn.get(documentId) === fn) beforeCheckIn.delete(documentId);
  };
}

/** Run what waits before the document's check-in (nothing when nothing is registered); never throws. */
export async function runBeforeCheckIn(documentId: string): Promise<void> {
  await beforeCheckIn
    .get(documentId)?.()
    .catch(() => undefined);
}
