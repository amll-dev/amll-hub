import { useMemo, type ComponentType } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, FileText, ListMusic, Package, ScrollText, Search } from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { formatDate } from '@/lib/format';
import { useSearchIpMatch } from '@/hooks/useSearchIpMatch';
import { useLyricPlayCounts } from '@/hooks/useLyricPlayCounts';
import { EmptyState } from '@/components/ui/EmptyState';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { LyricResultCard } from '@/components/search/LyricResultCard';
import { cn } from '@/lib/utils';
import type {
  PublicHighlightGroup,
  PublicHighlightItem,
  PublicHighlightType,
  SearchHit,
} from '@/lib/types';

/** 各投稿类型的标题与图标（后端只返回有内容的类型） */
const TYPE_META: Record<
  PublicHighlightType,
  { label: string; icon: ComponentType<{ className?: string }> }
> = {
  lyric: { label: '歌词投稿', icon: FileText },
  daily: { label: '每日推荐', icon: CalendarDays },
  search_ip: { label: '搜索IP显示投稿', icon: Search },
  request: { label: '歌词请愿', icon: ScrollText },
  placeholder: { label: '歌词占位', icon: ListMusic },
  plugin: { label: '插件投稿', icon: Package },
};

/** 每类投稿在主页最多展示的条数 */
const PREVIEW_LIMIT = 5;

function parseTime(input?: string | null): number {
  if (!input) return 0;
  const t = Date.parse(input);
  return Number.isNaN(t) ? 0 : t;
}

/** 站点歌词投稿 → 搜索富卡片数据结构 */
function highlightItemToHit(item: PublicHighlightItem): SearchHit {
  const fallbackParts = item.subtitle ? item.subtitle.split(' · ') : [];
  const artists =
    item.artists && item.artists.length > 0
      ? item.artists
      : fallbackParts[0]
        ? [fallbackParts[0]]
        : [];
  const albums =
    item.albums && item.albums.length > 0 ? item.albums : fallbackParts.slice(1).filter(Boolean);

  return {
    id: `submission_${item.id}`,
    musicNames: item.musicNames?.length ? item.musicNames : [item.title || '未知歌曲'],
    artists,
    albums,
    platformIds: item.platformIds ?? {},
    rawLyricFile: item.rawLyricFile ?? '',
    wordCount: item.wordCount ?? 0,
    lineCount: item.lineCount ?? 0,
    commitTimestamp: item.commitTimestamp ?? null,
    ttmlAuthorGithub: item.ttmlAuthorGithub,
    ttmlAuthorGithubLogin: item.ttmlAuthorGithubLogin,
    ttmlAuthorUsername: item.ttmlAuthorUsername,
  };
}

