import type { Metadata } from "next";

/** Walk C4 — the Home tab reads as Home, not the marketing line. */
export const metadata: Metadata = { title: "Home · Simplesurface" };

export default function HomeLayout({ children }: { children: React.ReactNode }) {
  return children;
}
