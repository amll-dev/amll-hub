import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import {
  Bold,
  Check,
  Code,
  Eye,
  Heading,
  ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  MessageSquare,
  Music,
  Pencil,
  Quote,
  Send,
  XCircle,
} from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { useAuth } from '@/hooks/useAuth';
import { buttonTap } from '@/lib/motion';
import { hasRecruitmentTag } from '@/lib/recruitment';
import { renderMarkdown, type ActivityEntry } from '@/components/submission/shared';
import { RevisionConfirmInline } from '@/components/submission/RevisionConfirmInline';
import { ActivityTimelineItem } from '@/components/submission/ActivityTimelineItem';
import { CommentItem } from '@/components/submission/CommentItem';
import type { CommentBase, ReviewAction, SubmissionDetail } from '@/lib/types';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';

/** 审核动作 */
type PluginReviewAction = 'approve' | 'reject';
type ReviewActionKey = ReviewAction | PluginReviewAction;

interface ReviewActionMeta {
  label: string;
  color: string;
  icon: typeof Check;
}

/** 动作的通用样式与图标；插件仅在个别动作上覆盖文案 */
const ACTION_META: Record<ReviewActionKey, ReviewActionMeta> = {
  approve: {
    label: '通过',
    color: 'bg-green-600 hover:bg-green-700 text-white',
    icon: Check,
  },
  reject: {
    label: '拒绝',
    color: 'bg-red-600 hover:bg-red-700 text-white',
    icon: XCircle,
  },
  revision: {
    label: '需修改',
    color: 'bg-orange-500 hover:bg-orange-600 text-white',
    icon: Pencil,
  },
  missing_audio: {
    label: '缺音源',
    color: 'bg-orange-500 hover:bg-orange-600 text-white',
    icon: Music,
  },
};

const submissionActionKeys: ReviewAction[] = ['approve', 'revision', 'missing_audio'];
const pluginActionKeys: PluginReviewAction[] = ['approve', 'reject'];
const pluginActionLabels: Partial<Record<ReviewActionKey, string>> = { approve: '通过并上架' };

/** Markdown 工具栏按钮配置 */
const MD_TOOLS: {
  icon: typeof Bold;
  title: string;
  action: (sel: string) => { text: string; cursorOffset: number };
}[] = [
  {
    icon: Heading,
    title: '标题',
    action: (s) => ({ text: `### ${s || '标题'}`, cursorOffset: 0 }),
  },
  { icon: Bold, title: '粗体', action: (s) => ({ text: `**${s || '粗体'}**`, cursorOffset: 0 }) },
  { icon: Italic, title: '斜体', action: (s) => ({ text: `*${s || '斜体'}*`, cursorOffset: 0 }) },
  { icon: Quote, title: '引用', action: (s) => ({ text: `> ${s || '引用'}`, cursorOffset: 0 }) },
  { icon: Code, title: '代码', action: (s) => ({ text: `\`${s || '代码'}\``, cursorOffset: 0 }) },
  {
    icon: Link2,
    title: '链接',
    action: (s) => ({ text: `[${s || '链接文字'}](url)`, cursorOffset: 0 }),
  },
  {
    icon: List,
    title: '无序列表',
    action: (s) => ({ text: `- ${s || '列表项'}`, cursorOffset: 0 }),
  },
  {
    icon: ListOrdered,
    title: '有序列表',
    action: (s) => ({ text: `1. ${s || '列表项'}`, cursorOffset: 0 }),
  },
  {
    icon: ImageIcon,
    title: '图片',
    action: (s) => ({ text: `![${s || '图片描述'}](url)`, cursorOffset: 0 }),
  },
];

/** 评论目标 */
export type CommentTarget = { kind: 'submission'; id: number } | { kind: 'plugin'; key: string };

/** 合并后的时间线条目 */
type TimelineEntry =
  { kind: 'comment'; comment: CommentBase } | { kind: 'activity'; activity: ActivityEntry };

