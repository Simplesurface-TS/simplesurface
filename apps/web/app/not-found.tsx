import Link from "next/link";
import { BrandMark } from "@/components/marketing/landing/BrandMark";
import { NotFoundBackButton } from "@/components/shell/not-found-back-button";

/**
 * App-wide 404. Kept dependency-free on purpose: our mark, our tokens, plain
 * links. It renders before sign-in, so it never names the assistant.
 */
export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col bg-paper-cream text-ink-black font-body">
      <div className="mx-auto w-full max-w-[1120px] box-border px-4 py-4">
        <BrandMark />
      </div>
      <div className="mx-auto flex w-full max-w-[640px] flex-1 flex-col justify-center box-border px-4 pb-24">
        <div className="mb-3 font-mono text-[11px] font-medium uppercase tracking-[0.18em] text-accent-amber-dark">
          404
        </div>
        <h1 className="font-display text-[30px] font-bold leading-[1.1] tracking-[-0.02em] sm:text-[44px]">
          Nothing is filed at this address.
        </h1>
        <p className="mt-4 max-w-[520px] font-display text-[16px] leading-[1.5] text-ink-medium sm:text-[19px]">
          Pages here start from a question. Try one from the home page, or go back to where you
          were.
        </p>
        <nav
          aria-label="Where to next"
          className="mt-8 flex flex-wrap items-center gap-x-4 gap-y-1"
        >
          <Link
            href="/"
            className="inline-flex min-h-11 items-center rounded-md bg-ink-black px-4 text-[14px] font-medium text-paper-cream no-underline"
          >
            Home
          </Link>
          <Link
            href="/dashboard"
            className="inline-flex min-h-11 items-center px-2 text-[14px] text-ink-medium no-underline hover:text-ink-black"
          >
            Open the app
          </Link>
          <Link
            href="/pricing"
            className="inline-flex min-h-11 items-center px-2 text-[14px] text-ink-medium no-underline hover:text-ink-black"
          >
            Pricing
          </Link>
          <NotFoundBackButton />
        </nav>
      </div>
    </main>
  );
}
