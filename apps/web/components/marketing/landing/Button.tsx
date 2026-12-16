import type { ReactNode } from "react";

type Variant = "primary" | "ghost";
type Size = "lg";

const base =
  "inline-flex items-center justify-center gap-2 rounded-md font-medium transition-colors no-underline cursor-pointer";
const sizeCls: Record<Size, string> = { lg: "h-11 px-5 text-[14px]" };
const variantCls: Record<Variant, string> = {
  primary:
    "bg-[color:var(--color-accent-amber)] text-[color:var(--color-ink-black)] hover:bg-[color:var(--color-accent-amber-light)]",
  ghost:
    "bg-transparent text-[color:var(--color-ink-dark)] hover:bg-[color:var(--color-paper-cream)]",
};

export function Button({
  children,
  variant = "primary",
  size = "lg",
  className = "",
}: {
  children: ReactNode;
  variant?: Variant;
  size?: Size;
  className?: string;
}) {
  return (
    <span className={`${base} ${sizeCls[size]} ${variantCls[variant]} ${className}`}>
      {children}
    </span>
  );
}
