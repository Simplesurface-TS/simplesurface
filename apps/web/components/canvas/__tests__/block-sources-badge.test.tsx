// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { BlockSourcesBadge } from "../block-sources-badge";
import { useSourcesStore } from "@/lib/sources-store";

afterEach(() => {
  cleanup();
  // Sprint 12.5b (Day 2.1): panelOpen + panelWidth dropped from
  // sources-store. The badge no longer summons a panel surface;
  // it just toggles the artifact filter.
  useSourcesStore.setState({
    activeSessionId: null,
    filterArtifactId: null,
    filterArtifactType: null,
    searchQuery: "",
    sessions: {},
  });
});

describe("BlockSourcesBadge", () => {
  it("renders nothing when source_ids is empty", () => {
    const { container } = render(<BlockSourcesBadge blockId="blk-1" sourceIds={[]} />);
    expect(container.innerHTML).toBe("");
  });

  it("renders '1 source' for a single source", () => {
    render(<BlockSourcesBadge blockId="blk-1" sourceIds={["s1"]} />);
    expect(screen.getByTestId("block-sources-badge").textContent).toBe("1 source");
  });

  it("renders '3 sources' (plural) for three sources", () => {
    render(<BlockSourcesBadge blockId="blk-1" sourceIds={["s1", "s2", "s3"]} />);
    expect(screen.getByTestId("block-sources-badge").textContent).toBe("3 sources");
  });

  it("sets the artifact filter to this block on click", () => {
    // Sprint 12.5b (Day 2.1): pre-12.5b this test also asserted
    // panelOpen flipped to true. Panel surface is gone; the click
    // is now filter-only.
    useSourcesStore.setState({ filterArtifactId: null });
    render(<BlockSourcesBadge blockId="blk-42" sourceIds={["s1", "s2"]} />);
    fireEvent.click(screen.getByTestId("block-sources-badge"));
    const state = useSourcesStore.getState();
    expect(state.filterArtifactType).toBe("block");
    expect(state.filterArtifactId).toBe("blk-42");
  });

  it("clears the filter when clicked again (toggle)", () => {
    useSourcesStore.setState({
      filterArtifactType: "block",
      filterArtifactId: "blk-42",
    });
    render(<BlockSourcesBadge blockId="blk-42" sourceIds={["s1"]} />);
    fireEvent.click(screen.getByTestId("block-sources-badge"));
    expect(useSourcesStore.getState().filterArtifactId).toBe(null);
  });

  it("exposes source-count via data attr for CSS/tests", () => {
    render(<BlockSourcesBadge blockId="blk-1" sourceIds={["s1", "s2"]} />);
    expect(screen.getByTestId("block-sources-badge").getAttribute("data-source-count")).toBe("2");
  });

  it("surfaces the first three source titles as a native tooltip when session sources are provided", () => {
    render(
      <BlockSourcesBadge
        blockId="blk-1"
        sourceIds={["s1", "s2", "s3", "s4"]}
        sessionSources={[
          {
            id: "a",
            source_id: "s1",
            url: "https://a",
            title: "First",
            published_at: null,
            excerpt: "",
            created_at: "",
          },
          {
            id: "b",
            source_id: "s2",
            url: "https://b",
            title: "Second",
            published_at: null,
            excerpt: "",
            created_at: "",
          },
          {
            id: "c",
            source_id: "s3",
            url: "https://c",
            title: "Third",
            published_at: null,
            excerpt: "",
            created_at: "",
          },
          {
            id: "d",
            source_id: "s4",
            url: "https://d",
            title: "Fourth",
            published_at: null,
            excerpt: "",
            created_at: "",
          },
        ]}
      />
    );
    const title = screen.getByTestId("block-sources-badge").getAttribute("title") ?? "";
    expect(title).toContain("First");
    expect(title).toContain("Second");
    expect(title).toContain("Third");
    expect(title).not.toContain("Fourth");
    expect(title).toContain("+1 more");
  });
});
