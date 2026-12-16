import { Link } from 'react-router-dom';
import { useAtomValue } from 'jotai';
import { motion } from 'framer-motion';
import { FileText, Heart, ListMusic, ScrollText, SearchX, type LucideIcon } from 'lucide-react';
import { userAtom } from '@/atoms/auth';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { UserAvatar } from '@/components/submission/UserAvatar';
import { UserDisplayName } from '@/components/submission/UserDisplayName';
import { statusMeta } from '@/components/submission/status';
import { listItem } from '@/lib/motion';
import { formatCount, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { UserProfile } from '@/lib/auth';
import type { CommunityHit } from '@/lib/types';

const KIND_META: Record<CommunityHit['kind'], { label: string; icon: LucideIcon }> = {
  submission: { label: '投稿', icon: FileText },
  placeholder: { label: '歌词占位', icon: ListMusic },
  request: { label: '歌词请愿', icon: ScrollText },
};

const badgeSurface = 'bg-surface-2 text-ink-2';

/** 命中行的状态徽章：三类内容各有自己的状态口径 */
function statusBadge(hit: CommunityHit): { label: string; className: string } {
  if (hit.kind === 'submission') {
    return statusMeta[hit.status] ?? { label: hit.status, className: badgeSurface };
  }
  if (hit.kind === 'placeholder') {
    if (hit.status === 'open')
      return {
        label: '进行中',
        className: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
      };
    if (hit.closeReason === 'auto')
      return { label: '已完成', className: 'bg-green-100 text-green-700' };
    return { label: '已关闭', className: badgeSurface };
  }
  return hit.status === 'completed'
    ? { label: '已完成', className: 'bg-green-100 text-green-700' }
    : {
        label: '待处理',
        className: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
      };
}

/**
 * 命中可跳转的目标：
 * - 占位 / 请愿详情公开；
 * - 投稿详情仅投稿者与审核员可见，其余人只展示元数据（与公开主页口径一致）。
 */
function hitHref(hit: CommunityHit, user: UserProfile | null): string | undefined {
  if (hit.kind === 'placeholder') return `/creator/placeholders/${hit.id}`;
  if (hit.kind === 'request') return `/creator/requests/${hit.id}`;
  if (!user) return undefined;
  if (user.name === hit.ownerName) return `/creator/lyrics/detail?id=${hit.id}`;
  if (user.isReviewer || user.isAdmin) return `/review/detail?id=${hit.id}`;
  return undefined;
}

function CommunityHitCard({ hit, user }: { hit: CommunityHit; user: UserProfile | null }) {
  const kind = KIND_META[hit.kind];
  const KindIcon = kind.icon;
  const status = statusBadge(hit);
  const href = hitHref(hit, user);
  const ownerName = hit.ownerDisplayName || hit.ownerName || '未知用户';

  const body = (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex shrink-0 items-center gap-1 rounded border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink-3">
          <KindIcon className="h-3 w-3" />
          {kind.label}
        </span>
        <span
          className={cn(
            'break-words font-semibold text-foreground',
            href && 'group-hover:text-primary'
          )}
        >
          {hit.title || '未命名'}
        </span>
        <Badge variant="outline" className={cn('border-transparent', status.className)}>
          {status.label}
        </Badge>
      </div>

      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-2">
        {(hit.artist || hit.album) && (
          <span className="break-words">
            {hit.artist}
            {hit.album ? ` · ${hit.album}` : ''}
          </span>
        )}
        {hit.kind === 'placeholder' && (
          <span className="text-xs text-ink-3">
            {hit.doneCount} / {hit.itemCount} 首已完成
          </span>
        )}
        {hit.kind === 'request' && (
          <span className="inline-flex items-center gap-1 text-xs text-ink-3">
            <Heart className="h-3 w-3" />
            {formatCount(hit.supportCount)} 人支持
          </span>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-3">
        <UserAvatar avatar={hit.ownerAvatar} name={ownerName} size={18} username={hit.ownerName} />
        <span className="min-w-0 truncate">
          <UserDisplayName displayName={hit.ownerDisplayName} username={hit.ownerName} />
        </span>
        <span>· {formatRelativeTime(hit.createdAt)}</span>
        <span>· #{hit.id}</span>
        {hit.kind === 'submission' && !href && (
          <span className="text-[11px] text-ink-3">详情仅投稿者与审核员可见</span>
        )}
      </div>
    </div>
  );

  const base = 'flex items-start gap-3 rounded-lg border border-line bg-card p-4 transition-colors';
  if (href) {
    return (
      <Link to={href} className={cn(base, 'group hover:border-primary/40 hover:bg-surface-2/50')}>
        {body}
      </Link>
    );
  }
  return <div className={base}>{body}</div>;
}

/** 「社区」Tab 的结果列表（投稿 / 歌词占位 / 歌词请愿混排） */
export function CommunitySearchList({
  hits,
  loading,
  error,
}: {
  hits: CommunityHit[];
  loading: boolean;
  error: string | null;
}) {
  const user = useAtomValue(userAtom);

  if (loading && hits.length === 0) return <ListSkeleton rows={5} />;

  if (error) {
    return <p className="py-12 text-center text-sm text-error">{error}</p>;
  }

  if (hits.length === 0) {
    return (
      <EmptyState
        icon={SearchX}
        title="未找到相关的投稿、歌词占位或歌词请愿"
        description="试试歌曲名、歌手名或用户名的片段"
      />
    );
  }

  return (
    <ul className="space-y-2">
      {hits.map((hit) => (
        <motion.li key={`${hit.kind}-${hit.id}`} variants={listItem}>
          <CommunityHitCard hit={hit} user={user} />
        </motion.li>
      ))}
    </ul>
  );
}
