import { useMemo, useState, type RefObject } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { motion, type Variants } from 'framer-motion';
import { Eye, FileText, Github } from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { formatDateTime } from '@/lib/format';
import { useSentinel } from '@/hooks/useSentinel';
import { useSearchIpMatch } from '@/hooks/useSearchIpMatch';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { statusMeta } from '@/components/submission/status';
import { SubmissionSectionHeader } from '@/components/user/SubmissionSectionHeader';
import { LyricResultCard } from '@/components/search/LyricResultCard';
import { cn } from '@/lib/utils';
import type {
  PublicFeedItem,
  PublicFeedList,
  PublicHighlightType,
  SearchHit,
  UserSubmissionSort,
} from '@/lib/types';

const PAGE_SIZE = 20;

/** 列表项入场：首屏按顺序轻微错峰，加载更多时新一页重新错峰 */
const feedItemVariants = (index: number): Variants => ({
  hidden: { opacity: 0, y: 12 },
  show: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.24,
      ease: [0.2, 0.8, 0.2, 1],
      delay: Math.min((index % PAGE_SIZE) * 0.04, 0.32),
    },
  },
});

/** 投稿类型筛选（空值 = 全部类型；github 为绑定的 GitHub 账号投稿歌词） */
const TYPE_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: '全部' },
  { value: 'lyric', label: '歌词投稿' },
  { value: 'daily', label: '每日推荐' },
  { value: 'search_ip', label: '搜索IP' },
  { value: 'request', label: '歌词请愿' },
  { value: 'placeholder', label: '歌词占位' },
  { value: 'plugin', label: '插件投稿' },
];

/** 列表行左侧的类型徽标 */
const TYPE_META: Record<PublicHighlightType, { label: string; className: string }> = {
  lyric: { label: '歌词', className: 'bg-primary-soft text-primary' },
  daily: {
    label: '每日推荐',
    className: 'bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300',
  },
  search_ip: {
    label: '搜索IP',
    className: 'bg-teal-100 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300',
  },
  request: {
    label: '请愿',
    className: 'bg-purple-100 text-purple-700 dark:bg-purple-500/15 dark:text-purple-300',
  },
  placeholder: {
    label: '占位',
    className: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
  },
  plugin: {
    label: '插件',
    className: 'bg-green-100 text-green-700 dark:bg-green-500/15 dark:text-green-300',
  },
};

const LANG_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: '全部语言' },
  { value: 'zh', label: '汉语' },
  { value: 'en', label: '英语' },
  { value: 'ja', label: '日语' },
  { value: 'ko', label: '韩语' },
  { value: 'others', label: '其他' },
];

/** 各类型条目的详情链接（没有公开详情页的类型不给链接） */
function feedHref(item: PublicFeedItem, isSelf: boolean): string | undefined {
  switch (item.type) {
    case 'lyric':
      return isSelf ? `/creator/lyrics/detail?id=${item.id}` : undefined;
    case 'request':
      return `/creator/requests/${item.id}`;
    case 'placeholder':
      return `/creator/placeholders/${item.id}`;
    case 'plugin':
      return item.slug ? `/plugins/${item.slug}` : undefined;
    default:
      return undefined;
  }
}

