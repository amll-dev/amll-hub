import { Link } from 'react-router-dom';
import { CheckCircle2, Circle, ListMusic } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { UserAvatar } from '@/components/submission/UserAvatar';
import { UserDisplayName } from '@/components/submission/UserDisplayName';
import { formatRelativeTime } from '@/lib/format';
import type { LyricPlaceholder } from '@/lib/types';
import { placeholderDisplayStatus, placeholderOwnerIdentity } from './shared';

/** 占位卡片 */
export function PlaceholderCard({
  placeholder,
  compact = false,
}: {
  placeholder: LyricPlaceholder;
  compact?: boolean;
}) {
  const meta = placeholderDisplayStatus(placeholder);
  const owner = placeholderOwnerIdentity(placeholder);
  const progress =
    placeholder.itemCount > 0
      ? Math.round((placeholder.doneCount / placeholder.itemCount) * 100)
      : 0;
  // 紧凑模式只预览前 3 个条目，并隐藏创建者页脚
  const previewItems = compact ? placeholder.items.slice(0, 3) : placeholder.items;

  return (
    <Link
      to={`/creator/placeholders/${placeholder.id}`}
      className="group block rounded-lg border border-line bg-card p-4 transition-colors hover:border-primary/40 hover:bg-surface-2/50"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-base font-semibold tracking-tight text-foreground group-hover:text-primary">
              {placeholder.title}
            </h3>
            <Badge variant={meta.variant}>{meta.label}</Badge>
          </div>
          <p className="mt-1 text-sm text-ink-3">
            {placeholder.doneCount} / {placeholder.itemCount} 首已完成
            {placeholder.status === 'open' ? ` · ${progress}%` : ''}
          </p>
        </div>
        <ListMusic className="h-5 w-5 shrink-0 text-ink-3" />
      </div>

      {previewItems.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {previewItems.map((item) => (
            <li key={item.id} className="flex min-w-0 items-center gap-2 text-sm">
              {item.completed ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-green-600" />
              ) : (
                <Circle className="h-3.5 w-3.5 shrink-0 text-ink-3" />
              )}
              <span
                className={`truncate ${item.completed ? 'text-ink-3 line-through' : 'text-ink-2'}`}
              >
                {item.songName} - {item.artist}
              </span>
            </li>
          ))}
          {placeholder.itemCount > previewItems.length && (
            <li className="pl-5 text-xs text-ink-3">
              还有 {placeholder.itemCount - previewItems.length} 首…
            </li>
          )}
        </ul>
      )}

      {!compact && (
        <div className="mt-3 flex items-center justify-between gap-3 border-t border-line pt-3">
          <div className="flex min-w-0 items-center gap-2">
            <UserAvatar
              avatar={owner.avatar}
              name={owner.name}
              size={20}
              username={placeholder.ownerName}
            />
            <span className="min-w-0 truncate text-xs text-ink-3">
              <UserDisplayName displayName={owner.name} username={placeholder.ownerName} />
            </span>
            <span className="text-xs text-ink-3">
              · {formatRelativeTime(placeholder.createdAt)}
            </span>
          </div>
          <span className="shrink-0 text-xs text-ink-3">#{placeholder.id}</span>
        </div>
      )}
    </Link>
  );
}
