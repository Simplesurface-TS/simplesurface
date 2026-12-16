import type { Metadata } from "next";
import { TAB_TITLE } from "@/lib/home/home-copy";

/** Re-walk N3 — until the page knows the workspace's name (it sets "<name> · Simplesurface" itself). */
export const metadata: Metadata = { title: TAB_TITLE.workspace(null) };

export default function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  return children;
}
