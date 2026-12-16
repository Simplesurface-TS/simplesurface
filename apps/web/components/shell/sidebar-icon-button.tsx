"use client";

import type { ButtonHTMLAttributes } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@simplesurface/ui";

type SidebarIconReveal = "always" | "workspace-header" | "workspace-row" | "folder-row";
type SidebarIconTone = "default" | "danger";

const revealClasses: Record<SidebarIconReveal, string> = {
  always: "opacity-100",
  "workspace-header": "opacity-0 group-hover/wsheader:opacity-100 focus-visible:opacity-100",
  "workspace-row": "opacity-0 group-hover/ws:opacity-100 focus-visible:opacity-100",
  "folder-row": "opacity-0 group-hover/folder:opacity-100 focus-visible:opacity-100",
};

const toneClasses: Record<SidebarIconTone, string> = {
  default: "text-ink-light hover:text-ink-dark hover:bg-paper-parchment",
  danger: "text-ink-light hover:text-semantic-error hover:bg-paper-parchment",
};

interface SidebarIconButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "children" | "aria-label"
> {
  icon: LucideIcon;
  label: string;
  iconSize?: number;
  reveal?: SidebarIconReveal;
  tone?: SidebarIconTone;
}

export function SidebarIconButton({
  icon: Icon,
  label,
  title = label,
  iconSize = 11,
  reveal = "workspace-header",
  tone = "default",
  className,
  type = "button",
  ...props
}: SidebarIconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={title}
      className={cn(
        "flex h-5 w-5 flex-shrink-0 cursor-pointer items-center justify-center rounded transition-all duration-fast disabled:cursor-default",
        revealClasses[reveal],
        toneClasses[tone],
        className
      )}
      {...props}
    >
      <Icon size={iconSize} />
    </button>
  );
}
