import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { CenterTrendPoint } from '@/lib/types';
import { formatPercent } from '@/lib/format';

const AXIS_TICK = { fontSize: 11, fill: 'var(--color-ink-3)' } as const;
const GRID_STROKE = 'var(--color-line)';

/** `2026-11-01` -> `11/01` */
function shortDate(date: string): string {
  const parts = date.split('-');
  return parts.length === 3 ? `${parts[1]}/${parts[2]}` : date;
}

/** 图例：右上角小圆点 + 文案（opacity 与柱子填充保持一致） */
function Legend({ items }: { items: { label: string; color: string; opacity?: number }[] }) {
  return (
    <div className="mb-2 flex flex-wrap items-center justify-end gap-3">
      {items.map((item) => (
        <span key={item.label} className="flex items-center gap-1.5 text-xs text-ink-3">
          <span
            aria-hidden
            className="h-2 w-2 rounded-[2px]"
            style={{ backgroundColor: item.color, opacity: item.opacity ?? 1 }}
          />
          {item.label}
        </span>
      ))}
    </div>
  );
}

type TipEntry = { name?: string; value?: number | string; color?: string; dataKey?: string };

/** 统一的浮动提示，配色跟随主题变量 */
function ChartTip({
  active,
  payload,
  label,
  valueSuffix,
}: {
  active?: boolean;
  payload?: readonly TipEntry[];
  label?: string | number;
  valueSuffix?: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-line bg-card px-2.5 py-2 shadow-lg">
      <p className="mb-1 text-xs text-ink-3">{typeof label === 'string' ? label : label}</p>
      {payload.map((entry) => (
        <p
          key={String(entry.dataKey ?? entry.name)}
          className="flex items-center gap-1.5 text-xs text-foreground"
        >
          <span
            aria-hidden
            className="h-2 w-2 rounded-[2px]"
            style={{ backgroundColor: entry.color }}
          />
          <span className="text-ink-2">{entry.name}</span>
          <span className="ml-auto font-medium tabular-nums">
            {entry.value}
            {valueSuffix}
          </span>
        </p>
      ))}
    </div>
  );
}

/** 创作中心：每日投稿量（柱）+ 通过量（线） */
export function CreatorTrendChart({ points }: { points: CenterTrendPoint[] }) {
  return (
    <div>
      <Legend
        items={[
          { label: '投稿量', color: 'var(--color-primary)', opacity: 0.24 },
          { label: '通过量', color: 'var(--color-primary)' },
        ]}
      />
      <div className="h-[178px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={points}
            accessibilityLayer={false}
            margin={{ top: 4, right: 4, bottom: 0, left: -18 }}
          >
            <CartesianGrid vertical={false} stroke={GRID_STROKE} strokeDasharray="3 3" />
            <XAxis
              dataKey="date"
              tickFormatter={shortDate}
              tick={AXIS_TICK}
              axisLine={false}
              tickLine={false}
              minTickGap={26}
              interval="preserveStartEnd"
            />
            <YAxis
              tick={AXIS_TICK}
              axisLine={false}
              tickLine={false}
              allowDecimals={false}
              width={42}
            />
            <Tooltip
              content={(props) => (
                <ChartTip
                  active={props.active}
                  payload={props.payload as readonly TipEntry[] | undefined}
                  label={props.label}
                  valueSuffix=" 篇"
                />
              )}
              cursor={{ fill: 'var(--color-surface-2)' }}
            />
            <Bar
              dataKey="submitted"
              name="投稿量"
              fill="var(--color-primary)"
              fillOpacity={0.24}
              radius={[3, 3, 0, 0]}
              maxBarSize={12}
            />
            <Line
              dataKey="approved"
              name="通过量"
              type="monotone"
              stroke="var(--color-primary)"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 3 }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/** 审核中心：每日处理量按稿件类型堆叠 */
export function ReviewerTrendChart({ points }: { points: CenterTrendPoint[] }) {
  return (
    <div>
      <Legend
        items={[
          { label: '歌词', color: 'var(--color-primary)' },
          { label: 'IP 显示', color: 'var(--color-primary)', opacity: 0.55 },
          { label: '插件', color: 'var(--color-primary)', opacity: 0.28 },
        ]}
      />
      <div className="h-[178px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={points}
            accessibilityLayer={false}
            margin={{ top: 4, right: 4, bottom: 0, left: -18 }}
          >
            <CartesianGrid vertical={false} stroke={GRID_STROKE} strokeDasharray="3 3" />
            <XAxis
              dataKey="date"
              tickFormatter={shortDate}
              tick={AXIS_TICK}
              axisLine={false}
              tickLine={false}
              minTickGap={26}
              interval="preserveStartEnd"
            />
            <YAxis
              tick={AXIS_TICK}
              axisLine={false}
              tickLine={false}
              allowDecimals={false}
              width={42}
            />
            <Tooltip
              content={(props) => (
                <ChartTip
                  active={props.active}
                  payload={props.payload as readonly TipEntry[] | undefined}
                  label={props.label}
                  valueSuffix=" 篇"
                />
              )}
              cursor={{ fill: 'var(--color-surface-2)' }}
            />
            <Bar
              dataKey="lyric"
              name="歌词"
              stackId="a"
              fill="var(--color-primary)"
              maxBarSize={18}
            />
            <Bar
              dataKey="ip"
              name="IP 显示"
              stackId="a"
              fill="var(--color-primary)"
              fillOpacity={0.55}
              maxBarSize={18}
            />
            <Bar
              dataKey="plugin"
              name="插件"
              stackId="a"
              fill="var(--color-primary)"
              fillOpacity={0.28}
              radius={[3, 3, 0, 0]}
              maxBarSize={18}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/** 质量卡：环形进度 + 中心数字（入参是 0~1 比例） */
export function QualityRing({ ratio }: { ratio: number | null | undefined }) {
  const safe = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio as number)) : 0;
  const data = [
    { name: 'done', value: safe * 100 },
    { name: 'rest', value: (1 - safe) * 100 },
  ];
  return (
    <div
      role="img"
      aria-label={`通过率 ${formatPercent(ratio)}`}
      className="pointer-events-none relative mx-auto h-[104px] w-[104px] shrink-0 select-none outline-none"
    >
      <ResponsiveContainer width="100%" height="100%">
        <PieChart accessibilityLayer={false}>
          <Pie
            data={data}
            dataKey="value"
            innerRadius="78%"
            outerRadius="100%"
            startAngle={90}
            endAngle={-270}
            stroke="none"
            cornerRadius={6}
            isAnimationActive={false}
          >
            <Cell fill="var(--color-primary)" />
            <Cell fill="var(--color-line)" />
          </Pie>
        </PieChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-lg font-bold leading-none tabular-nums text-foreground">
          {formatPercent(ratio)}
        </span>
      </div>
    </div>
  );
}
