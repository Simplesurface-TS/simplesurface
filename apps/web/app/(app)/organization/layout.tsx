import type { Metadata } from "next";

/** Local walk, 21 Oct: the tab reads as the page, in the app's "<page> · Simplesurface" pattern, not the marketing line. */
export const metadata: Metadata = { title: "Organization · Simplesurface" };

export default function OrganizationLayout({ children }: { children: React.ReactNode }) {
  return children;
}
