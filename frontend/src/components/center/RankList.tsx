import type { ReviewerRankItem } from '@/lib/types';
import { cn } from '@/lib/utils';
import { UserAvatar } from '@/components/submission/UserAvatar';
import { UserDisplayName } from '@/components/submission/UserDisplayName';

/** 处理榜里的小头像：由 UserAvatar 统一处理回退与身份蓝闪电 */
function RankAvatar({ item }: { item: ReviewerRankItem }) {
  return (
    <UserAvatar
      avatar={item.avatar}
      name={item.displayName || item.name}
      size={20}
      username={item.name}
    />
  );
}

/**
 * 处理榜。
 * 名次、处理量都来自后端聚合；进度条按「本人 / 第一名」归一，第一名始终满格。
 */
export function RankList({ items }: { items: ReviewerRankItem[] }) {
  const top = items.reduce((max, item) => Math.max(max, item.count), 0);

  return (
    <ul className="space-y-1">
      {items.map((item, index) => (
        <li key={item.name} className="px-2 py-1.5">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                'w-4 shrink-0 text-xs tabular-nums',
                item.isMe ? 'font-semibold text-primary' : 'text-ink-3'
              )}
            >
              {index + 1}
            </span>
            <RankAvatar item={item} />
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-xs',
                item.isMe ? 'font-medium text-primary' : 'text-foreground'
              )}
            >
              <UserDisplayName displayName={item.displayName} username={item.name} />
              {item.isMe && <span className="text-ink-3">（我）</span>}
            </span>
            <span className="shrink-0 text-xs font-medium tabular-nums text-ink-2">
              {item.count}
            </span>
          </div>
          <div className="mt-1 ml-6 h-[2px] overflow-hidden rounded-full bg-surface-2">
            <div
              className={cn('h-full rounded-full', item.isMe ? 'bg-primary' : 'bg-ink-3/30')}
              style={{ width: top > 0 ? `${Math.max(4, (item.count / top) * 100)}%` : '0%' }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
