// @vitest-environment jsdom
/**
 * The Library's open button (use-library-copy.ts): one wording, "Open in Simplesurface", as the landing's preview and
 * the page name it (walk 27 Nov: a reader who already had a copy saw "Open your copy"). Having a copy changes where
 * the click goes (straight to it), never the words.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

const { push, myCopy, copyItem, events } = vi.hoisted(() => ({
  push: vi.fn(),
  myCopy: vi.fn(),
  copyItem: vi.fn(),
  events: [] as string[],
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, orgId: "org_1" }),
  useClerk: () => ({}),
}));
vi.mock("@/lib/api", () => ({ getActiveClerkToken: async () => "token" }));
vi.mock("@/lib/open-clerk-auth", () => ({ openClerkAuth: vi.fn() }));
vi.mock("@/lib/personal-org", () => ({ setUpWorkspaceOrg: vi.fn() }));
vi.mock("@/lib/public-demo-host", () => ({
  appUrl: (p: string) => `${window.location.origin}${p}`,
}));
vi.mock("@/lib/library", () => ({
  apiMyLibraryCopy: myCopy,
  apiCopyLibraryItem: copyItem,
  libraryVisitorId: () => "visitor-1",
  sendLibraryEvent: (_slug: string, type: string) => events.push(type),
}));

import { useLibraryCopy } from "../use-library-copy";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  events.length = 0;
});

describe("useLibraryCopy: the button's words", () => {
  it("reads 'Open in Simplesurface' before a copy exists", async () => {
    myCopy.mockResolvedValue(null);
    const { result } = renderHook(() => useLibraryCopy("uk-housing", "item-1"));
    await waitFor(() => expect(myCopy).toHaveBeenCalled());
    expect(result.current.label).toBe("Open in Simplesurface");
  });

  it("still reads 'Open in Simplesurface' once the reader has a copy, and the click opens that copy", async () => {
    myCopy.mockResolvedValue({ workspaceId: "ws-1", documentId: "doc-1" });
    const { result } = renderHook(() => useLibraryCopy("uk-housing", "item-1"));
    await waitFor(() => expect(myCopy).toHaveBeenCalled());
    // Let the copy the server named land in the hook's state.
    await act(async () => undefined);
    expect(result.current.label).toBe("Open in Simplesurface");
    act(() => result.current.open());
    expect(push).toHaveBeenCalledWith("/workspace/ws-1?doc=doc-1");
    expect(copyItem).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });
});
