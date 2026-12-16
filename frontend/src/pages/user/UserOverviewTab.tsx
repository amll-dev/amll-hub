import { useMemo, type ComponentType } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import {
  CalendarDays,
  FileText,
  Github,
  ListMusic,
  Package,
  ScrollText,
  Search,
} from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { formatDate } from '@/lib/format';
import { fadeUp, listItem, staggerContainer } from '@/lib/motion';
import { useSearchIpMatch } from '@/hooks/useSearchIpMatch';
import { EmptyState } from '@/components/ui/EmptyState';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { LyricResultCard } from '@/components/search/LyricResultCard';
import { cn } from '@/lib/utils';
import type { PublicHighlightGroup, PublicHighlightItem, PublicHighlightType } from '@/lib/types';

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

const GITHUB_PREVIEW_LIMIT = 5;

/** 主页 Tab：各类投稿按类型分行展示（仅已通过内容）+ 绑定的 GitHub 账号投稿歌词 */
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
    queryKey: queryKeys.userGithubLyrics(name, { limit: GITHUB_PREVIEW_LIMIT }),
    queryFn: () => api.getUserGithubLyrics(name, { limit: GITHUB_PREVIEW_LIMIT }),
    enabled: !!githubLogin,
    staleTime: 60_000,
    retry: false,
  });

  const githubItems = useMemo(() => githubQuery.data?.items ?? [], [githubQuery.data]);
  const githubTotal = githubQuery.data?.total ?? 0;
  const githubArtists = useMemo(() => githubItems.flatMap((hit) => hit.artists), [githubItems]);
  const ipMatch = useSearchIpMatch(githubArtists);

  if (highlightsQuery.isPending) {
    return <ListSkeleton rows={6} />;
  }

  if (highlightsQuery.error) {
    return (
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22, ease: [0.2, 0.8, 0.2, 1] }}
      >
        <p className="rounded-lg border border-line bg-card px-4 py-8 text-center text-sm text-error">
          {highlightsQuery.error instanceof Error ? highlightsQuery.error.message : '加载失败'}
        </p>
      </motion.div>
    );
  }

  const groups = highlightsQuery.data?.groups ?? [];
  const hasGithub = githubLogin !== undefined && githubLogin !== '' && githubItems.length > 0;
  if (groups.length === 0 && !hasGithub) {
    return (
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22, ease: [0.2, 0.8, 0.2, 1] }}
      >
        <EmptyState
          icon={FileText}
          title={isSelf ? '还没有通过审核的投稿' : '暂无公开投稿'}
          description={
            isSelf ? '投稿通过审核后，会按类型展示在这里' : '该用户还没有通过审核的公开投稿'
          }
        />
      </motion.div>
    );
  }

  return (
    <motion.div className="space-y-7" variants={staggerContainer} initial="hidden" animate="show">
      {groups.map((group) => (
        <HighlightSection
          key={group.type}
          group={group}
          isSelf={isSelf}
          seeAllHref={
            group.type === 'lyric' ? `/user/${encodeURIComponent(name)}?tab=submissions` : undefined
          }
        />
      ))}

      {hasGithub && (
        <motion.section variants={fadeUp}>
          <div className="mb-2 flex items-center justify-between gap-3">
            <h2 className="flex min-w-0 items-center gap-1.5 text-base font-semibold text-foreground">
              <Github className="h-4 w-4 shrink-0 text-ink-3" />
              <span className="truncate">GitHub 投稿</span>
              <span className="shrink-0 text-xs font-normal text-ink-3">· {githubTotal}</span>
            </h2>
            <Link
              to={`/user/${encodeURIComponent(name)}?tab=submissions&type=github`}
              className="shrink-0 text-xs text-ink-3 transition-colors hover:text-primary"
            >
              查看更多 ›
            </Link>
          </div>
          <motion.ul
            className="space-y-2"
            variants={staggerContainer}
            initial="hidden"
            animate="show"
          >
            {githubItems.map((hit) => (
              <motion.li key={hit.id} variants={listItem}>
                <LyricResultCard hit={hit} ipMatch={ipMatch} />
              </motion.li>
            ))}
          </motion.ul>
        </motion.section>
      )}
    </motion.div>
  );
}

/** 单一类型的投稿分组：标题 + 该类型的条目 */
function HighlightSection({
  group,
  isSelf,
  seeAllHref,
}: {
  group: PublicHighlightGroup;
  isSelf: boolean;
  seeAllHref?: string;
}) {
  const meta = TYPE_META[group.type];
  const Icon = meta.icon;

  return (
    <motion.section variants={fadeUp}>
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 className="flex min-w-0 items-center gap-1.5 text-base font-semibold text-foreground">
          <Icon className="h-4 w-4 shrink-0 text-ink-3" />
          <span className="truncate">{meta.label}</span>
          <span className="shrink-0 text-xs font-normal text-ink-3">· {group.total}</span>
        </h2>

        {seeAllHref && (
          <Link
            to={seeAllHref}
            className="shrink-0 text-xs text-ink-3 transition-colors hover:text-primary"
          >
            查看更多 ›
          </Link>
        )}
      </div>

      <motion.ul className="space-y-2" variants={staggerContainer} initial="hidden" animate="show">
        {group.items.map((item) => (
          <HighlightRow
            key={`${group.type}-${item.id}`}
            type={group.type}
            item={item}
            isSelf={isSelf}
          />
        ))}
      </motion.ul>
    </motion.section>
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
    <motion.li variants={listItem}>
      {href ? (
        <Link to={href} className={cn(rowClass, 'hover:bg-surface-2')}>
          {content}
        </Link>
      ) : (
        <div className={rowClass}>{content}</div>
      )}
    </motion.li>
  );
}
