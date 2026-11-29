import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, FolderOpen, Package, Search } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { formatDateTime, formatPercent, formatReviewLatency } from '@/lib/format';
import { CenterCard, CenterCardSkeleton, CenterEmpty, CenterError } from './CenterCard';
import { KpiCard } from './KpiCard';
import { QualityRing, ReviewerTrendChart } from './CenterCharts';
import { RankList } from './RankList';
import { cn } from '@/lib/utils';

const RANGE_OPTIONS = [
  { days: 7, label: '7 天' },
  { days: 14, label: '14 天' },
  { days: 30, label: '30 天' },
] as const;

/** 每个待办列最多展示的条数 */
const QUEUE_LIMIT = 3;
/** 质量指标固定看近 30 天 */
const QUALITY_DAYS = 30;
/** 处理榜窗口（近 30 天，按自然日回溯） */
const RANK_DAYS = 30;

function RangeSwitch({ days, onChange }: { days: number; onChange: (days: number) => void }) {
  return (
    <div className="flex shrink-0 items-center rounded-full border border-line p-0.5">
      {RANGE_OPTIONS.map((opt) => (
        <button
          key={opt.days}
          type="button"
          onClick={() => onChange(opt.days)}
          className={cn(
            'rounded-full px-2.5 py-1 text-xs transition-colors',
            days === opt.days
              ? 'bg-surface-2 font-medium text-foreground'
              : 'text-ink-3 hover:text-ink-2'
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

/** 待办队列里的一列 */
function QueueColumn({
  icon: Icon,
  label,
  total,
  loading,
  error,
  empty,
  onViewAll,
  children,
}: {
  icon: LucideIcon;
  label: string;
  total: number;
  loading: boolean;
  error: string;
  empty: string;
  onViewAll: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0 px-1 sm:px-3 sm:first:pl-0 sm:last:pr-0">
      <div className="mb-2 flex items-center gap-1.5">
        <Icon className="h-3.5 w-3.5 shrink-0 text-ink-3" />
        <span className="truncate text-xs font-medium text-ink-2">{label}</span>
        <span className="ml-auto shrink-0 rounded-full bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-ink-2">
          {total}
        </span>
      </div>
      {loading ? (
        <CenterCardSkeleton rows={3} />
      ) : error ? (
        <p className="py-6 text-center text-xs text-error">{error}</p>
      ) : total === 0 ? (
        <CenterEmpty>{empty}</CenterEmpty>
      ) : (
        <>
          <ul className="-mx-1 space-y-0.5">{children}</ul>
          <button
            type="button"
            onClick={onViewAll}
            className="mt-1.5 flex items-center gap-0.5 px-1 text-xs text-ink-3 transition-colors hover:text-primary"
          >
            查看全部
            <ChevronRight className="h-3 w-3" />
          </button>
        </>
      )}
    </div>
  );
}

/** 待办行 */
function QueueRow({
  title,
  tag,
  time,
  onOpen,
}: {
  title: string;
  tag: string;
  time: string;
  onOpen: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="w-full rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-surface-2"
      >
        <p className="truncate text-xs font-medium text-foreground">{title}</p>
        <p className="mt-0.5 truncate text-[11px] text-ink-3">
          {tag}
          <span className="mx-1 text-line">·</span>
          {time}
        </p>
      </button>
    </li>
  );
}

/** 审核中心首页 */
export function ReviewHome({
  onOpenLyric,
  onOpenIp,
  onOpenPlugin,
  onGoView,
}: {
  onOpenLyric: (id: number) => void;
  onOpenIp: (id: number) => void;
  onOpenPlugin: (key: string) => void;
  onGoView: (view: 'content' | 'search-ip' | 'plugins') => void;
}) {
  const [days, setDays] = useState<number>(14);

  const statsQuery = useQuery({
    queryKey: queryKeys.submissionStats('reviewer'),
    queryFn: () => api.submissionStats('reviewer'),
    staleTime: 30_000,
  });
  const trendQuery = useQuery({
    queryKey: queryKeys.submissionTrend('reviewer', days),
    queryFn: () => api.submissionTrend({ mode: 'reviewer', days }),
    staleTime: 30_000,
  });
  const qualityQuery = useQuery({
    queryKey: queryKeys.submissionQuality('reviewer', QUALITY_DAYS),
    queryFn: () => api.submissionQuality({ mode: 'reviewer', days: QUALITY_DAYS }),
    staleTime: 60_000,
  });
  // 今日榜用于 KPI 的「今日已处理」，处理榜本身按月看
  const rankQuery = useQuery({
    queryKey: queryKeys.reviewerRank(1),
    queryFn: () => api.reviewerRank({ days: 1, limit: 5 }),
    staleTime: 30_000,
  });
  const monthRankQuery = useQuery({
    queryKey: queryKeys.reviewerRank(RANK_DAYS),
    queryFn: () => api.reviewerRank({ days: RANK_DAYS, limit: 5 }),
    staleTime: 60_000,
  });

  const lyricsQuery = useQuery({
    queryKey: queryKeys.submissions({
      mode: 'review',
      status: 'pending',
      limit: QUEUE_LIMIT,
      page: 1,
    }),
    queryFn: () => api.listAllSubmissions({ status: 'pending', page: 1, limit: QUEUE_LIMIT }),
    staleTime: 15_000,
  });
  const searchIpQuery = useQuery({
    queryKey: queryKeys.searchIpHomePending,
    queryFn: () =>
      api.listAllSearchIpSubmissions({ status: 'pending', page: 1, limit: QUEUE_LIMIT }),
    staleTime: 15_000,
  });
  const pluginQuery = useQuery({
    queryKey: queryKeys.pluginReviewQueue({
      page: 1,
      pageSize: QUEUE_LIMIT,
      status: 'pending',
    }),
    queryFn: () =>
      api.pluginStore.reviewQueue({ page: 1, pageSize: QUEUE_LIMIT, status: 'pending' }),
    staleTime: 15_000,
  });

  const stats = statsQuery.data;
  const quality = qualityQuery.data;
  const lyricTotal = stats?.pending ?? lyricsQuery.data?.total ?? 0;
  const ipTotal = searchIpQuery.data?.total ?? 0;
  const pluginTotal = pluginQuery.data?.total ?? 0;
  const pendingTotal = lyricTotal + ipTotal + pluginTotal;

  const errText = (q: { error: unknown }) =>
    q.error instanceof Error ? q.error.message : q.error ? '加载失败' : '';

  return (
    <div className="space-y-4 pb-2">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-foreground">审核概览</h1>
          <p className="mt-1 text-xs text-ink-3">近 {days} 天数据</p>
        </div>
        <RangeSwitch days={days} onChange={setDays} />
      </header>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <KpiCard
          label="待审核"
          value={statsQuery.isLoading ? null : pendingTotal}
          unit="篇"
          hint={
            statsQuery.isLoading
              ? undefined
              : `歌词 ${lyricTotal} · IP ${ipTotal} · 插件 ${pluginTotal}`
          }
        />
        <KpiCard
          label="今日已处理"
          value={rankQuery.isLoading ? null : (rankQuery.data?.myCount ?? 0)}
          unit="篇"
          hint={rankQuery.data ? `团队今日 ${rankQuery.data.total} 篇` : undefined}
        />
        <KpiCard
          // 通过率已经在「歌词质量」卡的环形里，这里改为看处理量，
          // 跟随右上角的窗口切换，避免和环形重复
          label={`近 ${days} 天处理量`}
          value={trendQuery.isLoading ? null : (trendQuery.data?.totalHandled ?? 0)}
          unit="篇"
        />
        <KpiCard
          label="平均响应"
          value={qualityQuery.isLoading ? null : formatReviewLatency(quality?.avgReviewMinutes)}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <CenterCard title="待办队列" subtitle="按提交时间排序，优先处理最早进入队列的稿件">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 sm:gap-0 sm:divide-x sm:divide-line">
            <QueueColumn
              icon={FolderOpen}
              label="歌词审核"
              total={lyricTotal}
              loading={lyricsQuery.isPending}
              error={errText(lyricsQuery)}
              empty="队列已清空"
              onViewAll={() => onGoView('content')}
            >
              {(lyricsQuery.data?.items ?? []).map((item) => (
                <QueueRow
                  key={item.id}
                  title={item.title || '未命名'}
                  tag={`#${item.id}`}
                  time={formatDateTime(item.createdAt)}
                  onOpen={() => onOpenLyric(item.id)}
                />
              ))}
            </QueueColumn>

            <QueueColumn
              icon={Search}
              label="IP 显示"
              total={ipTotal}
              loading={searchIpQuery.isPending}
              error={errText(searchIpQuery)}
              empty="队列已清空"
              onViewAll={() => onGoView('search-ip')}
            >
              {(searchIpQuery.data?.items ?? []).map((item) => (
                <QueueRow
                  key={item.id}
                  title={item.title || '未命名'}
                  tag={`#${item.id}`}
                  time={formatDateTime(item.createdAt)}
                  onOpen={() => onOpenIp(item.id)}
                />
              ))}
            </QueueColumn>

            <QueueColumn
              icon={Package}
              label="插件审核"
              total={pluginTotal}
              loading={pluginQuery.isPending}
              error={errText(pluginQuery)}
              empty="队列已清空"
              onViewAll={() => onGoView('plugins')}
            >
              {(pluginQuery.data?.items ?? []).map((item) => (
                <QueueRow
                  key={item.version.id}
                  title={item.pluginName}
                  tag={`v${item.version.version}`}
                  time={formatDateTime(item.version.submittedAt)}
                  onOpen={() => onOpenPlugin(item.pluginKey)}
                />
              ))}
            </QueueColumn>
          </div>
        </CenterCard>

        <CenterCard
          title="近 30 天处理榜"
          subtitle={monthRankQuery.data ? `团队共 ${monthRankQuery.data.total} 篇` : undefined}
        >
          {monthRankQuery.isLoading ? (
            <CenterCardSkeleton rows={5} />
          ) : monthRankQuery.isError ? (
            <CenterError>处理榜加载失败</CenterError>
          ) : !monthRankQuery.data?.items.length ? (
            <CenterEmpty>近 30 天还没有处理记录</CenterEmpty>
          ) : (
            <RankList items={monthRankQuery.data.items} />
          )}
        </CenterCard>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <CenterCard
          title="审核处理趋势"
          subtitle={
            trendQuery.data
              ? `近 ${days} 天共处理 ${trendQuery.data.totalHandled} 篇`
              : `近 ${days} 天 · 按稿件类型堆叠`
          }
        >
          {trendQuery.isLoading ? (
            <CenterCardSkeleton rows={4} />
          ) : trendQuery.isError ? (
            <CenterError>趋势加载失败</CenterError>
          ) : (
            <ReviewerTrendChart points={trendQuery.data?.points ?? []} />
          )}
        </CenterCard>

        <CenterCard title="歌词质量" subtitle="近 30 天">
          {qualityQuery.isLoading ? (
            <CenterCardSkeleton rows={4} />
          ) : qualityQuery.isError ? (
            <CenterError>质量指标加载失败</CenterError>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center gap-4">
                <QualityRing ratio={quality?.passRate ?? 0} />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">通过率</p>
                  <p className="mt-1 text-xs text-ink-3">
                    已处理 {quality?.handled ?? 0} 篇<span className="mx-1 text-line">·</span>
                    一次通过 {formatPercent(quality?.firstPassRate ?? 0)}
                  </p>
                </div>
              </div>
              <dl className="space-y-2 border-t border-line pt-3">
                {[
                  { label: '通过', value: quality?.approved ?? 0, tone: 'bg-success' },
                  { label: '需修改', value: quality?.needRevision ?? 0, tone: 'bg-warning' },
                  { label: '驳回', value: quality?.rejected ?? 0, tone: 'bg-error' },
                  { label: '缺音频', value: quality?.missingAudio ?? 0, tone: 'bg-ink-3/40' },
                ].map((row) => {
                  const total = quality?.handled ?? 0;
                  const pct = total > 0 ? (row.value / total) * 100 : 0;
                  return (
                    <div key={row.label} className="flex items-center gap-2">
                      <span className="w-12 shrink-0 text-xs text-ink-3">{row.label}</span>
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
                        <div
                          className={cn('h-full rounded-full', row.tone)}
                          style={{ width: `${Math.max(pct > 0 ? 3 : 0, pct)}%` }}
                        />
                      </div>
                      <span className="w-10 shrink-0 text-right text-xs tabular-nums text-ink-2">
                        {row.value}
                      </span>
                    </div>
                  );
                })}
              </dl>
            </div>
          )}
        </CenterCard>
      </div>
    </div>
  );
}
