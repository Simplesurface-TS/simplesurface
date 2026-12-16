import type { Metadata } from "next";

export const metadata: Metadata = { title: "Moe Bench (preview)" };

export default function MoeBenchNextLayout({ children }: { children: React.ReactNode }) {
  return <div className="h-full">{children}</div>;
}
