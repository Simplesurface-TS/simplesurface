"use client";

import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center whitespace-nowrap font-body text-sm font-medium transition-colors duration-fast ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 disabled:pointer-events-none disabled:opacity-50 rounded-md",
  {
    variants: {
      variant: {
        // `text-on-accent` (not `text-ink-black`): amber stays a light
        // surface in dark mode, but `--color-ink-black` flips to cream
        // there — which made primary buttons cream-on-amber.
        primary:
          "bg-accent-amber text-on-accent hover:bg-accent-amber-light active:bg-accent-amber-dark",
        secondary: "bg-transparent text-ink-dark border border-paper-parchment hover:bg-paper-sand",
        ghost: "bg-transparent text-ink-medium hover:text-ink-dark",
        danger:
          "bg-transparent text-semantic-error border border-semantic-error hover:bg-semantic-error/[0.08]",
      },
      size: {
        xs: "h-[24px] px-2 text-[11px]",
        sm: "h-[32px] px-4 text-sm",
        md: "h-[36px] px-4 text-sm",
        lg: "h-[40px] px-4 text-sm",
      },
    },
    defaultVariants: {
      variant: "primary",
      size: "md",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />
    );
  }
);
Button.displayName = "Button";

export { Button, buttonVariants };
