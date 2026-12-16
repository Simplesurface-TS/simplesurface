/**
 * A small per-day line under a "How it's used" number on /admin (Today): oldest day on the left, hover for the day's
 * count. Same recharts and colours as the AI cost line (ai-cost-line.tsx), without axes.
 */
import { Line, LineChart, ResponsiveContainer, Tooltip } from "recharts";

interface DayCount {
  date: string; // YYYY-MM-DD UTC
  count: number;
}

const INK_MUTED = "#6b7280"; // gray-500
const LINE = "#b91c1c"; // red-700, the admin accent

function shortDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
}

export function DaySpark({ points, label }: { points: ReadonlyArray<DayCount>; label: string }) {
  return (
    <div className="mt-2 h-10 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={[...points]} margin={{ top: 4, right: 2, bottom: 2, left: 2 }}>
          <Tooltip
            formatter={(v) => [Number(v).toLocaleString(), label]}
            labelFormatter={(_label, payload) =>
              shortDate(String(payload?.[0]?.payload?.date ?? ""))
            }
            cursor={{ stroke: INK_MUTED, strokeDasharray: "3 3" }}
            contentStyle={{ fontSize: 12, borderRadius: 6, borderColor: "#e5e7eb" }}
          />
          <Line
            type="monotone"
            dataKey="count"
            stroke={LINE}
            strokeWidth={1.5}
            dot={false}
            activeDot={{ r: 3 }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
