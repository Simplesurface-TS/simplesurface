import { MarketingNav, MarketingFooter } from "@/components/marketing/site-chrome";

/**
 * Layout for the `(marketing)` route group (blog, docs, pricing,
 * legal). Same cream surface, nav, footer and theme toggle as the
 * landing — one shared chrome component.
 */
export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col bg-paper-cream text-ink-black font-body text-base leading-normal">
      <MarketingNav />
      <main className="relative z-10 flex-1">{children}</main>
      <MarketingFooter />
    </div>
  );
}
