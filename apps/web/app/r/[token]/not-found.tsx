import { AlertCircle } from "lucide-react";

/**
 * A share link that was revoked or never existed (a 404). Deliberately the same words for both, as the reader's own
 * screen: telling them apart would let a prober find links that once worked.
 */
export default function SharedDocumentNotFound() {
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-2 bg-paper-cream px-4 text-center">
      <AlertCircle size={22} className="text-ink-light" />
      <p className="text-[13px] text-ink-dark">This link isn&apos;t available.</p>
      <p className="text-[12px] text-ink-light">
        It may have been revoked, or the link may be incorrect.
      </p>
    </div>
  );
}
