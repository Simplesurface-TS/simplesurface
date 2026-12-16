/**
 * 3.5.11 Name the deck: Moe renamed a file (the API's rename_file, moe-next/rename-file.ts). The call's frame carries
 * the name as saved; the files list, the doc tab and the browser tab show it at once (an open deck reads its
 * redrawn cover again, simpleslides-viewer.tsx). Moe's own reply reads the same name back.
 */
import { useDocumentStore } from "@/lib/document-store";

export const RENAME_FILE_TOOL = "rename_file";

type MoeRenamed = { documentId: string; title: string; format: string };

function isMoeRenamed(output: unknown): output is MoeRenamed {
  const o = output as Partial<MoeRenamed> | null;
  return (
    !!o &&
    typeof o.documentId === "string" &&
    !!o.documentId &&
    typeof o.title === "string" &&
    !!o.title.trim() &&
    typeof o.format === "string"
  );
}

/** The frame of a rename_file call: the store takes the name as saved. False when the frame is not one. */
export function applyMoeRename(output: unknown): boolean {
  if (!isMoeRenamed(output)) return false;
  useDocumentStore.getState().noteRenamed(output.documentId, output.title);
  return true;
}
