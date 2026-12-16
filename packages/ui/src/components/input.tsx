"use client";

import * as React from "react";
import { cn } from "../lib/utils";

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  error?: boolean;
}

const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, error, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          "flex h-[36px] w-full rounded-md border bg-paper-white px-3 py-2 font-body text-base text-ink-black transition-colors duration-fast ease-out",
          "placeholder:text-ink-light",
          "focus:outline-none focus:ring-2 focus:ring-accent-amber/15 focus:border-accent-amber",
          "disabled:bg-paper-sand disabled:text-ink-light disabled:cursor-not-allowed",
          error ? "border-semantic-error" : "border-paper-parchment",
          className
        )}
        ref={ref}
        {...props}
      />
    );
  }
);
Input.displayName = "Input";

export { Input };
