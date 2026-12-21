import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAtom } from 'jotai';
import {
  detailTabAtom,
  fileViewAtom,
  resetSubmissionDetailState,
  showUpdateLyricAtom,
  showUploadAudioAtom,
  type DetailTab,
} from '@/atoms/submissionDetail';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Loader2,
  Music,
  PencilLine,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { triggerDownload } from '@/lib/blob-download';
import { queryKeys } from '@/lib/query';
import { LyricViewer } from '@/components/LyricViewer';
import { LyricDetailSkeleton } from '@/components/ui/Skeleton';
import { PageContainer } from '@/components/PageContainer';
import { useViewers } from '@/hooks/useViewers';
import { useLyricPlayCounts } from '@/hooks/useLyricPlayCounts';
import { DetailTopBar } from '@/components/detail/DetailTopBar';
import {
  buildActivityEntries,
  extractPlatformIds,
  langListText,
  mergePlatformIds,
  statusMeta,
} from '@/components/submission/shared';
import { formatDateTime, formatNumber } from '@/lib/format';
import {
  absoluteUrl,
  breadcrumbJsonLd,
  clampDescription,
  plainExcerpt,
  useSeo,
  type SeoMeta,
} from '@/lib/seo';
import { usernameOf } from '@/lib/username';
import { MetaItem } from '@/components/submission/MetaItem';
import {
  IpMatchInfoBlock,
  splitArtistNames,
  useIpMatch,
} from '@/components/submission/IpMatchImages';
import { FirstSubmissionBadge } from '@/components/submission/FirstSubmissionBadge';
import { RecruitmentBadge } from '@/components/submission/RecruitmentBadge';
import { RevisionBadge } from '@/components/submission/RevisionBadge';
import { RevisionDiffPreview } from '@/components/creator/RevisionDiffPreview';
import { UserDisplayName } from '@/components/submission/UserDisplayName';
import { UserAvatar } from '@/components/submission/UserAvatar';
import { UserLink } from '@/components/user/UserLink';
import { CommentSection } from '@/components/submission/CommentSection';
import { useAuth } from '@/hooks/useAuth';
import { UpdateLyricArea } from '@/components/submission/UpdateLyricArea';
import { FileVersionList } from '@/components/submission/FileVersionList';
import { UploadAudioArea } from '@/components/submission/UploadAudioArea';
import { NcmSongCard } from '@/components/submission/NcmSongCard';
import { QmSongCard } from '@/components/submission/QmSongCard';
import { AudioCard } from '@/components/submission/AudioCard';
import { fadeUp, staggerContainer } from '@/lib/motion';
import { hasRecruitmentTag, isRecruitmentTag } from '@/lib/recruitment';
import type { SubmissionDetail, SubmissionAudio } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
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

/** 审核占用心跳间隔：需小于后端租约时长（默认 3 分钟）才能持续续约 */
const REVIEW_HEARTBEAT_MS = 60_000;

