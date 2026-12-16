"use client";

import * as React from "react";
import type { LucideIcon } from "lucide-react";
import { cva } from "class-variance-authority";
import { cn } from "../lib/utils";
import { Button } from "./button";

/**
 * Wave 1 (Club U1.5) — canonical empty-state primitive.
 *
 * One drop-in component for every "nothing here yet" surface in the
 * app: canvas, chat, history, skills, spend, workspaces. Each surface
 * adopts it by importing its variant from
 * `apps/web/lib/empty-state-variants.ts` and passing the entry to
 * <EmptyState />. Keeping the component visually opinionated (one
 * layout, one icon treatment, one type ramp) is the whole point — it
 * stops the ad-hoc empty states from drifting apart.
 *
 * The component is intentionally NOT mounted on any surface in this
 * wave; Wave 2 swaps the existing ad-hoc states for this primitive.
 */

const containerVariants = cva("max-w-sm mx-auto py-12 px-4 flex flex-col items-center text-center");

export interface EmptyStateProps {
  /** Any lucide-react icon component. */
  icon: LucideIcon;
  /** Headline copy, e.g. "Nothing here yet". */
  title: string;
  /** Optional supporting line under the title. */
  description?: string;
  /** Optional call-to-action. Renders a secondary Button when provided. */
  cta?: {
    label: string;
    onClick: () => void;
  };
  className?: string;
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  cta,
  className,
}: EmptyStateProps): React.ReactElement {
  return (
    <div className={cn(containerVariants(), className)}>
      <div className="bg-paper-sand rounded-full p-4 mb-4">
        <Icon size={28} className="text-ink-medium" aria-hidden="true" />
      </div>
      <p className="text-base font-medium text-ink-dark mb-1">{title}</p>
      {description ? (
        <p className="text-sm text-ink-medium leading-relaxed mb-4">{description}</p>
      ) : null}
      {cta ? (
        <Button variant="secondary" size="sm" onClick={cta.onClick}>
          {cta.label}
        </Button>
      ) : null}
    </div>
  );
}
