import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { CheckCircle2, Circle, ListMusic, Loader2, MessageSquare, Send } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { useAuth } from '@/hooks/useAuth';
import { fadeUp, staggerContainer } from '@/lib/motion';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import {
  absoluteUrl,
  breadcrumbJsonLd,
  clampDescription,
  plainExcerpt,
  useSeo,
  type SeoMeta,
} from '@/lib/seo';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { Separator } from '@/components/ui/separator';
import { EmptyState } from '@/components/ui/EmptyState';
import { LyricDetailSkeleton } from '@/components/ui/Skeleton';
import { PageContainer } from '@/components/PageContainer';
import { UserAvatar } from '@/components/submission/UserAvatar';
import { UserDisplayName } from '@/components/submission/UserDisplayName';
import { DetailTopBar } from '@/components/detail/DetailTopBar';
import { useViewers } from '@/hooks/useViewers';
import { statusMeta } from '@/components/submission/status';
import { PlaceholderForm } from '@/components/placeholder/PlaceholderForm';
import { ActivityCommentFeed } from '@/components/timeline/ActivityCommentFeed';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import {
  placeholderCloseText,
  placeholderDisplayStatus,
  placeholderOwnerIdentity,
} from '@/components/placeholder/shared';
import type { LyricPlaceholderPayload } from '@/lib/types';