/** 主详情组件 */
function SubmissionDetailContent({
  id,
  isReviewer,
  backPath,
  backLabel,
}: {
  id: number;
  isReviewer: boolean;
  backPath: string;
  backLabel: string;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  // 是否持有该投稿的审核占用（进入页面即占用，离开/卸载时释放）
  const claimedRef = useRef(false);
  // 页面状态存全局 atoms（卸载时复位，语义同原 useState）
  const [tab, setTab] = useAtom(detailTabAtom);
  const [fileView, setFileView] = useAtom(fileViewAtom);
  // 复制成功反馈：2 秒自动复位的局部临时状态，保留 useState
  const [copied, setCopied] = useState(false);

  // 操作区
  const [showUpdateLyric, setShowUpdateLyric] = useAtom(showUpdateLyricAtom);
  const [showUploadAudio, setShowUploadAudio] = useAtom(showUploadAudioAtom);
  // 临时预览审核员修订版歌词（仅本地展示，不改动投稿数据）
  const [revisionPreviewTtml, setRevisionPreviewTtml] = useState<string | null>(null);
  const [revisionPreviewLoading, setRevisionPreviewLoading] = useState(false);

  // 页面卸载时复位全部详情页状态
  useEffect(() => () => resetSubmissionDetailState(), []);

  // 详情与 TTML 由 Query 接管：按 id 缓存，loadDetail = refetch
  const detailQuery = useQuery({
    queryKey: queryKeys.submission(id),
    queryFn: async () => {
      const data = await api.getSubmissionDetail(id);
      // 占用成功（claimedRef=true）后，仍可能收到占用请求发出前读取的详情快照：
      // 首次 GET 与占用请求并发，晚到的响应会把状态覆盖回 pending，
      // 页面就会一直显示「待审核」直到下次心跳。此时以占用结果为准。
      return claimedRef.current && data.status === 'pending'
        ? { ...data, status: 'reviewing' as SubmissionDetail['status'] }
        : data;
    },
    staleTime: 15_000,
  });
  const ttmlQuery = useQuery({
    queryKey: queryKeys.submissionTtml(id),
    queryFn: () => api.getSubmissionTtml(id),
    // 旧行为：TTML 拉取失败静默降级为空文本
    retry: false,
    staleTime: 15_000,
  });
  // 关联的歌词请愿
  const petitionsQuery = useQuery({
    queryKey: queryKeys.submissionPetitions(id),
    queryFn: () => api.getSubmissionPetitions(id),
    staleTime: 15_000,
  });
  const unbindPetitionMutation = useMutation({
    mutationFn: (requestId: number) => api.unbindSubmissionPetition(id, requestId),
    onSuccess: () => {
      toast.success('已解除关联');
      queryClient.invalidateQueries({ queryKey: queryKeys.submissionPetitions(id) });
      queryClient.invalidateQueries({ queryKey: ['lyric-requests'] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : '解除关联失败'),
  });
  const petitionLinks = petitionsQuery.data?.items ?? [];

  // 关联的歌词制作占位
  const placeholdersQuery = useQuery({
    queryKey: queryKeys.submissionPlaceholders(id),
    queryFn: () => api.getSubmissionPlaceholders(id),
    staleTime: 15_000,
  });
  const unbindPlaceholderMutation = useMutation({
    mutationFn: (itemId: number) => api.unbindSubmissionPlaceholder(id, itemId),
    onSuccess: () => {
      toast.success('已解除关联');
      queryClient.invalidateQueries({ queryKey: queryKeys.submissionPlaceholders(id) });
      queryClient.invalidateQueries({ queryKey: ['lyric-placeholders'] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : '解除关联失败'),
  });
  const placeholderLinks = placeholdersQuery.data?.items ?? [];

  const detail = detailQuery.data ?? null;
  const playCounts = useLyricPlayCounts(detail?.fileName ? [detail.fileName] : []);
  const playCount = detail?.fileName ? playCounts[detail.fileName] : undefined;

  const seoMeta = useMemo<SeoMeta | null>(() => {
    // 审核视角是内部页面，不覆写 SEO
    if (!detail || isReviewer) return null;
    const songTitle = detail.title || '未命名投稿';
    const artist = detail.artist || '未知歌手';
    const heading = `${songTitle} - ${artist}`;
    const statusLabel = statusMeta[detail.status]?.label ?? detail.status;
    const description = clampDescription(
      detail.notes?.trim()
        ? `${heading} 歌词投稿：${plainExcerpt(detail.notes, 100)}`
        : `${heading} 的歌词投稿，包含逐词歌词预览与审核进度（当前状态：${statusLabel}）。`
    );
    const canonicalPath = `/creator/gallery/detail?id=${detail.id}`;
    return {
      title: `${heading} 歌词投稿 · AMLL Hub`,
      description,
      canonicalPath,
      type: 'article',
      robots: detail.status === 'rejected' ? 'noindex,follow' : undefined,
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'CreativeWork',
          name: heading,
          description,
          url: absoluteUrl(canonicalPath),
          dateCreated: detail.createdAt,
          dateModified: detail.updatedAt,
          inLanguage: 'zh-CN',
          author: {
            '@type': 'Person',
            name: detail.submitterInfo?.displayName || detail.submitter,
          },
        },
        breadcrumbJsonLd([
          { name: 'AMLL Hub', path: '/' },
          { name: '投稿广场', path: '/creator/gallery' },
          { name: heading },
        ]),
      ],
    };
  }, [detail, isReviewer]);
  useSeo(seoMeta);

  const isRecruitment = hasRecruitmentTag(detail?.tags);
  const visibleTags = detail?.tags?.filter((tag) => !isRecruitmentTag(tag)) ?? [];
  const submitterName = usernameOf(detail?.submitter);
  const ttml = ttmlQuery.data ?? '';
  const loading = detailQuery.isPending;
  const loadError =
    detailQuery.error instanceof Error
      ? detailQuery.error.message
      : detailQuery.error
        ? '加载失败'
        : '';

  // 审核占用租约：进入即占用
  const claimGenRef = useRef(0);

  useEffect(() => {
    if (!isReviewer) return;
    const gen = ++claimGenRef.current;
    const isCurrent = () => gen === claimGenRef.current;

    const release = (keepalive = false) => {
      if (!claimedRef.current) return;
      claimedRef.current = false;
      // keepalive：页面卸载期间也能把请求发出
      api.releaseReview(id, keepalive).catch(() => {});
    };

    const claim = async () => {
      try {
        const { held } = await api.markReviewing(id);
        // 过期实例（StrictMode 的第一轮 / 已切换稿件）：结果直接丢弃，不写状态也不释放
        if (!isCurrent()) return;
        claimedRef.current = held;
        // 他人已占用（或已是终态）：不抢占，详情以服务端状态为准
        if (!held) {
          void queryClient.invalidateQueries({ queryKey: queryKeys.submission(id) });
          return;
        }
        // 乐观更新：pending 时立即显示“审核中”，最终以后端广播为准
        queryClient.setQueryData<SubmissionDetail>(queryKeys.submission(id), (prev) =>
          prev && prev.status === 'pending'
            ? { ...prev, status: 'reviewing' as SubmissionDetail['status'] }
            : prev
        );
        // 首次进入时详情 GET 可能早于占用请求返回（拿到的是 pending），
        // 且 WS 未必已连上收不到广播，这里主动拉一次保证详情展示最新状态
        void queryClient.invalidateQueries({ queryKey: queryKeys.submission(id) });
      } catch {
        // 占用失败不影响阅读，交给后端租约兜底
      }
    };

    const heartbeat = async () => {
      // 页面切到后台也要继续续约：审核员常见操作是开另一个标签页逐行核对 TTML，
      // 一旦停止心跳，3 分钟后租约自动释放，回来时稿件可能已被别人抢走。
      if (!isCurrent()) return;
      try {
        const { held, status } = await api.reviewHeartbeat(id);
        if (!isCurrent()) return;
        claimedRef.current = held;
        if (!held) await claim();
        // 他人审核完成/状态被后台释放时，把最新状态同步进本页
        if (status) {
          queryClient.setQueryData<SubmissionDetail>(queryKeys.submission(id), (prev) =>
            prev && prev.status !== status
              ? { ...prev, status: status as SubmissionDetail['status'] }
              : prev
          );
        }
      } catch {
        // 心跳失败静默，交给后端租约超时释放
      }
    };

    const claimTimer = setTimeout(() => void claim(), 0);
    const timer = setInterval(() => void heartbeat(), REVIEW_HEARTBEAT_MS);
    // pagehide 比 beforeunload 更可靠：覆盖关标签页、刷新、前进后退、bfcache
    const onPageHide = () => release(true);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      clearTimeout(claimTimer);
      clearInterval(timer);
      window.removeEventListener('pagehide', onPageHide);
      // 只有最新一代实例才负责释放；被 StrictMode 替换掉的旧实例不在这里释放
      if (isCurrent()) {
        release();
        claimGenRef.current += 1;
      }
    };
  }, [id, isReviewer, queryClient]);

  // WS 状态更新：直接补丁缓存里的详情
  useEffect(() => {
    const handler = (e: Event) => {
      const payload = (e as CustomEvent<unknown>).detail;
      const obj =
        typeof payload === 'object' && payload ? (payload as Record<string, unknown>) : null;
      const newStatus = typeof payload === 'string' ? payload : (obj?.status as string | undefined);
      if (!newStatus) return;
      queryClient.setQueryData<SubmissionDetail>(queryKeys.submission(id), (prev) =>
        prev
          ? {
              ...prev,
              status: newStatus as SubmissionDetail['status'],
              ...(obj
                ? {
                    title: (obj.title as string) ?? prev.title,
                    reviewer: (obj.reviewer as string) ?? prev.reviewer,
                    reviewerInfo:
                      (obj.reviewerInfo as SubmissionDetail['reviewerInfo']) ?? prev.reviewerInfo,
                    updatedAt: (obj.updatedAt as string) ?? prev.updatedAt,
                  }
                : {}),
            }
          : prev
      );
    };
    window.addEventListener('submission:status-update', handler);
    return () => window.removeEventListener('submission:status-update', handler);
  }, [id, queryClient]);

  // 详情刷新（审核操作/更新歌词/上传音频成功后调用）
  const loadDetail = useCallback(() => {
    void detailQuery.refetch();
    void ttmlQuery.refetch();
  }, [detailQuery, ttmlQuery]);

  // 修订版已处理（采用/保留）或切到其他投稿时退出修订版预览
  useEffect(() => {
    if (!detailQuery.data?.hasRevision) setRevisionPreviewTtml(null);
  }, [detailQuery.data?.hasRevision]);

  const handlePreviewRevision = useCallback(async () => {
    if (revisionPreviewLoading) return;
    setRevisionPreviewLoading(true);
    try {
      const revisionTtml = await queryClient.fetchQuery({
        queryKey: queryKeys.revisionTtml(id),
        queryFn: () => api.getRevisionTtml(id),
      });
      setRevisionPreviewTtml(revisionTtml);
      setTab('file');
      setFileView('effect');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '获取修订版歌词失败');
    } finally {
      setRevisionPreviewLoading(false);
    }
  }, [id, queryClient, revisionPreviewLoading, setTab, setFileView]);

  const closeMutation = useMutation({
    mutationFn: () => api.closeSubmission(id),
    onSuccess: () => {
      toast.success('投稿已关闭');
      loadDetail();
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : '关闭失败'),
  });
  const closing = closeMutation.isPending;

  const copyTtml = async () => {
    try {
      await navigator.clipboard.writeText(ttml);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // 忽略
    }
  };

  const downloadTtml = () => {
    const blob = new Blob([ttml], { type: 'text/plain;charset=utf-8' });
    triggerDownload(blob, `${detail?.title || 'lyric'}.ttml`);
  };

  // 各平台全部 ID（支持多 ID），优先从 metadata.platform_ids 读取
  const platformIds = useMemo(() => extractPlatformIds(detail?.metadata), [detail?.metadata]);
  // 歌曲区要逐个解析全部 ID：metadata 多值 ID + 投稿单值列合并去重
  const ncmSongIds = useMemo(
    () => mergePlatformIds(detail?.ncmId, platformIds.ncm),
    [detail?.ncmId, platformIds.ncm]
  );
  const qmSongIds = useMemo(
    () => mergePlatformIds(detail?.qqId, platformIds.qq),
    [detail?.qqId, platformIds.qq]
  );

  // 活动时间线条目
  const activityEntries = useMemo(() => (detail ? buildActivityEntries(detail) : []), [detail]);

  // 标题区右侧 IP 显示：按歌手名匹配团队 / 成员
  const ipArtists = useMemo(() => splitArtistNames(detail?.artist), [detail?.artist]);
  const { data: ipMatch } = useIpMatch(ipArtists);

  if (loading) {
    return <LyricDetailSkeleton />;
  }

  if (loadError) {
    return (
      <div className="py-20 text-center">
        <p className="text-sm text-red-600">{loadError}</p>
        <button
          type="button"
          onClick={() => navigate(backPath)}
          className="mt-4 text-sm text-primary hover:underline"
        >
          {backLabel}
        </button>
      </div>
    );
  }

  if (!detail) return null;

  const meta = statusMeta[detail.status] ?? {
    label: detail.status,
    className: 'bg-surface-2 text-ink-2',
  };
  const canReview =
    isReviewer &&
    ['pending', 'reviewing', 'revised', 'need_revision', 'missing_audio'].includes(detail.status);
  const isSubmitter = !!user && detail.submitter === user.name;
  // 更新 / 上传 / 关闭仅投稿者本人与审核员可见，游客浏览时只读
  const canManage = isSubmitter || isReviewer;
  const canUpdateLyric = canManage && detail.status !== 'closed';
  const canUploadAudio = canManage && detail.status !== 'closed';
  const canClose = canManage && !['closed', 'approved', 'rejected'].includes(detail.status);
  const audios: SubmissionAudio[] = detail.audios ?? (detail.audio ? [detail.audio] : []);
  const hasAudioSource = audios.length > 0 || ncmSongIds.length > 0 || qmSongIds.length > 0;
  const canEditAsSubmitter =
    isSubmitter &&
    ['pending', 'reviewing', 'need_revision', 'missing_audio', 'revised'].includes(detail.status);
  // 审核中时入口可见但禁用，避免和审核员的编辑互相打架
  const submitterEditing = detail.status === 'reviewing';
  // 当前展示/播放使用的歌词：修订版预览开启时跟随预览，否则用当前投稿版本
  const effectiveTtml = revisionPreviewTtml ?? ttml;

  return (
    <motion.div
      variants={staggerContainer}
      initial="hidden"
      animate="show"
      className="space-y-4 pb-24"
    >
      {/* 标题区卡片 */}
      <motion.div variants={fadeUp} className="rounded-lg border border-line bg-card p-4">
        <div className="flex items-center gap-2">
          <h1 className="flex flex-1 flex-wrap items-center gap-2 text-2xl font-bold text-foreground">
            <span className="min-w-0">{detail.title || '未命名'}</span>
            {detail.isFirstSubmission && <FirstSubmissionBadge size="md" />}
            {isRecruitment && <RecruitmentBadge size="md" />}
            {detail.submissionType === 'revision' && <RevisionBadge size="md" />}
            <span className="text-base font-normal text-ink-3">#{detail.id}</span>
          </h1>
          <div className="flex items-center gap-2">
            {detail.status === 'reviewing' && detail.reviewer && (
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs text-ink-2">
                <Users className="h-3.5 w-3.5 text-primary" />
                <UserLink
                  username={detail.reviewer}
                  className="inline-flex min-w-0 items-center gap-1.5"
                >
                  <UserAvatar
                    avatar={detail.reviewerInfo?.avatar}
                    name={detail.reviewerInfo?.displayName || detail.reviewer}
                    size={16}
                    username={detail.reviewer}
                  />
                  <span className="text-ink-3">审核人</span>
                  <span className="text-ink-2">
                    <UserDisplayName
                      displayName={detail.reviewerInfo?.displayName}
                      username={detail.reviewer}
                    />
                  </span>
                </UserLink>
              </span>
            )}
            <Badge
              variant="outline"
              className={`shrink-0 inline-flex shrink-0 items-center rounded-full px-3 py-1 text-xs font-medium ${meta.className} border-transparent`}
            >
              {meta.label}
            </Badge>
          </div>
        </div>
        {/* meta 信息行 */}
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-ink-3">
          {/* 只把头像 + 名字包进链接；submitterInfo 是投稿时的快照，链接一律用 submitter */}
          <Link
            to={`/user/${encodeURIComponent(submitterName)}`}
            className="inline-flex min-w-0 items-center gap-2 rounded-md transition-colors hover:text-primary"
          >
            <UserAvatar
              avatar={detail.submitterInfo?.avatar}
              name={detail.submitterInfo?.displayName || detail.submitter}
              size={20}
              username={detail.submitter}
            />
            <strong className="text-ink-2">
              <UserDisplayName
                displayName={detail.submitterInfo?.displayName}
                username={detail.submitter}
              />
            </strong>
          </Link>
          <span>于 {formatDateTime(detail.createdAt)} 提交</span>
          {detail.fileUpdatedAt && <span>· 文件更新于 {formatDateTime(detail.fileUpdatedAt)}</span>}
        </div>
        {/* 未重排提示 */}
        <AnimatePresence initial={false}>
          {detail.isUnrearranged && (
            <motion.div
              key="unrearranged-banner"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden"
            >
              <div className="mt-3 flex items-start gap-2 rounded-md border border-amber-500/60 bg-amber-50 dark:border-amber-500/40 px-3 py-2.5 text-sm text-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0">
                  <div className="font-medium">
                    该投稿为未重排歌词，文件已原样上传，未做自动重排。
                  </div>
                  {detail.unrearrangedReason && (
                    <div className="mt-1 whitespace-pre-wrap text-xs opacity-90">
                      投稿者说明：{detail.unrearrangedReason}
                    </div>
                  )}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>

      <motion.div variants={fadeUp} className="flex flex-wrap items-center justify-between gap-2">
        <Tabs value={tab} onValueChange={(v) => setTab(v as DetailTab)}>
          <TabsList className="w-auto gap-1 border-none">
            {(['info', 'song', 'file', 'versions'] as DetailTab[]).map((t) => (
              <TabsTrigger
                key={t}
                value={t}
                className="rounded-md bg-surface-2 px-3 py-1.5 after:hidden data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
              >
                {t === 'info' ? '信息' : t === 'song' ? '歌曲' : t === 'file' ? '文件' : '版本'}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="flex flex-wrap gap-2">
          {canReview && (
            <button
              type="button"
              onClick={() => navigate(`/review/editor/${id}`)}
              disabled={!hasAudioSource}
              className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-ink-3 disabled:hover:bg-ink-3"
              title={
                hasAudioSource
                  ? '打开歌词编辑器，可打轴、改词、改元数据，并生成审核报告'
                  : '缺参考音频：打轴需要音频作为时间基准。请先上传音频，或把该投稿标记为「缺音频」'
              }
            >
              <PencilLine className="h-3.5 w-3.5" />
              编辑歌词
              {!hasAudioSource && <span className="opacity-80">（缺音频）</span>}
            </button>
          )}
          {!canReview && canEditAsSubmitter && (
            <button
              type="button"
              onClick={() => navigate(`/creator/lyrics/editor/${id}`)}
              disabled={submitterEditing}
              className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-ink-3 disabled:hover:bg-ink-3"
              title={
                submitterEditing
                  ? '审核员正在审核该投稿，请等待审核结果后再修改'
                  : detail.status === 'revised'
                    ? '打开歌词编辑器，直接修改审核员提交的修订版后重新提交'
                    : '打开歌词编辑器，修改歌词、时间轴与元数据后重新提交'
              }
            >
              <PencilLine className="h-3.5 w-3.5" />
              编辑歌词
              {submitterEditing && <span className="opacity-80">（审核中）</span>}
            </button>
          )}
          {canUpdateLyric && (
            <button
              type="button"
              onClick={() => setShowUpdateLyric(true)}
              className="inline-flex items-center gap-1 rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground hover:bg-primary-hover"
            >
              <Upload className="h-3.5 w-3.5" />
              更新歌词
            </button>
          )}
          {canUploadAudio && (
            <button
              type="button"
              onClick={() => setShowUploadAudio(true)}
              className="inline-flex items-center gap-1 rounded-md bg-purple-600 px-3 py-1.5 text-xs text-white hover:bg-purple-700"
            >
              <Music className="h-3.5 w-3.5" />
              上传音频
            </button>
          )}
          {canClose && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <button
                  type="button"
                  disabled={closing}
                  className="inline-flex items-center gap-1 rounded-md bg-surface-2 px-3 py-1.5 text-xs text-ink-2 hover:text-foreground disabled:opacity-50"
                >
                  {closing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <X className="h-3.5 w-3.5" />
                  )}
                  关闭投稿
                </button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>确认关闭该投稿？</AlertDialogTitle>
                  <AlertDialogDescription>
                    关闭后投稿将结束审核流程，且不可再更新歌词与音频。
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
        </div>
      </motion.div>

      {/* 主体 + 侧边栏 */}
      <div className="flex gap-5">
        {/* 主体 */}
        <motion.div variants={fadeUp} className="min-w-0 flex-1 space-y-5">
          {/* 更新歌词区 */}
          <AnimatePresence initial={false}>
            {showUpdateLyric && (
              <motion.div
                key="update-lyric"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2, ease: 'easeOut' }}
                className="overflow-hidden"
              >
                <UpdateLyricArea
                  submissionId={id}
                  onClose={() => setShowUpdateLyric(false)}
                  onSuccess={loadDetail}
                />
              </motion.div>
            )}
          </AnimatePresence>

          {/* 上传音频区 */}
          <AnimatePresence initial={false}>
            {showUploadAudio && (
              <motion.div
                key="upload-audio"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2, ease: 'easeOut' }}
                className="overflow-hidden"
              >
                <UploadAudioArea
                  submissionId={id}
                  onClose={() => setShowUploadAudio(false)}
                  onSuccess={loadDetail}
                />
              </motion.div>
            )}
          </AnimatePresence>

          {/* 信息标签 */}
          {tab === 'info' && (
            <>
              <div className="rounded-lg border border-line bg-card p-5">
                <h3 className="mb-3 text-sm font-semibold text-foreground">稿件信息</h3>
                <dl>
                  {detail.submissionType === 'revision' && (
                    <>
                      <MetaItem label="提交类型" value="歌词修正" />
                      <MetaItem
                        label="修正自"
                        value={
                          [detail.diffSnapshot?.target?.title, detail.diffSnapshot?.target?.artist]
                            .filter(Boolean)
                            .join(' - ') || detail.targetRawLyricFile
                        }
                      />
                    </>
                  )}
                  <MetaItem label="歌手" value={detail.artist} />
                  <MetaItem label="专辑" value={detail.album} />
                  <MetaItem label="网易云 ID" value={ncmSongIds.join(', ')} />
                  <MetaItem label="QQ 音乐 ID" value={qmSongIds.join(', ')} />
                  <MetaItem
                    label="Apple Music ID"
                    value={platformIds.am.join(', ') || detail.amId}
                  />
                  <MetaItem
                    label="Spotify ID"
                    value={platformIds.spotify.join(', ') || detail.spotifyId}
                  />
                  <MetaItem
                    label="投稿人"
                    value={<UserLink username={detail.submitter}>{detail.submitter}</UserLink>}
                  />
                  <MetaItem label="语言" value={langListText(detail.languages, detail.language)} />
                  {playCount !== undefined && (
                    <MetaItem label="歌词播放量" value={`${formatNumber(playCount)} 次`} />
                  )}
                  <MetaItem label="创建时间" value={formatDateTime(detail.createdAt)} />
                  {detail.fileUpdatedAt && (
                    <MetaItem label="文件更新" value={formatDateTime(detail.fileUpdatedAt)} />
                  )}
                </dl>
                {detail.notes && (
                  <div className="mt-3 border-t border-line pt-3">
                    <div className="mb-1 text-xs text-ink-3">投稿备注</div>
                    <div className="whitespace-pre-wrap text-sm text-foreground">
                      {detail.notes}
                    </div>
                  </div>
                )}
              </div>
              {/* 关联的歌词请愿 */}
              {petitionLinks.length > 0 && (
                <div className="rounded-lg border border-line bg-card p-5">
                  <h3 className="mb-3 text-sm font-semibold text-foreground">关联歌词请愿</h3>
                  <ul className="space-y-2">
                    {petitionLinks.map((p) => (
                      <li
                        key={p.requestId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-background px-3 py-2"
                      >
                        <div className="min-w-0">
                          <Link
                            to={`/creator/requests/${p.requestId}`}
                            className="truncate text-sm text-foreground transition-colors hover:text-primary"
                          >
                            {p.songName}
                          </Link>
                          <div className="mt-0.5 truncate text-xs text-ink-3">
                            {p.artist} · #{p.requestId}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <Badge variant={p.status === 'completed' ? 'success' : 'warning'}>
                            {p.status === 'completed' ? '已完成' : '待处理'}
                          </Badge>
                          {(isSubmitter || isReviewer) && (
                            <button
                              type="button"
                              disabled={unbindPetitionMutation.isPending}
                              onClick={() => unbindPetitionMutation.mutate(p.requestId)}
                              className="text-xs text-error hover:underline disabled:opacity-50"
                            >
                              解除关联
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* 关联的歌词制作占位 */}
              {placeholderLinks.length > 0 && (
                <div className="rounded-lg border border-line bg-card p-5">
                  <h3 className="mb-3 text-sm font-semibold text-foreground">关联歌词占位</h3>
                  <ul className="space-y-2">
                    {placeholderLinks.map((p) => (
                      <li
                        key={p.itemId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-background px-3 py-2"
                      >
                        <div className="min-w-0">
                          <Link
                            to={`/creator/placeholders/${p.placeholderId}`}
                            className="truncate text-sm text-foreground transition-colors hover:text-primary"
                          >
                            {p.placeholderTitle}
                          </Link>
                          <div className="mt-0.5 truncate text-xs text-ink-3">
                            {p.songName} - {p.artist}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <Badge variant={p.status === 'open' ? 'warning' : 'secondary'}>
                            {p.status === 'open' ? '进行中' : '已关闭'}
                          </Badge>
                          {(isSubmitter || isReviewer) && (
                            <button
                              type="button"
                              disabled={unbindPlaceholderMutation.isPending}
                              onClick={() => unbindPlaceholderMutation.mutate(p.itemId)}
                              className="text-xs text-error hover:underline disabled:opacity-50"
                            >
                              解除关联
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* 修正投稿的差异数据：投稿者与审核员可见，单独成卡与上方信息区一致 */}
              {detail.submissionType === 'revision' &&
                (isSubmitter || isReviewer) &&
                detail.diffSnapshot?.stats && (
                  <RevisionDiffPreview snapshot={detail.diffSnapshot} collapsible />
                )}
            </>
          )}

          {/* 歌曲标签 */}
          {tab === 'song' && (
            <div className="rounded-lg border border-line bg-card p-5">
              <h3 className="mb-3 text-sm font-semibold text-foreground">歌曲信息</h3>
              <div className="space-y-3">
                {/* 投稿者上传的音频（支持多个） */}
                {audios.map((a) => (
                  <AudioCard
                    key={a.id || a.fileName}
                    audio={a}
                    ttml={effectiveTtml}
                    submitterInfo={detail.submitterInfo}
                    submitter={detail.submitter}
                  />
                ))}
                {/* 网易云歌曲信息自动解析（解析接口需登录，游客跳过） */}
                {ncmSongIds.map((sid) => (
                  <NcmSongCard
                    key={`ncm-${sid}`}
                    songId={sid}
                    ttml={effectiveTtml}
                    enabled={!!user}
                  />
                ))}
                {/* QQ 音乐歌曲信息自动解析 */}
                {qmSongIds.map((sid) => (
                  <QmSongCard
                    key={`qq-${sid}`}
                    songId={sid}
                    ttml={effectiveTtml}
                    enabled={!!user}
                  />
                ))}
                {/* 无音频也无平台 ID */}
                {!hasAudioSource && <p className="text-sm text-ink-3">暂无歌曲信息</p>}
                {/* 平台解析接口需要登录，游客给出提示避免空白 */}
                {!user && (ncmSongIds.length > 0 || qmSongIds.length > 0) && (
                  <p className="text-sm text-ink-3">平台歌曲信息需登录后查看</p>
                )}
              </div>
            </div>
          )}

          {/* 文件标签 */}
          {tab === 'file' && (
            <div className="rounded-lg border border-line bg-card p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => setFileView('effect')}
                    className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
                      fileView === 'effect'
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-surface-2 text-ink-2 hover:text-foreground'
                    }`}
                  >
                    文件效果
                  </button>
                  <button
                    type="button"
                    onClick={() => setFileView('raw')}
                    className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
                      fileView === 'raw'
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-surface-2 text-ink-2 hover:text-foreground'
                    }`}
                  >
                    原文件
                  </button>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={downloadTtml}
                    className="inline-flex items-center gap-1 rounded-md bg-green-600 px-3 py-1.5 text-xs text-white hover:bg-green-700"
                  >
                    <Download className="h-3.5 w-3.5" />
                    下载
                  </button>
                  <button
                    type="button"
                    onClick={copyTtml}
                    className="inline-flex items-center gap-1 rounded-md bg-surface-2 px-3 py-1.5 text-xs text-ink-2 hover:text-foreground"
                  >
                    {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copied ? '已复制' : '复制'}
                  </button>
                </div>
              </div>

              {revisionPreviewTtml !== null && (
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-purple-300 bg-purple-50 px-3 py-2 text-xs text-purple-800">
                  <span>正在预览审核员提交的修订版歌词</span>
                  <button
                    type="button"
                    onClick={() => setRevisionPreviewTtml(null)}
                    className="rounded border border-purple-300 bg-white px-2 py-0.5 font-medium text-purple-700 transition-colors hover:bg-purple-100"
                  >
                    退出预览
                  </button>
                </div>
              )}

              {fileView === 'effect' ? (
                effectiveTtml ? (
                  <LyricViewer
                    ttml={effectiveTtml}
                    showHeader={false}
                    showActions={false}
                    showLineNumbers
                  />
                ) : (
                  <pre className="max-h-96 overflow-auto rounded bg-background p-3 text-xs leading-relaxed text-ink-2">
                    (空)
                  </pre>
                )
              ) : (
                <pre className="max-h-96 overflow-auto rounded bg-[#1e1e1e] p-3 text-xs leading-relaxed text-[#d4d4d4]">
                  {effectiveTtml || '(空)'}
                </pre>
              )}
            </div>
          )}

          {/* 版本标签：选择当前歌词版本 */}
          {tab === 'versions' && (
            <FileVersionList
              submissionId={id}
              ttml={ttml}
              canSwitch={(isSubmitter || isReviewer) && detail.status !== 'reviewing'}
              onChanged={() => {
                void detailQuery.refetch();
                void ttmlQuery.refetch();
              }}
            />
          )}

          {/* 评论（含审核按钮） */}
          <CommentSection
            target={{ kind: 'submission', id }}
            initialComments={detail.comments ?? []}
            isReviewer={isReviewer}
            activityEntries={activityEntries}
            canReview={canReview}
            detail={detail}
            onReviewed={loadDetail}
            onPreviewRevision={() => void handlePreviewRevision()}
            previewRevisionLoading={revisionPreviewLoading}
          />
        </motion.div>

        {/* 侧边栏 */}
        <motion.div variants={fadeUp} className="hidden w-72 shrink-0 space-y-4 lg:block">
          {/* 投稿信息卡片（含审核信息） */}
          <div className="rounded-lg border border-line bg-card p-5">
            <h3 className="mb-3 text-sm font-semibold text-foreground">投稿信息</h3>
            <div className="space-y-3 text-sm">
              {/* 投稿人 */}
              <UserLink
                username={detail.submitter}
                className="flex w-fit max-w-full items-center gap-2"
              >
                <UserAvatar
                  avatar={detail.submitterInfo?.avatar}
                  name={detail.submitterInfo?.displayName || detail.submitter}
                  size={32}
                  username={detail.submitter}
                />
                <div className="min-w-0 font-medium text-foreground">
                  <UserDisplayName
                    displayName={detail.submitterInfo?.displayName}
                    username={detail.submitter}
                  />
                </div>
              </UserLink>
              <div className="border-t border-line pt-2">
                <div className="text-xs text-ink-3">创建时间</div>
                <div className="text-foreground">{formatDateTime(detail.createdAt)}</div>
              </div>
              {detail.fileUpdatedAt && (
                <div>
                  <div className="text-xs text-ink-3">文件更新</div>
                  <div className="text-foreground">{formatDateTime(detail.fileUpdatedAt)}</div>
                </div>
              )}
              {detail.language && (
                <div>
                  <div className="text-xs text-ink-3">语言</div>
                  <div className="text-foreground">
                    {langListText(detail.languages, detail.language)}
                  </div>
                </div>
              )}
              {visibleTags.length > 0 && (
                <div>
                  <div className="text-xs text-ink-3">标签</div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {visibleTags.map((t) => (
                      <span
                        key={t}
                        className="inline-flex items-center rounded-full bg-primary-soft px-2.5 py-0.5 text-xs text-primary"
                      >
                        {t}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {/* IP 显示：匹配到的团队 logo + 成员头像 */}
              <IpMatchInfoBlock match={ipMatch} artists={ipArtists} />
              {/* 审核状态 */}
              <div className="border-t border-line pt-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-ink-3">当前状态</span>
                  <Badge
                    variant="outline"
                    className={`shrink-0 inline-flex items-center rounded px-2 py-0.5 text-xs ${meta.className} border-transparent`}
                  >
                    {meta.label}
                  </Badge>
                </div>
              </div>
            </div>

            {/* 审核历史（过滤掉 file_updated，已迁移到文件更新历史） */}
            {detail.reviewHistory &&
              detail.reviewHistory.filter((h) => h.status !== 'file_updated').length > 0 && (
                <div className="mt-4 border-t border-line pt-4">
                  <h4 className="mb-2 text-xs font-semibold text-ink-2">审核历史</h4>
                  <ul className="space-y-3">
                    {detail.reviewHistory
                      .filter((h) => h.status !== 'file_updated')
                      .map((h) => {
                        // 审核历史里修订版对应的是审核员「需要修改」的结论，
                        // 展示与需修改状态一致；顶部当前状态仍为「待投稿者确认」
                        const m = (h.status === 'revised'
                          ? statusMeta.need_revision
                          : statusMeta[h.status]) ?? {
                          label: h.status,
                          className: 'bg-surface-2 text-ink-2',
                        };
                        const name = h.reviewerInfo?.displayName || h.reviewer;
                        return (
                          <li key={h.id} className="text-xs">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <UserLink
                                username={h.reviewer}
                                className="inline-flex min-w-0 items-center gap-1.5"
                              >
                                <UserAvatar
                                  avatar={h.reviewerInfo?.avatar}
                                  name={name}
                                  size={20}
                                  username={h.reviewer}
                                />
                                <span className="font-medium text-foreground">
                                  <UserDisplayName
                                    displayName={h.reviewerInfo?.displayName || h.reviewer}
                                    username={h.reviewer}
                                  />
                                </span>
                              </UserLink>
                              <Badge
                                variant="outline"
                                className={`inline-flex items-center rounded px-1.5 py-0.5 ${m.className} border-transparent`}
                              >
                                {m.label}
                              </Badge>
                              <span className="ml-auto shrink-0 text-ink-3">
                                {formatDateTime(h.reviewedAt)}
                              </span>
                            </div>
                          </li>
                        );
                      })}
                  </ul>
                </div>
              )}
          </div>
        </motion.div>
      </div>
    </motion.div>
  );
}

/** 投稿详情页面入口 */
export function SubmissionDetailPage({
  isReviewer,
  backPath,
  backLabel,
}: {
  isReviewer: boolean;
  backPath: string;
  backLabel: string;
}) {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const id = Number(searchParams.get('id'));
  // 顶栏与详情共享同一个观看者连接
  const { count, viewers, showModal, setShowModal } = useViewers(id);

  if (!id || id <= 0) {
    return (
      <div className="min-h-screen bg-background">
        <DetailTopBar
          pageTitle={isReviewer ? '审核中心' : '创作中心'}
          backPath={backPath}
          backLabel={backLabel}
          count={count}
          viewers={viewers}
          showModal={showModal}
          setShowModal={setShowModal}
        />
        <PageContainer width="lg" className="py-20 text-center">
          <p className="text-sm text-red-600">无效的稿件 ID</p>
          <button
            type="button"
            onClick={() => navigate(backPath)}
            className="mt-4 text-sm text-primary hover:underline"
          >
            {backLabel}
          </button>
        </PageContainer>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <DetailTopBar
        pageTitle={isReviewer ? '审核中心' : '创作中心'}
        backPath={backPath}
        backLabel={backLabel}
        count={count}
        viewers={viewers}
        showModal={showModal}
        setShowModal={setShowModal}
      />
      <PageContainer width="lg" className="py-6">
        <SubmissionDetailContent
          id={id}
          isReviewer={isReviewer}
          backPath={backPath}
          backLabel={backLabel}
        />
      </PageContainer>

      {/* 底部提示 */}
      <footer className="flex items-center justify-center gap-2 border-t border-line py-4">
        <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-500">
          测试版
        </span>
        <span className="text-xs text-ink-3">测试版本，不代表最终品质</span>
      </footer>
    </div>
  );
}
