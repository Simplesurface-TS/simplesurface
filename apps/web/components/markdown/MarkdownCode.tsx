"use client";

/**
 * Sprint 29.C.4 — markdown fenced-code-block renderer.
 *
 * Same root-cause family as MarkdownTable (Sprint 29.C.3): Tailwind v4's
 * Preflight reset strips the default UA padding/background/border/scroll
 * affordances off `<pre>`, and the prose-class string in `moe-prompt.tsx`
 * never replaced them, so fenced code blocks (e.g. ```python\n…\n```)
 * landed in chat as run-on un-bordered text in the body font. This wrapper
 * gives the parsed `<pre>` proper broadsheet styling — paper-sand
 * background, block-border outline, mono font, horizontal-scroll on
 * overflow — plus a hover-only "Copy" button (mirrors MarkdownTable's
 * affordance) that copies the raw code text.
 *
 * Wired into ReactMarkdown via `components={{ pre: MarkdownCode }}` from
 * the shared `moeMarkdownComponents` map. We override `pre` (not `code`)
 * because react-markdown emits `<pre><code class="language-foo">…</code></pre>`
 * for fenced blocks, and INLINE code (single-backtick) is a bare `<code>`
 * with no `<pre>` parent. Overriding `pre` therefore catches fenced blocks
 * exclusively and leaves inline code alone for the prose-class selector.
 *
 * Language label: pulled from the child `<code>` element's `language-foo`
 * className (the conventional emit shape from remark / rehype). Shown
 * top-right, muted, only when a language was parsed off the fence.
 *
 * Copy semantics: copies the raw textContent of the rendered `<code>`,
 * not the surrounding markdown source. The user pastes into an editor /
 * notebook / REPL and expects the code as-typed, not the fence syntax.
 */

import { useCallback, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Copy, Check } from "lucide-react";
import { toast } from "@simplesurface/ui";

interface MarkdownCodeProps {
  children?: ReactNode;
}

/**
 * Pull the `language-foo` token off a `<code>` child's className. Returns
 * the bare language id (e.g. "python") or `undefined` when no fence info
 * was provided. Defensive against children that aren't a `<code>` element
 * — react-markdown spec emits exactly one `<code>` child for a fenced
 * block, but a malformed AST or a custom remark plugin could produce
 * something else, and we'd rather render with no label than throw.
 */
export function extractLanguage(children: ReactNode): string | undefined {
  // react-markdown wraps the code element as the sole child of <pre>.
  // Walk children defensively — single-child fast path then fallback.
  const candidate = Array.isArray(children) ? children[0] : children;
  if (!candidate || typeof candidate !== "object") return undefined;
  const el = candidate as ReactElement<{ className?: string }>;
  const cn = el.props?.className;
  if (typeof cn !== "string") return undefined;
  const match = cn.match(/(?:^|\s)language-([a-zA-Z0-9_+-]+)/);
  return match ? match[1] : undefined;
}

export function MarkdownCode({ children }: MarkdownCodeProps) {
  const preRef = useRef<HTMLPreElement | null>(null);
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Memoize the language detection — the children prop reference is
  // stable across renders for a given fenced block, so re-running the
  // regex is wasteful but cheap; useMemo is defensive against future
  // re-renders triggered by parent state.
  const language = useMemo(() => extractLanguage(children), [children]);

  const handleCopy = useCallback(async () => {
    const node = preRef.current;
    if (!node) return;
    // textContent traverses the DOM and gives us the rendered code as
    // the user sees it (without language-class noise). This matches
    // what they'd select-and-copy by hand.
    const text = node.textContent ?? "";
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast("Code copied");
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      toast("Couldn't copy code");
    }
  }, []);

  return (
    <div
      className="group relative my-2 rounded-md border border-block-border bg-paper-sand"
      data-testid="markdown-code-wrapper"
    >
      {language ? (
        <span
          data-testid="markdown-code-lang"
          className="pointer-events-none absolute right-12 top-1.5 z-10 select-none rounded bg-paper-cream/80 px-1.5 py-0.5 text-[10px] font-body text-ink-medium"
        >
          {language}
        </span>
      ) : null}
      <button
        type="button"
        onClick={handleCopy}
        aria-label="Copy code"
        title="Copy code"
        data-testid="markdown-code-copy"
        className={
          "absolute right-1.5 top-1.5 z-10 flex items-center gap-1 rounded border border-block-border bg-paper-cream/95 px-1.5 py-0.5 text-[10px] font-body text-ink-medium shadow-sm transition-opacity hover:text-ink-dark hover:bg-paper-sand " +
          (copied ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")
        }
      >
        {copied ? (
          <>
            <Check size={10} className="text-semantic-success" />
            <span data-testid="markdown-code-copied">Copied</span>
          </>
        ) : (
          <>
            <Copy size={10} />
            <span>Copy</span>
          </>
        )}
      </button>
      <pre
        ref={preRef}
        data-testid="markdown-code"
        className={
          // White-space: pre to preserve indentation; overflow-x-auto on
          // <pre> so long lines scroll horizontally inside the block
          // without forcing the chat column wider. font-mono restores
          // the JetBrains Mono family that broadsheet.css already
          // declares for `code, pre`, but we re-assert for the Tailwind
          // arbitrary-variant chain to win specificity over Preflight.
          "overflow-x-auto whitespace-pre p-3 font-mono text-[13px] leading-[1.55] text-ink-dark " +
          // Strip the inline-code prose-class styling off the <code>
          // child of a fenced block. The bulk-message prose wrapper in
          // moe-prompt.tsx applies `[&_code]:bg-paper-sand
          // [&_code]:px-1 [&_code]:rounded` to ALL <code> descendants
          // (intended for INLINE code) — same specificity as our
          // descendant selectors here, so we mark these `!important`
          // to guarantee the fenced-block <code> renders flush inside
          // the wrapper regardless of upstream rule order. Inline
          // code (bare <code>, no <pre> parent) is unaffected and
          // keeps the prose-class pill styling.
          "[&_code]:!bg-transparent [&_code]:!p-0 [&_code]:!border-0 [&_code]:!rounded-none [&_code]:font-mono [&_code]:text-[13px]"
        }
      >
        {children}
      </pre>
    </div>
  );
}
