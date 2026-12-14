import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Package, ScrollText, Search, UsersRound } from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { formatPercent, formatRelativeTime, formatReviewLatency } from '@/lib/format';
import { useActiveRecruitment, useRecruitmentMe } from '@/hooks/useRecruitment';
import { RecruitmentProgress } from '@/components/recruitment/RecruitmentProgressCard';
import { CenterCard, CenterCardSkeleton, CenterEmpty, CenterError } from './CenterCard';
import { KpiCard } from './KpiCard';
import { CreatorTrendChart, QualityRing } from './CenterCharts';
import { langListText, statusMeta } from '@/components/submission/status';
import { cn } from '@/lib/utils';
import type { SubmitTab } from '@/atoms/creatorCenter';

/** 趋势窗口档位 */
const RANGE_OPTIONS = [
  { days: 7, label: '7 天' },
  { days: 30, label: '30 天' },
] as const;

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

/** 最近稿件的一行（比列表页更紧凑，去掉边框只留分隔） */
function RecentRow({
  id,
  title,
  language,
  languages,
  createdAt,
  status,
  onOpen,
}: {
  id: number;
  title: string;
  language: string;
  languages?: string[];
  createdAt: string;
  status: string;
  onOpen: () => void;
}) {
  const meta = statusMeta[status as keyof typeof statusMeta] ?? {
    label: status,
    className: 'bg-surface-2 text-ink-2',
  };
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-surface-2"
      >
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground">{title || '未命名'}</p>
          <p className="mt-0.5 truncate text-xs text-ink-3">
            #{id}
            <span className="mx-1 text-line">·</span>
            {langListText(languages, language)}
            <span className="mx-1 text-line">·</span>
            {formatRelativeTime(createdAt)}
          </p>
        </div>
        <span className={cn('shrink-0 rounded-md px-2 py-0.5 text-xs font-medium', meta.className)}>
          {meta.label}
        </span>
      </button>
    </li>
  );
}

