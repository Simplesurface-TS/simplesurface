/**
 * A simpledoc's Download (its row menu in the documents list, its editor's toolbar): the server makes the file on
 * request (GET /documents/:id/download/pdf|docx), its citations and Sources list as written, and the browser saves it
 * under the simpledoc's name. A file that can't be made is never saved: the error carries the analyst's line.
 */
import { API_URL, getActiveClerkToken } from "@/lib/api";

export type SimpledocExport = "pdf" | "docx";

export const SIMPLEDOC_EXPORTS: { id: SimpledocExport; label: string; making: string }[] = [
  { id: "pdf", label: "PDF", making: "Making the PDF…" },
  { id: "docx", label: "DOCX", making: "Making the DOCX…" },
];

/** The line when a file can't be made and the server gave none of its own. */
export const SIMPLEDOC_EXPORT_FAILED: Record<SimpledocExport, string> = {
  pdf: "The PDF couldn't be made just now. Try again in a minute.",
  docx: "The DOCX couldn't be made just now. Try again in a minute.",
};

const TYPES: Record<SimpledocExport, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

/** The name a file is saved as: the simpledoc's title, then the format's extension. */
export function simpledocFileName(title: string, format: SimpledocExport): string {
  const base =
    title
      .replace(/\.(simpledoc|docx|pdf)$/i, "")
      // eslint-disable-next-line no-control-regex -- control characters are exactly what goes
      .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "Simpledoc";
  return `${base}.${format}`;
}

/** The file, or an Error whose message is the analyst's line (the server's own, else ours). */
export async function apiDownloadSimpledoc(
  documentId: string,
  format: SimpledocExport
): Promise<Blob> {
  const failed = new Error(SIMPLEDOC_EXPORT_FAILED[format]);
  let res: Response;
  try {
    const bearer = (await getActiveClerkToken()) ?? "";
    res = await fetch(`${API_URL}/documents/${encodeURIComponent(documentId)}/download/${format}`, {
      headers: { Authorization: `Bearer ${bearer}` },
    });
  } catch {
    throw failed;
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
    // Only our own refusals' words (an empty simpledoc, a PDF that can't be made now); a rate limit's is not one.
    const said =
      (res.status === 503 || res.status === 422) &&
      typeof body?.message === "string" &&
      body.message
        ? body.message
        : null;
    throw said ? new Error(said) : failed;
  }
  const type = res.headers.get("content-type") ?? "";
  if (!type.startsWith(TYPES[format])) throw failed;
  const bytes = await res.arrayBuffer().catch(() => null);
  if (!bytes || bytes.byteLength === 0) throw failed;
  return new Blob([bytes], { type: TYPES[format] });
}

/** Make the file and save it through a link, as the browser saves a link the analyst presses. */
export async function saveSimpledoc(
  documentId: string,
  title: string,
  format: SimpledocExport
): Promise<void> {
  const blob = await apiDownloadSimpledoc(documentId, format);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = simpledocFileName(title, format);
  document.body.appendChild(a);
  a.click();
  a.remove();
  // The browser has the file once the click is handled; the address can go after.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
