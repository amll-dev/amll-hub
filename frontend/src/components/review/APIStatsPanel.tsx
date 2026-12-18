import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Activity, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { formatDateTime, formatNumber, formatPercent } from '@/lib/format';
import type { APIStatsGranularity } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { ListSkeleton } from '@/components/ui/Skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

const AXIS_TICK = { fontSize: 11, fill: 'var(--color-ink-3)' } as const;
const GRID_STROKE = 'var(--color-line)';

const GRANULARITIES: { key: APIStatsGranularity; label: string }[] = [
  { key: 'day', label: '日' },
  { key: 'week', label: '周' },
  { key: 'month', label: '月' },
  { key: 'year', label: '年' },
];

/** `2026-12-18` -> `12/18` */
function shortDate(date: string): string {
  const parts = date.split('-');
  return parts.length === 3 ? `${parts[1]}/${parts[2]}` : date;
}

function bucketTick(date: string, granularity: APIStatsGranularity): string {
  switch (granularity) {
    case 'day':
    case 'week':
      return shortDate(date);
    case 'month':
      return `${date.slice(2, 4)}/${date.slice(5, 7)}`;
    default:
      return date;
  }
}

function bucketTooltip(date: string, granularity: APIStatsGranularity): string {
  switch (granularity) {
    case 'week':
      return `${date} 起一周`;
    case 'year':
      return `${date} 年`;
    default:
      return date;
  }
}

function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  if (ms < 10) return `${ms.toFixed(1)} ms`;
  return `${Math.round(ms)} ms`;
}

function rangeDays(start?: string, end?: string): number {
  if (!start || !end) return 1;
  const s = new Date(`${start}T00:00:00`).getTime();
  const e = new Date(`${end}T00:00:00`).getTime();
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return 1;
  return Math.round((e - s) / 86_400_000) + 1;
}

type TipEntry = { name?: string; value?: number | string; color?: string; dataKey?: string };

function TrendTip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: readonly TipEntry[];
  label?: string | number;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-line bg-card px-2.5 py-2 shadow-lg">
      <p className="mb-1 text-xs text-ink-3">{String(label ?? '')}</p>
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
            {formatNumber(Number(entry.value))} 次
          </span>
        </p>
      ))}
    </div>
  );
}

function StatCard({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-lg border border-line bg-surface-2 p-4">
      <p className="text-xs text-ink-3">{label}</p>
      <p className="mt-1.5 text-2xl font-bold tabular-nums tracking-tight text-foreground">
        {value}
      </p>
      <p className="mt-1 text-xs text-ink-3">{hint}</p>
    </div>
  );
}

