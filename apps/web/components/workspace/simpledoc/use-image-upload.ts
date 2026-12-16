"use client";

import { useCallback } from "react";
import { apiUploadImage, API_URL } from "@/lib/api";

/**
 * Upload an image through the workspace image endpoint and return a URL
 * the editor can render. Uses the exact path the canvas image block
 * uses (`pickImageSrc` in canvas/nodes/image-block-node.tsx) —
 * `${API_URL}/api/images/:imageId` — so rendering behaviour matches.
 */
export function useImageUpload(workspaceId: string): (file: File) => Promise<string> {
  return useCallback(
    async (file: File) => {
      const res = await apiUploadImage(workspaceId, file);
      return `${API_URL}/api/images/${res.imageId}`;
    },
    [workspaceId]
  );
}
