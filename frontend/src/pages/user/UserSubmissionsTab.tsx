import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { formatDateTime } from '@/lib/format';
import { useSentinel } from '@/hooks/useSentinel';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { statusMeta } from '@/components/submission/status';
import { SubmissionSectionHeader } from '@/components/user/SubmissionSectionHeader';
import { cn } from '@/lib/utils';
import type {
  PublicFeedItem,
  PublicFeedList,
  PublicHighlightType,
  UserSubmissionSort,
} from '@/lib/types';

const PAGE_SIZE = 20;

/** 投稿类型筛选（空值 = 全部类型） */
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

/** 主页 Tab：全部投稿类型的统一列表 */
export function UserSubmissionsTab({ name, isSelf }: { name: string; isSelf: boolean }) {
  const [type, setType] = useState('');
  const [language, setLanguage] = useState('');
  const [sort, setSort] = useState<UserSubmissionSort>('newest');

  // 语言筛选只对歌词投稿有意义，其它类型后端也不认这个参数
  const lyricOnly = type === 'lyric';
  const effectiveLanguage = lyricOnly ? language : '';

  const listQuery = useInfiniteQuery({
    queryKey: queryKeys.userFeed(name, {
      type,
      language: effectiveLanguage,
      sort,
      limit: PAGE_SIZE,
    }),
    queryFn: ({ pageParam }) =>
      api.getUserFeed(name, {
        type: type || undefined,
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
  });

  const items = useMemo(
    () => listQuery.data?.pages.flatMap((p) => p.items ?? []) ?? [],
    [listQuery.data]
  );
  const total = listQuery.data?.pages[0]?.total ?? 0;
  const errorMsg =
    listQuery.error instanceof Error ? listQuery.error.message : listQuery.error ? '加载失败' : '';

  const loadMore = () => {
    if (listQuery.hasNextPage && !listQuery.isFetchingNextPage) {
      void listQuery.fetchNextPage();
    }
  };
  const sentinelRef = useSentinel(loadMore, listQuery.hasNextPage === true && !errorMsg);

  return (
    <div className="space-y-4">
      <SubmissionSectionHeader total={total} sort={sort} onSortChange={setSort} />

      {/* 投稿类型：歌词 / 每日推荐 / 搜索IP / 请愿 / 占位 / 插件 */}
      <ChipRow
        options={TYPE_OPTIONS}
        value={type}
        onChange={(v) => {
          setType(v);
          setLanguage('');
        }}
      />

      {lyricOnly && (
        <ChipRow options={LANG_OPTIONS} value={language} onChange={setLanguage} size="sm" />
      )}

      {listQuery.isPending ? (
        <ListSkeleton rows={6} />
      ) : errorMsg ? (
        <p className="rounded-lg border border-line bg-card px-4 py-8 text-center text-sm text-error">
          {errorMsg}
        </p>
      ) : items.length === 0 ? (
        <EmptyState
          icon={FileText}
          title={isSelf ? '还没有投稿' : '暂无公开投稿'}
          description={
            isSelf
              ? '换个筛选条件试试，或去创作中心新建投稿'
              : type
                ? '该用户还没有此类公开投稿'
                : '该用户还没有已通过审核的投稿'
          }
        />
      ) : (
        <>
          <ul className="space-y-2">
            {items.map((item) => (
              <FeedRow
                key={`${item.type}-${item.id}`}
                item={item}
                href={feedHref(item, isSelf)}
                showStatus={isSelf && item.type === 'lyric'}
              />
            ))}
          </ul>

          {(listQuery.hasNextPage || listQuery.isFetchingNextPage) && (
            <div ref={sentinelRef} className="pt-2 text-center">
              <button
                type="button"
                onClick={loadMore}
                disabled={!listQuery.hasNextPage || listQuery.isFetchingNextPage}
                className="inline-flex h-9 items-center justify-center rounded-md border border-input bg-card px-5 text-sm text-ink-2 transition-colors hover:border-primary hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
              >
                {listQuery.isFetchingNextPage ? '加载中…' : '加载更多'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

const feedRowClass =
  'flex w-full items-center justify-between gap-3 rounded-md border border-line bg-background px-4 py-3 text-left transition-colors';

/** 统一投稿行：类型徽标 + 标题 + 日期 / 副标题 / 状态 */
function FeedRow({
  item,
  href,
  showStatus,
}: {
  item: PublicFeedItem;
  href?: string;
  showStatus: boolean;
}) {
  const typeMeta = TYPE_META[item.type];
  const status = statusMeta[item.status];

  const content = (
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-2">
        <Badge
          variant="outline"
          className={cn(
            'shrink-0 rounded-full border-transparent px-2 py-0.5 text-xs font-medium',
            typeMeta?.className
          )}
        >
          {typeMeta?.label ?? item.type}
        </Badge>
        <span className="truncate font-medium text-foreground">{item.title || '未命名'}</span>
        <span className="shrink-0 text-xs text-ink-3">#{item.id}</span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-3">
        <span>{formatDateTime(item.createdAt)}</span>
        {item.subtitle && (
          <>
            <span className="text-line">|</span>
            <span className="min-w-0 truncate">{item.subtitle}</span>
          </>
        )}
        {showStatus && item.status && (
          <>
            <span className="text-line">|</span>
            <Badge
              variant="outline"
              className={cn(
                'inline-flex shrink-0 items-center rounded-full border-transparent px-2 py-0.5 text-xs font-medium',
                status?.className ?? 'bg-surface-2 text-ink-2'
              )}
            >
              {status?.label ?? item.status}
            </Badge>
          </>
        )}
      </div>
    </div>
  );

  return (
    <li>
      {href ? (
        <Link to={href} className={cn(feedRowClass, 'hover:bg-surface-2')}>
          {content}
        </Link>
      ) : (
        <div className={feedRowClass}>{content}</div>
      )}
    </li>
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
