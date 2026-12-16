"use client";

import { useEffect, useState } from "react";

/** Go back to where the visitor was. Rendered only when there is a page to return to. */
export function NotFoundBackButton() {
  const [canGoBack, setCanGoBack] = useState(false);

  useEffect(() => {
    setCanGoBack(window.history.length > 1);
  }, []);

  if (!canGoBack) return null;
  return (
    <button
      type="button"
      onClick={() => window.history.back()}
      className="inline-flex min-h-11 items-center px-2 text-[14px] text-ink-medium hover:text-ink-black"
    >
      Back
    </button>
  );
}
