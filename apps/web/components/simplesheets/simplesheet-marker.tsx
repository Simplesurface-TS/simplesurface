"use client";

/**
 * The quiet mark that an xlsx is a simplesheet (a model Moe built, which Moe can change, every change a version): a
 * small sign beside its name in the file list, with the reason on hover. Words: copy:simplesheet.WEB.
 */

import { Sigma } from "lucide-react";
import { useSheetLines } from "@/lib/api-simplesheets";

export function SimplesheetMarker() {
  const t = useSheetLines();
  return (
    <span
      data-testid="simplesheet-marker"
      role="img"
      aria-label={t("marker")}
      title={`${t("marker")}: ${t("marker_title")}`}
      className="flex-none text-ink-light"
    >
      <Sigma size={11} aria-hidden />
    </span>
  );
}