export interface CommentSectionProps {
  target: CommentTarget;
  /** 父级详情已带回的评论作为首屏数据；不传则直接请求 */
  initialComments?: CommentBase[];
  isReviewer?: boolean;
  activityEntries: ActivityEntry[];
  canReview?: boolean;
  onReviewed?: () => void;
  detail?: SubmissionDetail;
  /** 临时预览审核员修订版歌词 */
  onPreviewRevision?: () => void;
  /** 修订版歌词加载中 */
  previewRevisionLoading?: boolean;
  /** 插件审核 */
  pluginReview?: {
    versionId: number;
  };
}

/** 评论系统 */
export function CommentSection({
  target,
  initialComments,
  isReviewer = false,
  activityEntries,
  canReview = false,
  onReviewed,
  detail,
  onPreviewRevision,
  previewRevisionLoading = false,
  pluginReview,
}: CommentSectionProps) {
  const [text, setText] = useState('');
  const [reviewMsg, setReviewMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );
  const [mode, setMode] = useState<'write' | 'preview'>('write');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const queryClient = useQueryClient();
  const { user, openLogin } = useAuth();
  const isRecruitment = target.kind === 'submission' && hasRecruitmentTag(detail?.tags);

  // 评论列表
  const commentsKey =
    target.kind === 'submission'
      ? queryKeys.submissionComments(target.id)
      : queryKeys.pluginComments(target.key);
  // 插件评论接口按页返回（后端每页上限 50）。先用 20 条首屏，点「加载更多」
  // 时扩大每页条数，避免热门插件一次拉回上千条评论。
  const [pluginCommentPageSize, setPluginCommentPageSize] = useState(20);
  const commentsQueryKey =
    target.kind === 'plugin' ? ([...commentsKey, pluginCommentPageSize] as const) : commentsKey;
  const commentsQuery = useQuery({
    queryKey: commentsQueryKey,
    queryFn: async (): Promise<CommentBase[]> => {
      if (target.kind === 'submission') return api.listSubmissionComments(target.id);
      const res = await api.pluginStore.pluginComments(target.key, {
        page: 1,
        pageSize: pluginCommentPageSize,
      });
      return res.items;
    },
    initialData: initialComments,
    staleTime: 15_000,
  });
  const comments = useMemo(() => commentsQuery.data ?? [], [commentsQuery.data]);

  /**
   * 乐观插入临时评论（API 返回 void 无新建对象，真实 id/时间
   * 由 onSettled 的 invalidate 拉服务端数据覆盖）。返回插入前列表供回滚。
   */
  const optimisticInsert = (content: string): CommentBase[] => {
    void queryClient.cancelQueries({ queryKey: commentsQueryKey });
    const prev = queryClient.getQueryData<CommentBase[]>(commentsQueryKey) ?? [];
    const author = user
      ? { username: user.name, displayName: user.displayName, avatar: user.avatar }
      : { username: '', displayName: '我', avatar: '' };
    // 临时评论只需展示字段，服务端返回后再补齐 submissionId / pluginKey
    const optimistic: CommentBase = {
      id: -Date.now(), // 负数临时 id，避免与服务端 id 撞 key
      author,
      content,
      createdAt: new Date().toISOString(),
    };
    queryClient.setQueryData<CommentBase[]>(commentsQueryKey, [...prev, optimistic]);
    return prev;
  };

  /** 失败回滚：恢复列表与输入框内容 */
  const rollback = (prevComments: CommentBase[], content: string) => {
    queryClient.setQueryData(commentsQueryKey, prevComments);
    setText(content);
    setMode('write');
  };

  const postMutation = useMutation({
    mutationFn: (content: string) =>
      target.kind === 'submission'
        ? api.addSubmissionComment(target.id, content)
        : api.pluginStore.addPluginComment(target.key, content),
    onMutate: (content) => {
      const prevComments = optimisticInsert(content);
      // 乐观清空输入，失败时在 onError 恢复
      setText('');
      setMode('write');
      return { prevComments, content };
    },
    onError: (_e, _content, ctx) => {
      if (ctx) rollback(ctx.prevComments, ctx.content);
      setReviewMsg({ type: 'error', text: '评论发送失败，请重试' });
    },
    // 成功与失败都拉服务端数据：替换临时 id、修正精确时间
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: commentsKey });
    },
  });

  const reviewMutation = useMutation({
    // 有评论内容时先发评论再执行审核
    mutationFn: async ({
      action,
      content,
    }: {
      action: ReviewAction | PluginReviewAction;
      content: string;
    }) => {
      if (target.kind === 'plugin') {
        if (!pluginReview) return content;
        if (content) {
          await api.pluginStore.addPluginComment(target.key, content);
        }
        await api.pluginStore.decideReview(
          pluginReview.versionId,
          action === 'reject' ? 'reject' : 'approve',
          content
        );
        return content;
      }
      if (content) {
        await api.addSubmissionComment(target.id, content);
      }
      await api.reviewSubmission(target.id, action as ReviewAction, content);
      return content;
    },
    onMutate: ({ content }) => {
      setReviewMsg(null);
      if (content) {
        const prevComments = optimisticInsert(content);
        setText('');
        setMode('write');
        return { prevComments, content };
      }
      return undefined;
    },
    onSuccess: (content, vars) => {
      if (content) void queryClient.invalidateQueries({ queryKey: commentsKey });
      setReviewMsg({
        type: 'success',
        text:
          target.kind === 'plugin'
            ? vars.action === 'reject'
              ? '已拒绝'
              : '已通过并上架'
            : '审核完成',
      });
      onReviewed?.();
      if (isRecruitment)
        void queryClient.invalidateQueries({ queryKey: queryKeys.recruitmentRoot });
    },
    onError: (err, _action, ctx) => {
      // 评论可能已成功而审核失败：回滚临时项后 invalidate 拉回真实列表
      if (ctx) rollback(ctx.prevComments, ctx.content);
      setReviewMsg({ type: 'error', text: err instanceof Error ? err.message : '审核失败' });
      void queryClient.invalidateQueries({ queryKey: commentsKey });
    },
  });

  const posting = postMutation.isPending;
  const reviewing = reviewMutation.isPending;

  const previewHtml = useMemo(() => renderMarkdown(text), [text]);

  const hasPendingRevision = Boolean(detail?.hasRevision);
  const isSubmitter =
    (detail?.submitter ?? '').trim().toLowerCase() === (user?.name ?? '').trim().toLowerCase();

  // 合并活动事件与评论，按时间升序排列
  const timeline: TimelineEntry[] = useMemo(() => {
    const entries: TimelineEntry[] = [
      ...activityEntries.map((a) => ({ kind: 'activity' as const, activity: a })),
      ...comments.map((c) => ({ kind: 'comment' as const, comment: c })),
    ];
    return entries.sort((a, b) => {
      const ta = a.kind === 'comment' ? a.comment.createdAt : a.activity.timestamp;
      const tb = b.kind === 'comment' ? b.comment.createdAt : b.activity.timestamp;
      return new Date(ta).getTime() - new Date(tb).getTime();
    });
  }, [activityEntries, comments]);

  // 审核快捷模板
  const templates: { label: string; value: string }[] | null = isReviewer
    ? [
        {
          label: isRecruitment ? '接受模板' : '通过模板',
          value: isRecruitment
            ? '已接受本次投稿，系统将在满足招募审核条件后自动通过。'
            : '恭喜你，人工审核通过，你的贡献将会被更多人看到。感谢你对本项目的支持。欢迎下次投稿！',
        },
        {
          label: '需修改模板',
          value:
            '感谢你的慷慨贡献，但是很遗憾，本次人工审核你没有成功通过。建议参考以下修改意见进行修改，然后进行更新，我们期待并欢迎你的更新！以下是修改意见： ',
        },
      ]
    : null;

  /** 评论 */
  const post = () => {
    const content = text.trim();
    if (!content) return;
    postMutation.mutate(content);
  };

  /** 审核 */
  const doReview = (actionKey: ReviewAction | PluginReviewAction) => {
    const content = text.trim();
    // 需修改必须输入理由
    if (actionKey === 'revision' && !content) {
      setReviewMsg({ type: 'error', text: '选择「需修改」时必须输入理由' });
      return;
    }
    reviewMutation.mutate({ action: actionKey, content });
  };

  /** 在光标处插入 Markdown 标记 */
  const insertMd = (action: (sel: string) => { text: string; cursorOffset: number }) => {
    const ta = textareaRef.current;
    if (!ta) return;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const selected = text.substring(start, end);
    const { text: insertText } = action(selected);
    const newText = text.substring(0, start) + insertText + text.substring(end);
    setText(newText);
    requestAnimationFrame(() => {
      ta.focus();
      const cursorPos = start + insertText.length;
      ta.setSelectionRange(cursorPos, cursorPos);
    });
  };

  return (
    <div className="rounded-lg border border-line bg-card p-5">
      <h3 className="mb-4 flex items-center gap-2 text-sm font-semibold text-foreground">
        <MessageSquare className="h-4 w-4 text-primary" />
        活动与评论 ({timeline.length})
      </h3>

      {/* 活动与评论合并时间线 */}
      <ul className="mb-4">
        {hasPendingRevision && detail && (
          <RevisionConfirmInline
            detail={detail}
            isSubmitter={isSubmitter}
            onPreviewRevision={onPreviewRevision}
            previewRevisionLoading={previewRevisionLoading}
            onDone={() => {
              void queryClient.invalidateQueries({ queryKey: queryKeys.submission(detail.id) });
              onReviewed?.();
            }}
          />
        )}

        {timeline.length === 0 ? (
          <li className="py-4 text-center text-sm text-ink-3">暂无活动记录</li>
        ) : (
          timeline.map((entry, i) =>
            entry.kind === 'comment' ? (
              <CommentItem
                key={`c-${entry.comment.id}`}
                c={entry.comment}
                isLast={i === timeline.length - 1}
              />
            ) : (
              <ActivityTimelineItem
                key={`a-${entry.activity.id}`}
                entry={entry.activity}
                isLast={i === timeline.length - 1}
              />
            )
          )
        )}
      </ul>

      {/* 插件评论按页拉取，返回满一页才认为可能还有更多 */}
      {target.kind === 'plugin' &&
        comments.length >= pluginCommentPageSize &&
        pluginCommentPageSize < 50 && (
          <button
            type="button"
            onClick={() => setPluginCommentPageSize((size) => Math.min(50, size + 20))}
            className="mb-3 w-full rounded-md border border-line py-1.5 text-xs text-ink-2 transition-colors hover:bg-surface-2 hover:text-foreground"
          >
            加载更多评论
          </button>
        )}

      {/* 未登录：仅浏览评论，登录后可发言 */}
      {!user && (
        <div className="rounded-md border border-dashed border-line bg-surface-2 px-4 py-6 text-center">
          <p className="text-sm text-ink-3">登录后即可参与评论</p>
          <Button className="mt-3" size="sm" onClick={() => openLogin()}>
            去登录
          </Button>
        </div>
      )}

      {user && (
        <>
          {/* 快捷模板 */}
          {templates && (
            <div className="mb-2 flex flex-wrap gap-2">
              {templates.map((t) => (
                <button
                  key={t.label}
                  type="button"
                  onClick={() => {
                    setText(t.value);
                    setMode('write');
                  }}
                  className="rounded bg-surface-2 px-2 py-1 text-xs text-ink-2 hover:text-foreground"
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}

          {/* 编写/预览切换 + Markdown 工具栏 */}
          <div className="rounded-md border border-input bg-surface-2">
            {/* 标签栏 */}
            <div className="flex items-center justify-between border-b border-line px-3 py-2">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setMode('write')}
                  className={`flex items-center gap-1 px-2 py-0.5 text-sm transition-colors ${
                    mode === 'write'
                      ? 'border-b-2 border-primary font-medium text-foreground'
                      : 'text-ink-3 hover:text-foreground'
                  }`}
                >
                  <Pencil className="h-3.5 w-3.5" />
                  编写
                </button>
                <button
                  type="button"
                  onClick={() => setMode('preview')}
                  className={`flex items-center gap-1 px-2 py-0.5 text-sm transition-colors ${
                    mode === 'preview'
                      ? 'border-b-2 border-primary font-medium text-foreground'
                      : 'text-ink-3 hover:text-foreground'
                  }`}
                >
                  <Eye className="h-3.5 w-3.5" />
                  预览
                </button>
              </div>
              {/* Markdown 工具栏 */}
              {mode === 'write' && (
                <div className="flex items-center gap-1">
                  {MD_TOOLS.map((tool) => (
                    <button
                      key={tool.title}
                      type="button"
                      title={tool.title}
                      onClick={() => insertMd(tool.action)}
                      className="rounded p-1 text-ink-3 transition-colors hover:bg-surface-2 hover:text-foreground"
                    >
                      <tool.icon className="h-3.5 w-3.5" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 编写区 */}
            {mode === 'write' ? (
              <Textarea
                ref={textareaRef}
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={4}
                placeholder="在此添加您的评论...（支持 Markdown 格式）"
                className="w-full resize-y rounded-none border-0 bg-transparent px-4 py-3 shadow-none focus-visible:ring-0"
              />
            ) : (
              <div
                className="comment-markdown min-h-[100px] px-4 py-3 text-sm leading-relaxed text-foreground"
                dangerouslySetInnerHTML={{
                  __html: previewHtml || "<p class='text-ink-3'>没有内容可预览</p>",
                }}
              />
            )}
          </div>

          {/* 操作按钮 */}
          <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
            {(pluginReview || canReview) &&
              (pluginReview ? pluginActionKeys : submissionActionKeys).map((key) => {
                const meta =
                  isRecruitment && key === 'approve'
                    ? {
                        ...ACTION_META[key],
                        label: '接受',
                        color:
                          'bg-blue-600 hover:bg-blue-700 text-white dark:bg-blue-500 dark:hover:bg-blue-400',
                      }
                    : ACTION_META[key];
                const Icon = meta.icon;
                const label = pluginReview ? (pluginActionLabels[key] ?? meta.label) : meta.label;
                // 招募稿只接受待审核 / 审核中的新稿；需修改、缺音频等状态下后端会 400，
                // 这里提前置灰，避免审核员点下去才发现规则不同。
                const recruitmentBlocked =
                  isRecruitment &&
                  key === 'approve' &&
                  target.kind === 'submission' &&
                  !!detail &&
                  detail.status !== 'pending' &&
                  detail.status !== 'reviewing';
                return (
                  <motion.button
                    key={key}
                    type="button"
                    onClick={() => doReview(key)}
                    disabled={reviewing || posting || recruitmentBlocked}
                    title={
                      recruitmentBlocked
                        ? '审核招募只接受待审核 / 审核中的新稿，该稿件请走普通审核流程'
                        : undefined
                    }
                    {...buttonTap}
                    className={`inline-flex h-9 items-center gap-1.5 rounded-md px-4 text-sm font-semibold transition-colors disabled:opacity-50 ${meta.color}`}
                  >
                    {reviewing ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Icon className="h-4 w-4" />
                    )}
                    {label}
                  </motion.button>
                );
              })}
            <motion.button
              type="button"
              onClick={post}
              disabled={posting || reviewing || !text.trim()}
              {...buttonTap}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-hover disabled:opacity-50"
            >
              {posting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              评论
            </motion.button>
          </div>
        </>
      )}

      {/* 审核消息提示 */}
      {reviewMsg && (
        <div
          className={`mt-2 rounded-md px-4 py-2 text-sm ${
            reviewMsg.type === 'success' ? 'bg-green-50 text-green-600' : 'bg-red-50 text-red-600'
          }`}
        >
          {reviewMsg.text}
        </div>
      )}
    </div>
  );
}
