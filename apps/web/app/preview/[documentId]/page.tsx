"use client";

/**
 * In-app document preview (PR C, doc-reader-preview). Authenticated
 * only — the owner/workspace-member entry point to the reader
 * described in the sprinter brief §2. Primary CTA is "Open in
 * editor"; the reader itself is the shared `DocumentReader` component
 * `/r/[token]` (PR D) also mounts.
 */

import { useEffect, useState, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import { AlertCircle, Loader2 } from "lucide-react";
import { DocumentReader } from "@/components/reader/document-reader";
import { ShareDialog } from "@/components/reader/share-dialog";
import { apiGetDocument, getActiveClerkToken, API_URL, type DocumentApiShape } from "@/lib/api";

export default function DocumentPreviewPage() {
  const params = useParams<{ documentId: string }>();
  const documentId = params.documentId;
  const router = useRouter();

  const [doc, setDoc] = useState<DocumentApiShape | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [meta, token] = await Promise.all([apiGetDocument(documentId), getActiveClerkToken()]);
      setDoc(meta);
      setAuthToken(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load document");
    }
  }, [documentId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 bg-paper-cream">
        <AlertCircle size={22} className="text-semantic-error" />
        <p className="text-[13px] text-ink-medium">{error}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="rounded border border-ink-light px-3 py-1 text-[13px] text-ink-medium hover:bg-paper-sand"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="flex h-screen items-center justify-center bg-paper-cream">
        <Loader2 size={20} className="animate-spin text-ink-light" />
      </div>
    );
  }

  if (doc.format === "xlsx") {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-2 bg-paper-cream px-4 text-center">
        <p className="text-[13px] text-ink-dark">{doc.title}</p>
        <p className="text-[12px] text-ink-light">
          Spreadsheets don&apos;t have a preview — open it in the editor instead.
        </p>
        <button
          type="button"
          onClick={() => router.push(`/workspace/${doc.workspaceId}?doc=${doc.id}`)}
          className="mt-2 rounded-md bg-accent-amber px-3 py-1.5 text-[12px] font-medium text-on-accent hover:brightness-95"
        >
          Open in editor
        </button>
      </div>
    );
  }

  return (
    <div className="h-screen">
      <DocumentReader
        title={doc.title}
        pdfUrl={`${API_URL}/documents/${doc.id}/rendition`}
        authToken={authToken ?? undefined}
        primaryAction={{
          label: "Open in editor",
          onClick: () => router.push(`/workspace/${doc.workspaceId}?doc=${doc.id}`),
        }}
        onShare={() => setShareOpen(true)}
      />
      {shareOpen && <ShareDialog documentId={doc.id} onClose={() => setShareOpen(false)} />}
    </div>
  );
}
