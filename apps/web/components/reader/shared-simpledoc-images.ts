import { API_URL } from "@/lib/api";

/**
 * Pictures in a shared simpledoc. The document keeps each uploaded picture's address as
 * `${API_URL}/api/images/<id>`, which needs sign-in; on the public page the same picture is read through the share
 * (`/public/shares/<token>/images/<id>`), which serves only pictures that document shows. Other addresses (a picture
 * from another site) are left as they are.
 */
const IMAGE_PATH =
  /\/api\/images\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

function imageIdOf(src: string): string | null {
  try {
    const m = IMAGE_PATH.exec(new URL(src.trim(), "http://local.invalid").pathname);
    return m ? m[1]!.toLowerCase() : null;
  } catch {
    return null;
  }
}

type JNode = { type?: string; attrs?: Record<string, unknown>; content?: JNode[] };

/** The document with each uploaded picture pointed at the share's picture route. Pure. */
export function publicImageJSON<T extends Record<string, unknown>>(
  json: T,
  token: string,
  apiUrl: string = API_URL
): T {
  const walk = (node: JNode): JNode => {
    let next = node;
    if (node.type === "image" && typeof node.attrs?.src === "string") {
      const id = imageIdOf(node.attrs.src);
      if (id) {
        next = {
          ...node,
          attrs: {
            ...node.attrs,
            src: `${apiUrl}/public/shares/${encodeURIComponent(token)}/images/${id}`,
          },
        };
      }
    }
    return Array.isArray(next.content) ? { ...next, content: next.content.map(walk) } : next;
  };
  return walk(json as JNode) as T;
}
