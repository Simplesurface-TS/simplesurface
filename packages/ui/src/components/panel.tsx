"use client";

import * as React from "react";
import { cn } from "../lib/utils";

interface PanelProps extends React.HTMLAttributes<HTMLDivElement> {
  bordered?: boolean;
}

const Panel = React.forwardRef<HTMLDivElement, PanelProps>(
  ({ className, bordered = true, ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        "bg-paper-white rounded-md p-4",
        bordered && "border border-paper-parchment",
        className
      )}
      {...props}
    />
  )
);
Panel.displayName = "Panel";

export { Panel };