/** 创作中心首页 */
export function CreatorHome({
  onOpenSubmission,
  onGoSubmitTab,
  onGoView,
  onGoPlugins,
}: {
  onOpenSubmission: (id: number) => void;
  onGoSubmitTab: (tab: SubmitTab) => void;
  onGoView: (view: 'lyrics' | 'my-requests' | 'search-ip') => void;
  onGoPlugins: () => void;
}) {
  const [days, setDays] = useState<number>(30);

  const statsQuery = useQuery({
    queryKey: queryKeys.submissionStats('creator'),
    queryFn: () => api.submissionStats('creator'),
    staleTime: 30_000,
  });
  const trendQuery = useQuery({
    queryKey: queryKeys.submissionTrend('creator', days),
    queryFn: () => api.submissionTrend({ mode: 'creator', days }),
    staleTime: 30_000,
  });
  const qualityQuery = useQuery({
    queryKey: queryKeys.submissionQuality('creator', 30),
    queryFn: () => api.submissionQuality({ mode: 'creator', days: 30 }),
    staleTime: 60_000,
  });
  const recentQuery = useQuery({
    queryKey: queryKeys.submissions({ mode: 'creator', limit: 5, page: 1 }),
    queryFn: () => api.listSubmissions({ page: 1, limit: 5 }),
    staleTime: 15_000,
  });
  const recruitmentQuery = useActiveRecruitment();
  const participationQuery = useRecruitmentMe();

  const stats = statsQuery.data;
  const quality = qualityQuery.data;
  const totalSubmitted = useMemo(() => {
    if (!stats) return null;
    return (
      stats.pending +
      stats.reviewing +
      stats.approved +
      stats.rejected +
      stats.needRevision +
      stats.missingAudio +
      stats.closed +
      stats.draft +
      stats.revised
    );
  }, [stats]);
  const inReview = stats ? stats.pending + stats.reviewing : null;

  const member = participationQuery.data?.member;
  const plan = recruitmentQuery.data?.active;

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-foreground">创作概览</h1>
          <p className="mt-1 text-xs text-ink-3">近 {days} 天数据</p>
        </div>
        <RangeSwitch days={days} onChange={setDays} />
      </header>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <KpiCard label="累计投稿" value={totalSubmitted} unit="篇" />
        <KpiCard label="待审核" value={inReview} unit="篇" />
        <KpiCard
          label="已通过"
          value={stats?.approved ?? null}
          unit="篇"
          hint={trendQuery.data ? `近 ${days} 天 +${trendQuery.data.totalApproved}` : undefined}
          hintTone="success"
        />
        <KpiCard
          label="待处理"
          // 待处理 = 需修改（等我重投）+ 待我确认（审核员改好的修订版）
          value={stats ? stats.needRevision + stats.revised : null}
          unit="篇"
        />
        <KpiCard label="草稿" value={stats?.draft ?? null} unit="篇" />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <CenterCard
          title="投稿与通过趋势"
          subtitle={`近 ${days} 天 · 按提交时间统计投稿，按出结果时间统计通过`}
        >
          {trendQuery.isLoading ? (
            <CenterCardSkeleton rows={4} />
          ) : trendQuery.isError ? (
            <CenterError>趋势加载失败</CenterError>
          ) : (
            <CreatorTrendChart points={trendQuery.data?.points ?? []} />
          )}
        </CenterCard>

        <CenterCard title="创作质量" subtitle="近 30 天">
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
                    已出结果 {quality?.handled ?? 0} 篇<span className="mx-1 text-line">·</span>
                    通过 {quality?.approved ?? 0} 篇
                  </p>
                </div>
              </div>
              <dl className="space-y-2 border-t border-line pt-3">
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-xs text-ink-3">一次通过率</dt>
                  <dd className="text-sm font-medium tabular-nums text-foreground">
                    {formatPercent(quality?.firstPassRate ?? 0)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-xs text-ink-3">平均审核时长</dt>
                  <dd className="text-sm font-medium tabular-nums text-foreground">
                    {formatReviewLatency(quality?.avgReviewMinutes)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-xs text-ink-3">需修改 / 驳回</dt>
                  <dd className="text-sm font-medium tabular-nums text-foreground">
                    {quality ? `${quality.needRevision} / ${quality.rejected}` : '—'}
                  </dd>
                </div>
              </dl>
            </div>
          )}
        </CenterCard>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <CenterCard
          title="最近稿件"
          action={
            <button
              type="button"
              onClick={() => onGoView('lyrics')}
              className="flex items-center gap-0.5 text-xs text-ink-3 transition-colors hover:text-primary"
            >
              全部稿件
              <ChevronRight className="h-3 w-3" />
            </button>
          }
        >
          {recentQuery.isLoading ? (
            <CenterCardSkeleton rows={4} />
          ) : recentQuery.isError ? (
            <CenterError>稿件加载失败</CenterError>
          ) : !recentQuery.data?.items.length ? (
            <CenterEmpty>还没有投稿，从「投稿」开始吧</CenterEmpty>
          ) : (
            <ul className="-mx-2 divide-y divide-line">
              {recentQuery.data.items.map((item) => (
                <RecentRow
                  key={item.id}
                  id={item.id}
                  title={item.title}
                  language={item.language}
                  languages={item.languages}
                  createdAt={item.createdAt}
                  status={item.status}
                  onOpen={() => onOpenSubmission(item.id)}
                />
              ))}
            </ul>
          )}
        </CenterCard>

        <div className="space-y-4">
          <CenterCard
            title="审核员招募"
            subtitle={plan ? (plan.status === 'ending' ? '快结束' : '本期进行中') : undefined}
            action={
              plan ? (
                <span className="text-xs text-ink-3">{plan.participantCount} 人参与</span>
              ) : undefined
            }
          >
            {recruitmentQuery.isLoading ? (
              <CenterCardSkeleton rows={2} />
            ) : !plan ? (
              <div className="space-y-3">
                <p className="text-xs text-ink-3">当前没有进行中的招募。</p>
                <button
                  type="button"
                  onClick={() => onGoSubmitTab('lyrics')}
                  className="flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                >
                  去投稿
                  <ChevronRight className="h-3 w-3" />
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-baseline justify-between">
                  <span className="text-xs text-ink-3">我的进度</span>
                  <span className="text-sm font-bold tabular-nums text-foreground">
                    {member
                      ? `${member.validSubmissions} / ${member.requiredSubmissions}`
                      : '未参与'}
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
                  <div
                    className="h-full rounded-full bg-primary"
                    style={{
                      width: member
                        ? `${Math.min(100, (member.validSubmissions / Math.max(1, member.requiredSubmissions)) * 100)}%`
                        : '0%',
                    }}
                  />
                </div>
                <p className="flex items-center gap-1 text-xs text-ink-3">
                  <UsersRound className="h-3 w-3" />
                  已完成 {plan.completedCount} 人
                  {plan.endedOn && (
                    <>
                      <span className="mx-1 text-line">·</span>
                      截止 {plan.endedOn}
                    </>
                  )}
                </p>
              </div>
            )}
          </CenterCard>

          <CenterCard title="我的其他投稿">
            <ul className="-mx-2 space-y-0.5">
              {[
                { label: '歌词请愿', icon: ScrollText, open: () => onGoView('my-requests') },
                { label: '搜索 IP 显示', icon: Search, open: () => onGoView('search-ip') },
                { label: '插件投稿', icon: Package, open: onGoPlugins },
              ].map((entry) => (
                <li key={entry.label}>
                  <button
                    type="button"
                    onClick={entry.open}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-ink-2 transition-colors hover:bg-surface-2 hover:text-foreground"
                  >
                    <entry.icon className="h-3.5 w-3.5 text-ink-3" />
                    <span className="flex-1 truncate">{entry.label}</span>
                    <ChevronRight className="h-3 w-3 text-ink-3" />
                  </button>
                </li>
              ))}
            </ul>
          </CenterCard>
        </div>
      </div>

      {member && plan && (
        <RecruitmentProgress participantView data={{ active: plan, members: [member] }} />
      )}
    </div>
  );
}
