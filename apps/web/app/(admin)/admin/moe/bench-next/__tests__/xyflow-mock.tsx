/**
 * A stand-in for the React Flow canvas, so the bench tests that are not about drawing stay fast: jsdom redraws the
 * real canvas (54 tiles with 8 handles each, about 80 edges) in 1.5 to 3 s a render, and the Map tab is the page's
 * default. The stand-in renders what the page hands it: each node's own component from `nodeTypes` (so the tiles with
 * their `data-state`, `data-records`, figures and buttons are all really there) and what the page puts in a
 * `ViewportPortal` (the guides), and nothing else: no edges, no handles, no viewport, no minimap. It keeps the
 * page's `onNodesChange`, so a test can hand it the changes a drag makes.
 *
 * Use it from a test file with
 *
 *   vi.mock("@xyflow/react", async (importActual) =>
 *     (await import("./xyflow-mock")).xyflowStandIn(await importActual())
 *   );
 *
 * A test that needs the real canvas sets `canvas.real = true` (and resets it in `beforeEach`); the stand-in then hands
 * every component straight to the real library.
 */

import type * as XyflowModule from "@xyflow/react";

type Xyflow = typeof XyflowModule;

/**
 * `real: true` renders the real React Flow for the test that is running. `nodes` and `edges` are what the stand-in was
 * last handed, as the very arrays and objects the page built, so a test can pin their identity across a render.
 */
export const canvas: {
  real: boolean;
  nodes: FakeNode[] | null;
  edges: FakeEdge[] | null;
  nodesDraggable: boolean | null;
  onNodesChange: ((changes: unknown[]) => void) | null;
} = { real: false, nodes: null, edges: null, nodesDraggable: null, onNodesChange: null };

export type FakeNode = {
  id: string;
  type?: string;
  data: unknown;
  width?: number;
  height?: number;
  measured?: { width?: number; height?: number };
};
export type FakeEdge = { id: string; source: string; target: string; className?: string };

type FlowProps = {
  nodes?: FakeNode[];
  edges?: FakeEdge[];
  nodeTypes?: Record<string, React.ComponentType<Record<string, unknown>>>;
  colorMode?: string;
  nodesDraggable?: boolean;
  onNodesChange?: (changes: unknown[]) => void;
  children?: React.ReactNode;
};

export function xyflowStandIn(actual: Xyflow): Xyflow {
  const Real = actual.ReactFlow as unknown as React.ComponentType<FlowProps>;

  function ReactFlow(props: FlowProps) {
    if (canvas.real) return <Real {...props} />;
    const { nodes = [], edges = [], nodeTypes = {}, colorMode, children } = props;
    canvas.nodes = nodes;
    canvas.edges = edges;
    canvas.nodesDraggable = props.nodesDraggable ?? null;
    canvas.onNodesChange = props.onNodesChange ?? null;
    return (
      <div
        data-testid="flow-stand-in"
        data-color-mode={colorMode}
        data-edge-count={edges.length}
        className="react-flow"
      >
        {nodes.map((n) => {
          const Component = n.type ? nodeTypes[n.type] : undefined;
          return Component ? (
            <Component key={n.id} id={n.id} type={n.type} data={n.data} selected={false} />
          ) : null;
        })}
        {children}
      </div>
    );
  }

  // The parts that live inside the canvas: drawn by the real library or not at all.
  const inside = <P extends object>(name: keyof Xyflow) => {
    const Part = actual[name] as unknown as React.ComponentType<P>;
    return function InsideCanvas(props: P) {
      return canvas.real ? <Part {...props} /> : null;
    };
  };

  return {
    ...actual,
    ReactFlow: ReactFlow as unknown as Xyflow["ReactFlow"],
    Handle: inside("Handle") as unknown as Xyflow["Handle"],
    Controls: inside("Controls") as unknown as Xyflow["Controls"],
    MiniMap: inside("MiniMap") as unknown as Xyflow["MiniMap"],
    Background: inside("Background") as unknown as Xyflow["Background"],
    ViewportPortal: function ViewportPortal(props: { children?: React.ReactNode }) {
      const Part = actual.ViewportPortal as unknown as React.ComponentType<typeof props>;
      return canvas.real ? <Part {...props} /> : <>{props.children}</>;
    } as unknown as Xyflow["ViewportPortal"],
  };
}
