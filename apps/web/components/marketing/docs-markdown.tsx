/**
 * A docs page's Markdown in the public site's type (Server Component: the text is in the HTML a crawler reads, and
 * no script is needed to show it). The app's /help renders the same files with components/help/help-body.tsx.
 */
import Link from "next/link";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const LINK = "text-accent-amber-dark underline underline-offset-2 hover:text-ink-black";

const components: Components = {
  h2: ({ children }) => (
    <h2 className="mb-3 mt-10 font-display text-[20px] font-semibold leading-[1.25] tracking-[-0.01em] text-ink-black md:text-[24px]">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-2 mt-7 font-display text-[17px] font-semibold text-ink-black">{children}</h3>
  ),
  p: ({ children }) => <p className="my-4">{children}</p>,
  ul: ({ children }) => <ul className="my-4 list-disc space-y-2 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="my-4 list-decimal space-y-2 pl-5">{children}</ol>,
  strong: ({ children }) => <strong className="font-semibold text-ink-black">{children}</strong>,
  table: ({ children }) => (
    <div className="my-5 overflow-x-auto">
      <table className="w-full border-collapse text-left text-[14.5px]">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border-b border-paper-parchment px-3 py-2 font-semibold text-ink-black">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-b border-paper-parchment/70 px-3 py-2 align-top">{children}</td>
  ),
  a: ({ href = "", children }) =>
    href.startsWith("/") ? (
      <Link href={href} className={LINK}>
        {children}
      </Link>
    ) : (
      <a href={href} rel="noopener noreferrer" className={LINK}>
        {children}
      </a>
    ),
};

export function DocsMarkdown({ source }: { source: string }) {
  return (
    <div
      className="max-w-[680px] break-words text-[16px] leading-[1.65] text-ink-dark"
      data-testid="docs-body"
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {source}
      </ReactMarkdown>
    </div>
  );
}
