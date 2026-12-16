"use client";

/**
 * The board's cards rise in one after another the first time the board scrolls into view (design script 2).
 * Without JavaScript, without IntersectionObserver, or under reduced motion, the board simply shows.
 */

import { useEffect, useRef, type ReactNode } from "react";

export function BoardReveal({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const board = ref.current;
    if (!board || !("IntersectionObserver" in window)) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const items = [...board.querySelectorAll<HTMLElement>(".bc,.note2")];
    // Already on screen (a deep link, a tall window): leave it be rather than hide and re-show it.
    const r = board.getBoundingClientRect();
    if (r.top < window.innerHeight && r.bottom > 0) return;
    items.forEach((el, i) => {
      el.style.transitionDelay = `${i * 70}ms`;
    });
    board.classList.add("pre");
    const io = new IntersectionObserver(
      (es) => {
        if (es[0]?.isIntersecting) {
          board.classList.remove("pre");
          io.disconnect();
        }
      },
      { threshold: 0.2 }
    );
    io.observe(board);
    return () => io.disconnect();
  }, []);

  return (
    <div className="board" id="board" ref={ref}>
      {children}
    </div>
  );
}
