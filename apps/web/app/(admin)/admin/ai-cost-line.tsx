/**
 * AI cost per day on /admin (Today): one line, oldest day on the left, hover for the day's figure. Drawn with
 * recharts (already the app's chart library); the admin had no chart of its own before this.
 */
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export interface AiCostPoint {
  date: string; // YYYY-MM-DD UTC
  aiCostUsd: number;
}

const INK_MUTED = "#6b7280"; // gray-500
const GRID = "#f3f4f6"; // gray-100
const LINE = "#b91c1c"; // red-700, the admin accent

function shortDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
}

function usd(value: number, digits = 2): string {
  return `$${value.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function AiCostLine({ points }: { points: ReadonlyArray<AiCostPoint> }) {
  // Whole dollars on the axis unless the days are all small.
  const axisDigits = Math.max(0, ...points.map((p) => p.aiCostUsd)) < 10 ? 2 : 0;
  return (
    <div className="h-56 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={[...points]} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis
            dataKey="date"
            tickFormatter={shortDate}
            tick={{ fill: INK_MUTED, fontSize: 12 }}
            tickLine={false}
            axisLine={{ stroke: GRID }}
            minTickGap={24}
          />
          <YAxis
            tickFormatter={(v: number) => usd(v, axisDigits)}
            tick={{ fill: INK_MUTED, fontSize: 12 }}
            tickLine={false}
            axisLine={false}
            width={56}
          />
          <Tooltip
            formatter={(v) => [usd(Number(v)), "AI cost"]}
            labelFormatter={(label) => shortDate(String(label))}
            cursor={{ stroke: INK_MUTED, strokeDasharray: "3 3" }}
            contentStyle={{ fontSize: 12, borderRadius: 6, borderColor: "#e5e7eb" }}
          />
          <Line
            type="monotone"
            dataKey="aiCostUsd"
            stroke={LINE}
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4 }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