/** 主页 Tab：各类投稿按类型分行展示（仅已通过内容） */
export function UserOverviewTab({
  name,
  isSelf,
  githubLogin,
}: {
  name: string;
  isSelf: boolean;
  githubLogin?: string;
}) {
  const highlightsQuery = useQuery({
    queryKey: queryKeys.userHighlights(name),
    queryFn: () => api.getUserHighlights(name),
    staleTime: 60_000,
  });

  const githubQuery = useQuery({
    queryKey: queryKeys.userGithubLyrics(name, { limit: PREVIEW_LIMIT }),
    queryFn: () => api.getUserGithubLyrics(name, { limit: PREVIEW_LIMIT }),
    enabled: !!githubLogin,
    staleTime: 60_000,
    retry: false,
  });

  const githubItems = useMemo(() => githubQuery.data?.items ?? [], [githubQuery.data]);
  const githubTotal = githubQuery.data?.total ?? 0;

  const groups = highlightsQuery.data?.groups ?? [];
  const lyricGroup = groups.find((g) => g.type === 'lyric');
  const otherGroups = groups.filter((g) => g.type !== 'lyric');

  // 网站歌词投稿与 GitHub 歌词合并到同一列表，按时间倒序，最多展示 PREVIEW_LIMIT 条
  const mergedLyricEntries = useMemo(() => {
    const siteEntries = (lyricGroup?.items ?? []).map((item) => ({
      key: `lyric-${item.id}`,
      hit: highlightItemToHit(item),
      timestamp: parseTime(item.createdAt),
    }));
    const githubEntries = githubItems.map((hit) => ({
      key: `github-${hit.id}`,
      hit,
      timestamp: typeof hit.commitTimestamp === 'number' ? hit.commitTimestamp : 0,
    }));
    return [...siteEntries, ...githubEntries].sort((a, b) => b.timestamp - a.timestamp);
  }, [lyricGroup, githubItems]);

  const lyricPreview = useMemo(
    () => mergedLyricEntries.slice(0, PREVIEW_LIMIT),
    [mergedLyricEntries]
  );
  const lyricTotal = (lyricGroup?.total ?? 0) + githubTotal;
  const lyricArtists = useMemo(
    () => lyricPreview.flatMap((entry) => entry.hit.artists),
    [lyricPreview]
  );
  const ipMatch = useSearchIpMatch(lyricArtists);
  const playCounts = useLyricPlayCounts(lyricPreview.map((entry) => entry.hit.rawLyricFile));

  if (highlightsQuery.isPending) {
    return <ListSkeleton rows={6} />;
  }

  if (highlightsQuery.error) {
    return (
      <div>
        <p className="rounded-lg border border-line bg-card px-4 py-8 text-center text-sm text-error">
          {highlightsQuery.error instanceof Error ? highlightsQuery.error.message : '加载失败'}
        </p>
      </div>
    );
  }

  // GitHub 歌词加载中且暂时没有任何内容时先保持骨架，避免先闪一下空态
  if (
    !!githubLogin &&
    githubQuery.isPending &&
    otherGroups.length === 0 &&
    mergedLyricEntries.length === 0
  ) {
    return <ListSkeleton rows={4} />;
  }

  if (otherGroups.length === 0 && mergedLyricEntries.length === 0) {
    return (
      <div>
        <EmptyState
          icon={FileText}
          title={isSelf ? '还没有通过审核的投稿' : '暂无公开投稿'}
          description={
            isSelf ? '投稿通过审核后，会按类型展示在这里' : '该用户还没有通过审核的公开投稿'
          }
        />
      </div>
    );
  }

  // 主页内容不做 Framer Motion 入场动画：此前嵌套 variants 在部分缓存/时序下
  // 会把分组停留在 opacity: 0，表现为主页 Tab 偶发空白、切换 Tab 后才恢复。
  return (
    <div className="space-y-7">
      {lyricPreview.length > 0 && (
        <section>
          <div className="mb-2 flex items-center justify-between gap-3">
            <h2 className="flex min-w-0 items-center gap-1.5 text-base font-semibold text-foreground">
              <FileText className="h-4 w-4 shrink-0 text-ink-3" />
              <span className="truncate">歌词投稿</span>
              <span className="shrink-0 text-xs font-normal text-ink-3">· {lyricTotal}</span>
            </h2>
            <Link
              to={`/user/${encodeURIComponent(name)}?tab=submissions`}
              className="shrink-0 text-xs text-ink-3 transition-colors hover:text-primary"
            >
              查看更多 ›
            </Link>
          </div>
          <ul className="space-y-2">
            {lyricPreview.map((entry) => (
              <li key={entry.key}>
                <LyricResultCard
                  hit={entry.hit}
                  ipMatch={ipMatch}
                  playCount={
                    entry.hit.rawLyricFile ? playCounts[entry.hit.rawLyricFile] : undefined
                  }
                />
              </li>
            ))}
          </ul>
        </section>
      )}

      {otherGroups.map((group) => (
        <HighlightSection key={group.type} group={group} isSelf={isSelf} />
      ))}
    </div>
  );
}

/** 单一类型的投稿分组：标题 + 该类型的条目 */
function HighlightSection({ group, isSelf }: { group: PublicHighlightGroup; isSelf: boolean }) {
  const meta = TYPE_META[group.type];
  const Icon = meta.icon;

  return (
    <section>
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 className="flex min-w-0 items-center gap-1.5 text-base font-semibold text-foreground">
          <Icon className="h-4 w-4 shrink-0 text-ink-3" />
          <span className="truncate">{meta.label}</span>
          <span className="shrink-0 text-xs font-normal text-ink-3">· {group.total}</span>
        </h2>
      </div>

      <ul className="space-y-2">
        {group.items.map((item) => (
          <HighlightRow
            key={`${group.type}-${item.id}`}
            type={group.type}
            item={item}
            isSelf={isSelf}
          />
        ))}
      </ul>
    </section>
  );
}

/** 单条投稿行（插件可点进详情，本人歌词可点进投稿详情） */
function HighlightRow({
  type,
  item,
  isSelf,
}: {
  type: PublicHighlightType;
  item: PublicHighlightItem;
  isSelf: boolean;
}) {
  const href =
    type === 'plugin' && item.slug
      ? `/plugins/${encodeURIComponent(item.slug)}`
      : type === 'lyric' && isSelf
        ? `/creator/lyrics/detail?id=${item.id}`
        : undefined;

  const content = (
    <>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground">{item.title || '未命名'}</p>
        {item.subtitle && <p className="mt-1 truncate text-xs text-ink-3">{item.subtitle}</p>}
      </div>
      <span className="shrink-0 text-xs text-ink-3">{formatDate(item.createdAt)}</span>
    </>
  );

  const rowClass =
    'flex w-full items-center justify-between gap-3 rounded-md border border-line bg-background px-4 py-2.5 text-left transition-colors';

  return (
    <li>
      {href ? (
        <Link to={href} className={cn(rowClass, 'hover:bg-surface-2')}>
          {content}
        </Link>
      ) : (
        <div className={rowClass}>{content}</div>
      )}
    </li>
  );
}
