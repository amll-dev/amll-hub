import { useMemo } from 'react';
import { Check, FileText, Link2, Pencil, X, XCircle } from 'lucide-react';
import { ActivityTimelineItem } from '@/components/submission/ActivityTimelineItem';
import { CommentItem } from '@/components/submission/CommentItem';
import type { ActivityEntry } from '@/components/submission/shared';
import type { CommentBase, TimelineEvent } from '@/lib/types';

/** 评论区展示所需的通用评论字段（请愿 / 占位评论结构一致） */
export interface FeedComment {
  id: number;
  userName: string;
  displayName: string;
  avatar: string;
  content: string;
  createdAt: string;
}

/** 时间线事件类型 → 图标 */
const iconByType: Record<string, typeof FileText> = {
  created: FileText,
  edited: Pencil,
  linked: Link2,
  approved: Check,
  completed: Check,
  rejected: X,
  need_revision: Pencil,
  closed: XCircle,
};

type FeedEntry =
  | { kind: 'activity'; at: string; activity: ActivityEntry }
  | { kind: 'comment'; at: string; comment: CommentBase };

/**
 * 活动时间线 + 评论合并列表。
 * 与歌词详情页的「活动与评论」一致：按时间正序交错展示。
 */
export function ActivityCommentFeed({
  events,
  comments,
}: {
  events?: TimelineEvent[];
  comments: FeedComment[];
}) {
  const entries = useMemo<FeedEntry[]>(() => {
    const list: FeedEntry[] = [
      ...(events ?? []).map((event, index) => ({
        kind: 'activity' as const,
        at: event.at,
        activity: {
          id: `${event.type}-${event.at}-${index}`,
          timestamp: event.at,
          label: event.description ? `${event.title} · ${event.description}` : event.title,
          icon: iconByType[event.type] ?? FileText,
          actor: event.actor
            ? {
                username: event.actor.username,
                displayName: event.actor.displayName || event.actor.username,
                avatar: event.actor.avatar,
              }
            : undefined,
        },
      })),
      ...comments.map((comment) => ({
        kind: 'comment' as const,
        at: comment.createdAt,
        comment: {
          id: comment.id,
          author: {
            username: comment.userName,
            displayName: comment.displayName || comment.userName,
            avatar: comment.avatar,
          },
          content: comment.content,
          createdAt: comment.createdAt,
        },
      })),
    ];
    return list.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  }, [events, comments]);

  if (entries.length === 0) {
    return <p className="py-4 text-center text-sm text-ink-3">暂无活动和评论，来说点什么吧</p>;
  }

  return (
    <ul>
      {entries.map((entry, index) =>
        entry.kind === 'comment' ? (
          <CommentItem
            key={`c-${entry.comment.id}`}
            c={entry.comment}
            isLast={index === entries.length - 1}
          />
        ) : (
          <ActivityTimelineItem
            key={`a-${entry.activity.id}`}
            entry={entry.activity}
            isLast={index === entries.length - 1}
          />
        )
      )}
    </ul>
  );
}