/** 歌词制作占位详情页（公开） */
export function PlaceholderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const placeholderId = Number(id);
  const navigate = useNavigate();
  const { user, openLogin } = useAuth();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  // 在线观看者
  const {
    count: viewerCount,
    viewers,
    showModal,
    setShowModal,
  } = useViewers(placeholderId, 'placeholder');

  const detailQuery = useQuery({
    queryKey: queryKeys.lyricPlaceholder(placeholderId),
    queryFn: () => api.getLyricPlaceholder(placeholderId),
    enabled: Number.isFinite(placeholderId) && placeholderId > 0,
  });

  const placeholder = detailQuery.data;
  const seoMeta = useMemo<SeoMeta | null>(() => {
    if (!placeholder) return null;
    const title = placeholder.title || '歌词制作占位';
    const description = clampDescription(
      placeholder.note?.trim()
        ? `${title}：${plainExcerpt(placeholder.note, 100)}`
        : `${title} 歌词制作占位清单，共 ${placeholder.itemCount} 首歌曲，已完成 ${placeholder.doneCount} 首，欢迎一起补充逐词歌词。`
    );
    const canonicalPath = `/creator/placeholders/${placeholder.id}`;
    return {
      title: `${title} · 歌词制作占位 · AMLL Hub`,
      description,
      canonicalPath,
      type: 'article',
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'ItemList',
          name: title,
          description,
          url: absoluteUrl(canonicalPath),
          numberOfItems: placeholder.itemCount,
          itemListElement: placeholder.items.slice(0, 50).map((item, index) => ({
            '@type': 'ListItem',
            position: index + 1,
            name: `${item.songName} - ${item.artist}`,
          })),
        },
        breadcrumbJsonLd([{ name: 'AMLL Hub', path: '/' }, { name: title }]),
      ],
    };
  }, [placeholder]);
  useSeo(seoMeta);

  const updateMutation = useMutation({
    mutationFn: (payload: LyricPlaceholderPayload) =>
      api.updateLyricPlaceholder(placeholderId, payload),
    onSuccess: () => {
      toast.success('已保存');
      setEditing(false);
      qc.invalidateQueries({ queryKey: queryKeys.lyricPlaceholder(placeholderId) });
      qc.invalidateQueries({ queryKey: ['lyric-placeholders'] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : '保存失败'),
  });

  const commentMutation = useMutation({
    mutationFn: (content: string) => api.createLyricPlaceholderComment(placeholderId, content),
    onSuccess: () => {
      setDraft('');
      qc.invalidateQueries({ queryKey: queryKeys.lyricPlaceholder(placeholderId) });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : '评论失败'),
  });

  const closeMutation = useMutation({
    mutationFn: () => api.closeLyricPlaceholder(placeholderId),
    onSuccess: () => {
      toast.success('占位已关闭');
      qc.invalidateQueries({ queryKey: queryKeys.lyricPlaceholder(placeholderId) });
      qc.invalidateQueries({ queryKey: ['lyric-placeholders'] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : '关闭失败'),
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.deleteLyricPlaceholder(placeholderId),
    onSuccess: () => {
      toast.success('占位已删除');
      qc.invalidateQueries({ queryKey: ['lyric-placeholders'] });
      navigate('/creator/placeholders');
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : '删除失败'),
  });

  if (detailQuery.isLoading) {
    return (
      <div className="min-h-screen bg-background">
        <DetailTopBar
          pageTitle="创作中心"
          backPath="/creator/placeholders"
          backLabel="返回占位"
          count={viewerCount}
          viewers={viewers}
          showModal={showModal}
          setShowModal={setShowModal}
        />
        <PageContainer width="lg" className="py-6">
          <LyricDetailSkeleton />
        </PageContainer>
      </div>
    );
  }

  const ph = detailQuery.data;
  if (detailQuery.isError || !ph) {
    return (
      <div className="min-h-screen bg-background">
        <DetailTopBar
          pageTitle="创作中心"
          backPath="/creator/placeholders"
          backLabel="返回占位"
          count={viewerCount}
          viewers={viewers}
          showModal={showModal}
          setShowModal={setShowModal}
        />
        <PageContainer width="lg" className="py-20 text-center">
          <EmptyState
            icon={ListMusic}
            title="占位不存在或已被删除"
            description={detailQuery.error instanceof Error ? detailQuery.error.message : undefined}
            action={
              <Link
                to="/creator/placeholders"
                className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm text-primary-foreground"
              >
                返回占位列表
              </Link>
            }
          />
        </PageContainer>
      </div>
    );
  }

  const meta = placeholderDisplayStatus(ph);
  const owner = placeholderOwnerIdentity(ph);
  const isOwner = !!user && ph.ownerName === user.name;
  const progress = ph.itemCount > 0 ? Math.round((ph.doneCount / ph.itemCount) * 100) : 0;
  const links = ph.links ?? [];
  const comments = ph.comments ?? [];

  return (
    <div className="min-h-screen bg-background">
      <DetailTopBar
        pageTitle="创作中心"
        backPath="/creator/placeholders"
        backLabel="返回占位"
        count={viewerCount}
        viewers={viewers}
        showModal={showModal}
        setShowModal={setShowModal}
      />

      <PageContainer width="lg" className="py-6">
        <motion.div
          variants={staggerContainer}
          initial="hidden"
          animate="show"
          className="space-y-4 pb-24"
        >
          {/* 标题区 */}
          <motion.div variants={fadeUp} className="rounded-lg border border-line bg-card p-4">
            <h1 className="flex flex-wrap items-center gap-2 text-2xl font-bold text-foreground">
              <span className="min-w-0">{ph.title}</span>
              <Badge
                variant={meta.variant}
                className="rounded-full border-transparent px-3 py-1 text-xs font-medium"
              >
                {meta.label}
              </Badge>
              <span className="text-base font-normal text-ink-3">#{ph.id}</span>
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-ink-3">
              <UserAvatar
                avatar={owner.avatar}
                name={owner.name}
                size={20}
                username={ph.ownerName}
              />
              <strong className="text-ink-2">
                <UserDisplayName displayName={owner.name} username={ph.ownerName} />
              </strong>
              <span>于 {formatDateTime(ph.createdAt)} 创建</span>
              {ph.status === 'closed' && ph.closedAt && (
                <span>
                  · {formatDateTime(ph.closedAt)} 关闭（{placeholderCloseText(ph)}）
                </span>
              )}
            </div>

            {/* 完成进度 */}
            <div className="mt-4">
              <div className="flex items-center justify-between text-xs text-ink-3">
                <span>
                  已完成 {ph.doneCount} / {ph.itemCount} 首
                </span>
                <span>{progress}%</span>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-surface-2">
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-300"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          </motion.div>

          {/* 操作条：统一右对齐，纯文字按钮 */}
          {isOwner && (
            <motion.div variants={fadeUp} className="flex flex-wrap items-center justify-end gap-2">
              {ph.status === 'open' && (
                <button
                  type="button"
                  onClick={() => setEditing((v) => !v)}
                  className="inline-flex items-center rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground hover:bg-primary-hover"
                >
                  {editing ? '取消编辑' : '编辑'}
                </button>
              )}
              {ph.status === 'open' && !editing && (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <button
                      type="button"
                      className="inline-flex items-center rounded-md border border-line bg-card px-3 py-1.5 text-xs text-ink-2 hover:bg-surface-2"
                    >
                      关闭占位
                    </button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>关闭这个占位？</AlertDialogTitle>
                      <AlertDialogDescription>
                        关闭后将不再接受新的投稿绑定，已有条目与关联仍会保留。
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>取消</AlertDialogCancel>
                      <AlertDialogAction onClick={() => closeMutation.mutate()}>
                        确认关闭
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              )}
              {!editing && (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <button
                      type="button"
                      className="inline-flex items-center rounded-md border border-error/40 px-3 py-1.5 text-xs text-error hover:bg-error/5"
                    >
                      删除
                    </button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>删除这个占位？</AlertDialogTitle>
                      <AlertDialogDescription>
                        占位、条目与投稿关联都会被删除，且无法恢复。
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>取消</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={() => deleteMutation.mutate()}
                        className="bg-error text-white hover:bg-error/90"
                      >
                        确认删除
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              )}
            </motion.div>
          )}

          {/* 内联编辑 */}
          {editing && (
            <motion.div variants={fadeUp} className="rounded-lg border border-line bg-card p-4">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-foreground">编辑占位</h2>
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="text-xs text-ink-3 transition-colors hover:text-foreground"
                >
                  取消编辑
                </button>
              </div>
              <PlaceholderForm
                initial={{
                  title: ph.title,
                  note: ph.note,
                  items: ph.items.map((item) => ({
                    id: item.id,
                    songName: item.songName,
                    artist: item.artist,
                  })),
                }}
                submitLabel="保存修改"
                submitting={updateMutation.isPending}
                onSubmit={(payload) => updateMutation.mutate(payload)}
              />
            </motion.div>
          )}

          {/* 备注 */}
          {ph.note && (
            <motion.div variants={fadeUp} className="rounded-lg border border-line bg-card p-4">
              <h2 className="text-sm font-semibold text-foreground">备注</h2>
              <p className="mt-1.5 whitespace-pre-wrap break-words text-sm text-ink-2">{ph.note}</p>
            </motion.div>
          )}

          {/* 条目 */}
          <motion.div variants={fadeUp} className="rounded-lg border border-line bg-card p-4">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <ListMusic className="h-4 w-4" />
              歌曲条目
              <span className="font-normal text-ink-3">({ph.itemCount})</span>
            </h2>
            <ul className="mt-3 space-y-2">
              {ph.items.map((item, index) => {
                const itemStatus = item.submissionStatus
                  ? (statusMeta[item.submissionStatus] ?? {
                      label: item.submissionStatus,
                      className: 'bg-surface-2 text-ink-2',
                    })
                  : null;
                return (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-background px-3 py-2"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="w-5 shrink-0 text-center text-xs text-ink-3">
                        {index + 1}
                      </span>
                      {item.completed ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-green-600" />
                      ) : (
                        <Circle className="h-4 w-4 shrink-0 text-ink-3" />
                      )}
                      <span className="truncate text-sm text-foreground">
                        {item.songName} - {item.artist}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {item.completed ? (
                        <Badge variant="success">已完成</Badge>
                      ) : itemStatus ? (
                        <Badge
                          className={`border-transparent ${itemStatus.className}`}
                          title={`共 ${item.linkCount} 条投稿`}
                        >
                          {itemStatus.label}
                        </Badge>
                      ) : (
                        <Badge variant="outline">待投稿</Badge>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </motion.div>

          {/* 关联投稿 */}
          {links.length > 0 && (
            <motion.div variants={fadeUp} className="rounded-lg border border-line bg-card p-4">
              <h2 className="text-sm font-semibold text-foreground">关联投稿</h2>
              <ul className="mt-3 space-y-2">
                {links.map((link) => {
                  const sm = statusMeta[link.status] ?? {
                    label: link.status,
                    className: 'bg-surface-2 text-ink-2',
                  };
                  return (
                    <li
                      key={`${link.submissionId}-${link.itemId}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-background px-3 py-2"
                    >
                      <div className="min-w-0">
                        <Link
                          to={`/creator/lyrics/detail?id=${link.submissionId}`}
                          className="truncate text-sm text-foreground transition-colors hover:text-primary"
                        >
                          {link.submissionTitle || `投稿 #${link.submissionId}`}
                        </Link>
                        <div className="mt-0.5 truncate text-xs text-ink-3">
                          {link.songName} - {link.artist} · {link.submitter} ·{' '}
                          {formatRelativeTime(link.linkedAt)}
                        </div>
                      </div>
                      <Badge className={`shrink-0 border-transparent ${sm.className}`}>
                        {sm.label}
                      </Badge>
                    </li>
                  );
                })}
              </ul>
            </motion.div>
          )}

          {/* 活动与评论（时间线与评论按时间合并） */}
          <motion.div variants={fadeUp} className="rounded-lg border border-line bg-card p-4">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <MessageSquare className="h-4 w-4" />
              活动与评论 ({(ph.timeline?.length ?? 0) + comments.length})
            </h2>

            <div className="mt-4">
              <ActivityCommentFeed events={ph.timeline} comments={comments} />
            </div>

            <Separator className="my-4" />

            {user ? (
              <div className="space-y-2">
                <Textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="来说点什么吧"
                  rows={3}
                  maxLength={500}
                  className="bg-background px-4 py-3"
                />
                <div className="flex items-center justify-between">
                  <span className="text-xs text-ink-3">{draft.length} / 500</span>
                  <button
                    type="button"
                    disabled={commentMutation.isPending || !draft.trim()}
                    onClick={() => commentMutation.mutate(draft)}
                    className="inline-flex h-9 items-center gap-1 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {commentMutation.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Send className="h-3.5 w-3.5" />
                    )}
                    发表评论
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => openLogin(`/creator/placeholders/${placeholderId}`)}
                className="inline-flex h-9 items-center rounded-md border border-line px-4 text-sm text-ink-2 hover:bg-surface-2"
              >
                登录后参与评论
              </button>
            )}
          </motion.div>
        </motion.div>
      </PageContainer>
    </div>
  );
}
