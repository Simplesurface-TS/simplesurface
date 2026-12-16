/**
 * Landing brand mark + wordmark. Swap this one file when the real logo lands.
 */

import Link from "next/link";
import { SimplesurfaceMark } from "@/components/icons/SimplesurfaceMark";

export function BrandMark({ href = "/" }: { href?: string }) {
  return (
    <Link
      href={href}
      className="flex items-center gap-2 no-underline text-ink-black"
      aria-label="Simplesurface home"
    >
      <SimplesurfaceMark
        size={30}
        className="text-ink-black shrink-0"
        ariaLabel="Simplesurface mark"
      />
      <span className="font-display text-[20px] font-medium tracking-[-0.02em] text-ink-black lowercase leading-none">
        simplesurface
      </span>
    </Link>
  );
}
