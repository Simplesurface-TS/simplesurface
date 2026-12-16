"use client";

import type { CSSProperties, ReactNode, Ref } from "react";
import { cn } from "@simplesurface/ui";

export function SelectionActionToolbar({
  children,
  className,
  style,
  testId,
  ariaLabel,
  toolbarRef,
  zIndexClass = "z-30",
}: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  testId?: string;
  ariaLabel?: string;
  toolbarRef?: Ref<HTMLDivElement>;
  zIndexClass?: string;
}) {
  return (
    <div
      ref={toolbarRef}
      data-testid={testId}
      role="toolbar"
      aria-label={ariaLabel}
      className={cn(
        "fixed flex items-center gap-0.5 bg-paper-white border border-paper-parchment rounded-lg shadow-elevation-2 px-1 py-0.5",
        zIndexClass,
        className
      )}
      style={style}
      onMouseDown={(e) => e.preventDefault()}
    >
      {children}
    </div>
  );
}

export function SelectionActionButton({
  icon,
  label,
  onClick,
  disabled,
  active,
}: {
  icon?: ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={cn(
        "flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-ink-medium hover:bg-paper-sand hover:text-ink-dark transition-all duration-fast whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-45",
        active && "bg-accent-amber/10 text-accent-amber-dark"
      )}
    >
      {icon}
      {label}
    </button>
  );
}

export function SelectionActionDivider() {
  return <div className="w-px h-4 bg-paper-parchment mx-0.5" aria-hidden="true" />;
}