/** 歌词投稿项转为搜索卡片数据结构 */
function feedItemToHit(item: PublicFeedItem): SearchHit {
  return {
    id: `submission_${item.id}`,
    musicNames: item.musicNames?.length ? item.musicNames : [item.title || '未知歌曲'],
    artists: item.artists ?? [],
    albums: item.albums ?? [],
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

type FeedDisplayEntry =
  | { kind: 'github'; key: string; hit: SearchHit; timestamp: number }
  | { kind: 'feed'; key: string; item: PublicFeedItem; timestamp: number };

function parseTime(input?: string | null): number {
  if (!input) return 0;
  const t = Date.parse(input);
  return Number.isNaN(t) ? 0 : t;
}

function feedEntryTimestamp(item: PublicFeedItem, sort: UserSubmissionSort): number {
  return parseTime(sort === 'updated' ? (item.updatedAt ?? item.createdAt) : item.createdAt);
}

function githubEntryTimestamp(hit: SearchHit): number {
  return typeof hit.commitTimestamp === 'number' ? hit.commitTimestamp : 0;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return error ? '加载失败' : '';
}

/** 主页 Tab：全部投稿类型的统一列表 */
export function UserSubmissionsTab({
  name,
  isSelf,
  githubLogin,
}: {
  name: string;
  isSelf: boolean;
  githubLogin?: string;
}) {
  const [searchParams] = useSearchParams();
  const [type, setType] = useState(() => {
    const initial = searchParams.get('type') ?? '';
    if (initial === 'github') return 'github';
    return TYPE_OPTIONS.some((o) => o.value === initial) ? initial : '';
  });
  const [language, setLanguage] = useState('');
  const [sort, setSort] = useState<UserSubmissionSort>('newest');

  const effectiveType = type === 'github' && !githubLogin ? '' : type;
  const isGithubMode = effectiveType === 'github';
  // 「全部」包含绑定的 GitHub 账号投稿歌词
  const includesGithub = !!githubLogin && (isGithubMode || effectiveType === '');
  // 语言筛选只对歌词投稿有意义，其它类型后端也不认这个参数
  const lyricOnly = effectiveType === 'lyric' && !isGithubMode;
  const effectiveLanguage = lyricOnly ? language : '';

  const typeOptions = useMemo(
    () =>
      githubLogin ? [...TYPE_OPTIONS, { value: 'github', label: 'GitHub 歌词' }] : TYPE_OPTIONS,
    [githubLogin]
  );

  const feedQuery = useInfiniteQuery({
    queryKey: queryKeys.userFeed(name, {
      type: effectiveType,
      language: effectiveLanguage,
      sort,
      limit: PAGE_SIZE,
    }),
    queryFn: ({ pageParam }) =>
      api.getUserFeed(name, {
        type: effectiveType || undefined,
        language: effectiveLanguage || undefined,
        sort,
        page: pageParam,
        limit: PAGE_SIZE,
      }),
    initialPageParam: 1,
    getNextPageParam: (last: PublicFeedList, all) => {
      const fetched = all.reduce((n, p) => n + (p.items?.length ?? 0), 0);
      if (typeof last.total === 'number' && last.total > 0) {
        return fetched < last.total ? all.length + 1 : undefined;
      }
      return (last.items?.length ?? 0) < PAGE_SIZE ? undefined : all.length + 1;
    },
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    enabled: !isGithubMode,
  });

  const githubQuery = useInfiniteQuery({
    queryKey: queryKeys.userGithubLyrics(name, { limit: PAGE_SIZE }),
    queryFn: ({ pageParam }) =>
      api.getUserGithubLyrics(name, { page: pageParam, limit: PAGE_SIZE }),
    initialPageParam: 1,
    getNextPageParam: (last, all) => {
      const fetched = all.reduce((n, p) => n + (p.items?.length ?? 0), 0);
      return fetched < last.total ? all.length + 1 : undefined;
    },
    staleTime: 30_000,
    enabled: includesGithub,
  });

  const feedItems = useMemo(
    () => feedQuery.data?.pages.flatMap((p) => p.items ?? []) ?? [],
    [feedQuery.data]
  );
  const githubItems = useMemo(
    () => githubQuery.data?.pages.flatMap((p) => p.items ?? []) ?? [],
    [githubQuery.data]
  );

  const entries = useMemo<FeedDisplayEntry[]>(() => {
    if (isGithubMode) {
      return githubItems.map((hit) => ({
        kind: 'github',
        key: `github-${hit.id}`,
        hit,
        timestamp: githubEntryTimestamp(hit),
      }));
    }
    const feedEntries: FeedDisplayEntry[] = feedItems.map((item) => ({
      kind: 'feed',
      key: `feed-${item.type}-${item.id}`,
      item,
      timestamp: feedEntryTimestamp(item, sort),
    }));
    if (!includesGithub) return feedEntries;
    const githubEntries: FeedDisplayEntry[] = githubItems.map((hit) => ({
      kind: 'github',
      key: `github-${hit.id}`,
      hit,
      timestamp: githubEntryTimestamp(hit),
    }));
    return [...feedEntries, ...githubEntries].sort((a, b) =>
      sort === 'oldest' ? a.timestamp - b.timestamp : b.timestamp - a.timestamp
    );
  }, [isGithubMode, includesGithub, githubItems, feedItems, sort]);

  const feedTotal = feedQuery.data?.pages[0]?.total ?? 0;
  const githubTotal = githubQuery.data?.pages[0]?.total ?? 0;
  const total = isGithubMode ? githubTotal : includesGithub ? feedTotal + githubTotal : feedTotal;

  const feedActive = !isGithubMode;
  const githubActive = includesGithub;
  const isPending = (feedActive && feedQuery.isPending) || (githubActive && githubQuery.isPending);
  const errorMsg = isGithubMode
    ? errorText(githubQuery.error)
    : errorText(feedQuery.error) || (githubActive ? errorText(githubQuery.error) : '');

  const artists = useMemo(() => {
    const names: string[] = [];
    if (githubActive) {
      names.push(...githubItems.flatMap((hit) => hit.artists));
    }
    if (feedActive) {
      names.push(
        ...feedItems
          .filter((item) => item.type === 'lyric' && item.rawLyricFile)
          .flatMap((item) => item.artists ?? [])
      );
    }
    return names;
  }, [githubActive, feedActive, githubItems, feedItems]);
  const ipMatch = useSearchIpMatch(artists);

  const hasNextPage = isGithubMode
    ? githubQuery.hasNextPage === true
    : feedQuery.hasNextPage === true || (githubActive && githubQuery.hasNextPage === true);
  const fetchingMore = isGithubMode
    ? githubQuery.isFetchingNextPage
    : feedQuery.isFetchingNextPage || (githubActive && githubQuery.isFetchingNextPage);

  const loadMore = () => {
    if (isGithubMode) {
      if (githubQuery.hasNextPage && !githubQuery.isFetchingNextPage) {
        void githubQuery.fetchNextPage();
      }
      return;
    }
    if (feedQuery.hasNextPage && !feedQuery.isFetchingNextPage) {
      void feedQuery.fetchNextPage();
    }
    if (githubActive && githubQuery.hasNextPage && !githubQuery.isFetchingNextPage) {
      void githubQuery.fetchNextPage();
    }
  };
  const sentinelRef = useSentinel(loadMore, hasNextPage && !errorMsg);

  const isEmpty = entries.length === 0;

  return (
    <div className="space-y-4">
      <SubmissionSectionHeader total={total} sort={sort} onSortChange={setSort} />

      {/* 投稿类型：歌词 / 每日推荐 / 搜索IP / 请愿 / 占位 / 插件 */}
      <ChipRow
        options={typeOptions}
        value={effectiveType}
        onChange={(v) => {
          setType(v);
          setLanguage('');
        }}
      />

      {lyricOnly && (
        <ChipRow options={LANG_OPTIONS} value={language} onChange={setLanguage} size="sm" />
      )}

      {isPending ? (
        <ListSkeleton rows={6} />
      ) : errorMsg ? (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
        >
          <p className="rounded-lg border border-line bg-card px-4 py-8 text-center text-sm text-error">
            {errorMsg}
          </p>
        </motion.div>
      ) : isEmpty ? (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
        >
          <EmptyState
            icon={isGithubMode ? Github : FileText}
            title={isGithubMode ? '暂无 GitHub 投稿歌词' : isSelf ? '还没有投稿' : '暂无公开投稿'}
            description={
              isGithubMode
                ? isSelf
                  ? '绑定 GitHub 账号后，该账号投稿到歌词库的歌词会显示在这里'
                  : '该用户绑定的 GitHub 账号暂无可展示的歌词'
                : isSelf
                  ? '换个筛选条件试试，或去创作中心新建投稿'
                  : effectiveType
                    ? '该用户还没有此类公开投稿'
                    : '该用户还没有已通过审核的投稿'
            }
          />
        </motion.div>
      ) : (
        <>
          <ul className="space-y-2">
            {entries.map((entry, index) =>
              entry.kind === 'github' ? (
                <motion.li
                  key={entry.key}
                  layout="position"
                  variants={feedItemVariants(index)}
                  initial="hidden"
                  animate="show"
                >
                  <LyricResultCard
                    hit={entry.hit}
                    ipMatch={ipMatch}
                    leading={isGithubMode ? undefined : <GithubFeedLeading />}
                  />
                </motion.li>
              ) : entry.item.type === 'lyric' && entry.item.rawLyricFile ? (
                <motion.li
                  key={entry.key}
                  layout="position"
                  variants={feedItemVariants(index)}
                  initial="hidden"
                  animate="show"
                >
                  <LyricResultCard
                    hit={feedItemToHit(entry.item)}
                    ipMatch={ipMatch}
                    leading={<FeedLeading item={entry.item} showStatus={isSelf} />}
                  />
                </motion.li>
              ) : (
                <FeedItemCard
                  key={entry.key}
                  item={entry.item}
                  href={feedHref(entry.item, isSelf)}
                  showStatus={isSelf}
                  index={index}
                />
              )
            )}
          </ul>
          <LoadMore
            hasNextPage={hasNextPage}
            fetching={fetchingMore}
            onLoadMore={loadMore}
            sentinelRef={sentinelRef}
          />
        </>
      )}
    </div>
  );
}

/** 加载更多按钮 + 触底哨兵 */
function LoadMore({
  hasNextPage,
  fetching,
  onLoadMore,
  sentinelRef,
}: {
  hasNextPage: boolean;
  fetching: boolean;
  onLoadMore: () => void;
  sentinelRef: RefObject<HTMLDivElement | null>;
}) {
  if (!hasNextPage && !fetching) return null;
  return (
    <div ref={sentinelRef} className="pt-2 text-center">
      <button
        type="button"
        onClick={onLoadMore}
        disabled={!hasNextPage || fetching}
        className="inline-flex h-9 items-center justify-center rounded-md border border-input bg-card px-5 text-sm text-ink-2 transition-colors hover:border-primary hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
      >
        {fetching ? '加载中…' : '加载更多'}
      </button>
    </div>
  );
}

/** 「全部」筛选下 GitHub 投稿卡片前的类型徽章 */
function GithubFeedLeading() {
  return (
    <Badge
      variant="outline"
      className="shrink-0 rounded-full border-transparent bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-700 dark:bg-zinc-500/15 dark:text-zinc-300"
    >
      GitHub
    </Badge>
  );
}

/** 歌词投稿卡片标题前的类型 / 状态徽章 */
function FeedLeading({ item, showStatus }: { item: PublicFeedItem; showStatus: boolean }) {
  const typeMeta = TYPE_META[item.type];
  const status = statusMeta[item.status];
  return (
    <span className="inline-flex shrink-0 flex-wrap items-center gap-1">
      <Badge
        variant="outline"
        className={cn(
          'rounded-full border-transparent px-2 py-0.5 text-xs font-medium',
          typeMeta?.className
        )}
      >
        {typeMeta?.label ?? item.type}
      </Badge>
      {showStatus && item.status && status && (
        <Badge
          variant="outline"
          className={cn(
            'rounded-full border-transparent px-2 py-0.5 text-xs font-medium',
            status.className
          )}
        >
          {status.label ?? item.status}
        </Badge>
      )}
    </span>
  );
}

/** 非歌词（或尚未进入曲库的自有歌词）投稿：与搜索卡片同样的外框样式 */
function FeedItemCard({
  item,
  href,
  showStatus,
  index,
}: {
  item: PublicFeedItem;
  href?: string;
  showStatus: boolean;
  index: number;
}) {
  const typeMeta = TYPE_META[item.type];
  const status = statusMeta[item.status];
  const content = (
    <>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant="outline"
            className={cn(
              'shrink-0 rounded-full border-transparent px-2 py-0.5 text-xs font-medium',
              typeMeta?.className
            )}
          >
            {typeMeta?.label ?? item.type}
          </Badge>
          <span className="break-words font-semibold text-foreground">
            {item.title || '未命名'}
          </span>
          {showStatus && item.status && status && (
            <Badge
              variant="outline"
              className={cn(
                'shrink-0 rounded-full border-transparent px-2 py-0.5 text-xs font-medium',
                status.className
              )}
            >
              {status.label ?? item.status}
            </Badge>
          )}
        </div>
        {item.subtitle && <p className="break-words text-sm text-ink-2">{item.subtitle}</p>}
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
          <span>{formatDateTime(item.createdAt)}</span>
          <span>· #{item.id}</span>
        </div>
      </div>
      {href && <Eye className="h-4 w-4 shrink-0 text-ink-3" />}
    </>
  );

  const base =
    'flex w-full items-center justify-between gap-3 rounded-lg border border-line bg-card p-4 text-left transition-colors';
  return (
    <motion.li layout="position" variants={feedItemVariants(index)} initial="hidden" animate="show">
      {href ? (
        <Link to={href} className={cn(base, 'hover:bg-surface-2')}>
          {content}
        </Link>
      ) : (
        <div className={base}>{content}</div>
      )}
    </motion.li>
  );
}

/** 胶囊筛选条 */
function ChipRow({
  options,
  value,
  onChange,
  size = 'md',
}: {
  options: { value: string; label: string }[];
  value: string;
  onChange: (v: string) => void;
  size?: 'sm' | 'md';
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          key={o.value || '__all__'}
          type="button"
          onClick={() => onChange(o.value)}
          className={cn(
            'rounded-full transition-colors',
            size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3 py-1 text-xs',
            value === o.value
              ? 'bg-primary text-primary-foreground'
              : 'bg-surface-2 text-ink-2 hover:text-foreground'
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