/** 审核中心 · 词库 API 调用统计面板（日 / 周 / 月 / 年） */
export function APIStatsPanel() {
  const [granularity, setGranularity] = useState<APIStatsGranularity>('month');

  const statsQuery = useQuery({
    queryKey: queryKeys.apiStats(granularity),
    queryFn: () => api.getAPIStats(granularity),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });

  const data = statsQuery.data;
  const errorMsg =
    statsQuery.error instanceof Error
      ? statsQuery.error.message
      : statsQuery.error
        ? '加载失败'
        : '';

  const trendTotal = data?.overview.totalCalls ?? 0;
  const endpoints = data?.endpoints ?? [];
  const days = rangeDays(data?.rangeStart, data?.rangeEnd);
  const maxBarSize = granularity === 'day' ? 12 : granularity === 'year' ? 28 : 18;
  const minTickGap = granularity === 'day' ? 24 : granularity === 'year' ? 8 : 16;

  return (
    <div className="space-y-5">
      {/* 标题 + 操作 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-bold tracking-tight text-foreground">
            <Activity className="h-5 w-5 text-primary" />
            词库 API 调用统计
          </h2>
          <p className="mt-1 text-xs text-ink-3">统计歌词搜索 / 获取等接口调用</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-md border border-line bg-card p-0.5">
            {GRANULARITIES.map((g) => (
              <Button
                key={g.key}
                type="button"
                variant={granularity === g.key ? 'default' : 'ghost'}
                size="sm"
                className="h-8 px-3 text-xs"
                onClick={() => setGranularity(g.key)}
              >
                {g.label}
              </Button>
            ))}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 border-line text-foreground hover:bg-surface-2"
            disabled={statsQuery.isFetching}
            onClick={() => void statsQuery.refetch()}
          >
            <RefreshCw className={`h-4 w-4 ${statsQuery.isFetching ? 'animate-spin' : ''}`} />
            刷新
          </Button>
        </div>
      </div>

      {statsQuery.isPending ? (
        <ListSkeleton rows={5} />
      ) : errorMsg ? (
        <p className="py-10 text-center text-sm text-error">{errorMsg}</p>
      ) : data ? (
        <div className="space-y-4">
          {/* 概览指标 */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <StatCard
              label="今日调用量"
              value={formatNumber(data.overview.todayCalls)}
              hint="今日 00:00（北京时间）起"
            />
            <StatCard
              label="区间调用量"
              value={formatNumber(data.overview.totalCalls)}
              hint={`日均 ${formatNumber(Math.round(trendTotal / days))} 次`}
            />
            <StatCard
              label="成功率"
              value={formatPercent(data.overview.successRate)}
              hint="状态码 < 400 的调用占比"
            />
            <StatCard
              label="无歌词占比"
              value={formatPercent(data.overview.noLyricsRate)}
              hint={`404 无歌词 ${formatNumber(data.overview.noLyricsCalls)} 次`}
            />
            <StatCard
              label="平均耗时"
              value={formatMs(data.overview.avgDurationMs)}
              hint="当前区间全部调用平均"
            />
          </div>

          {/* 趋势图 */}
          <div className="rounded-lg border border-line bg-surface-2 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium text-foreground">调用趋势</p>
              <div className="flex flex-wrap items-center gap-3 text-xs text-ink-3">
                <span className="flex items-center gap-1.5">
                  <span aria-hidden className="h-2 w-2 rounded-[2px] bg-primary" />
                  成功
                </span>
                <span className="flex items-center gap-1.5">
                  <span aria-hidden className="h-2 w-2 rounded-[2px] bg-warning" />
                  4xx
                </span>
                <span className="flex items-center gap-1.5">
                  <span aria-hidden className="h-2 w-2 rounded-[2px] bg-error" />
                  5xx
                </span>
              </div>
            </div>
            {trendTotal === 0 ? (
              <p className="py-12 text-center text-xs text-ink-3">
                暂无调用数据，接口产生调用后这里会自动统计
              </p>
            ) : (
              <div className="mt-3 h-[220px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={data.trend}
                    accessibilityLayer={false}
                    margin={{ top: 4, right: 4, bottom: 0, left: -16 }}
                  >
                    <CartesianGrid vertical={false} stroke={GRID_STROKE} strokeDasharray="3 3" />
                    <XAxis
                      dataKey="date"
                      tickFormatter={(value: string) => bucketTick(value, granularity)}
                      tick={AXIS_TICK}
                      axisLine={false}
                      tickLine={false}
                      minTickGap={minTickGap}
                      interval="preserveStartEnd"
                    />
                    <YAxis
                      tick={AXIS_TICK}
                      axisLine={false}
                      tickLine={false}
                      allowDecimals={false}
                      width={46}
                    />
                    <Tooltip
                      content={(props) => (
                        <TrendTip
                          active={props.active}
                          payload={props.payload as readonly TipEntry[] | undefined}
                          label={
                            typeof props.label === 'string'
                              ? bucketTooltip(props.label, granularity)
                              : props.label
                          }
                        />
                      )}
                      cursor={{ fill: 'var(--color-surface)' }}
                    />
                    <Bar
                      dataKey="success"
                      name="成功"
                      stackId="a"
                      fill="var(--color-primary)"
                      maxBarSize={maxBarSize}
                    />
                    <Bar
                      dataKey="clientErrors"
                      name="4xx"
                      stackId="a"
                      fill="var(--color-warning)"
                      maxBarSize={maxBarSize}
                    />
                    <Bar
                      dataKey="serverErrors"
                      name="5xx"
                      stackId="a"
                      fill="var(--color-error)"
                      radius={[2, 2, 0, 0]}
                      maxBarSize={maxBarSize}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          {/* 接口明细 */}
          <div className="rounded-lg border border-line bg-surface-2 p-4">
            <p className="mb-3 text-sm font-medium text-foreground">接口调用明细</p>
            {endpoints.length === 0 ? (
              <p className="py-8 text-center text-xs text-ink-3">暂无接口调用数据</p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>接口</TableHead>
                      <TableHead className="text-right">调用量</TableHead>
                      <TableHead className="text-right">成功率</TableHead>
                      <TableHead className="text-right">无歌词占比</TableHead>
                      <TableHead className="text-right">平均耗时</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {endpoints.map((item) => (
                      <TableRow key={`${item.method} ${item.endpoint}`}>
                        <TableCell>
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="rounded bg-surface px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink-2">
                              {item.method}
                            </span>
                            <span className="break-all font-mono text-xs text-foreground">
                              {item.endpoint}
                            </span>
                          </span>
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums text-ink-2">
                          {formatNumber(item.calls)}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums text-ink-2">
                          {formatPercent(item.successRate)}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums text-ink-2">
                          {formatPercent(item.noLyricsRate)}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums text-ink-2">
                          {formatMs(item.avgDurationMs)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>

          <p className="text-right text-xs text-ink-3">
            数据统计时间：{formatDateTime(data.generatedAt)} · 每 30 秒自动刷新
          </p>
        </div>
      ) : null}
    </div>
  );
}
