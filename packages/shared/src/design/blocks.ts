/** One block drawn into its region: the dispatch from block type to its drawing. Pure. */

import {
  area,
  barRanked,
  column,
  combo,
  donut,
  line,
  scatter,
  stacked,
  waterfall,
} from "./charts.js";
import type { Frame } from "./frame.js";
import { flow, kpiTiles, matrix, points, profile, table, timeline, twoSided } from "./frames.js";
import type { Box, RegionId } from "./geometry.js";
import type { BlockData } from "./resolve.js";

export function drawBlock(f: Frame, d: BlockData, R: Box, region: RegionId): void {
  switch (d.type) {
    case "column":
      return column(f, d, R, region);
    case "bar_ranked":
      return barRanked(f, d, R, region);
    case "stacked":
      return stacked(f, d, R, region);
    case "line":
      return line(f, d, R, region);
    case "donut":
      return donut(f, d, R, region);
    case "waterfall":
      return waterfall(f, d, R, region);
    case "scatter":
      return scatter(f, d, R, region);
    case "area":
      return area(f, d, R, region);
    case "combo":
      return combo(f, d, R, region);
    case "table":
      return table(f, d, R, region);
    case "kpi_tiles":
      return kpiTiles(f, d, R, region);
    case "points":
      return points(f, d, R, region);
    case "two_sided":
      return twoSided(f, d, R, region);
    case "timeline":
      return timeline(f, d, R, region);
    case "flow":
      return flow(f, d, R, region);
    case "matrix_2x2":
      return matrix(f, d, R, region);
    case "profile":
      return profile(f, d, R, region);
  }
}
