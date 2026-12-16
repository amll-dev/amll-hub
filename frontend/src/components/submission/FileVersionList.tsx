import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, Check, ChevronDown, History, Loader2, X } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { queryKeys } from '@/lib/query';
import { computeRevisionDiff, type RevisionDiffSnapshot } from '@/lib/review/revision-diff';
import { LyricViewer } from '@/components/LyricViewer';
import { RevisionDiffPreview } from '@/components/creator/RevisionDiffPreview';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { UserAvatar } from '@/components/submission/UserAvatar';
import { UserDisplayName } from '@/components/submission/UserDisplayName';
import { UserLink } from '@/components/user/UserLink';
import type { SubmissionFileVersion } from '@/lib/types';

function versionOptionLabel(v: SubmissionFileVersion): string {
  return `版本 ${v.versionNo}${v.kind === 'revision' ? '（修订版）' : ''} · ${formatDateTime(v.createdAt)}`;
}

/** 版本选择器 */
function VersionPicker({
  value,
  items,
  onChange,
  ariaLabel,
}: {
  value: number;
  items: SubmissionFileVersion[];
  onChange: (versionId: number) => void;
  ariaLabel: string;
}) {
  const selected = items.find((i) => i.id === value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          className="inline-flex h-8 max-w-[16rem] items-center gap-1.5 rounded-md bg-card px-2.5 text-xs text-ink-2 transition-colors hover:bg-background hover:text-foreground focus:outline-none focus-visible:outline-none"
        >
          <span className="min-w-0 truncate">
            {selected ? versionOptionLabel(selected) : '选择版本'}
          </span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-72 w-72 overflow-y-auto">
        <DropdownMenuRadioGroup value={String(value)} onValueChange={(v) => onChange(Number(v))}>
          {items.map((v) => (
            <DropdownMenuRadioItem
              key={v.id}
              value={String(v.id)}
              className="whitespace-nowrap text-xs"
            >
              {versionOptionLabel(v)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface FileVersionListProps {
  submissionId: number;
  /** 当前版本的 TTML 原文（随当前版本切换刷新） */
  ttml: string;
  /** 是否允许切换版本（审核中投稿者不可切换） */
  canSwitch?: boolean;
  /** 切换版本成功后通知页面刷新详情与歌词内容 */
  onChanged: () => void;
}

interface DiffState {
  base: SubmissionFileVersion;
  target: SubmissionFileVersion;
  snapshot: RevisionDiffSnapshot;
}

/** 歌词版本选择区：每次更新/修订都会保留为一个独立版本 */
export function FileVersionList({
  submissionId,
  ttml,
  canSwitch = true,
  onChanged,
}: FileVersionListProps) {
  const queryClient = useQueryClient();
  const versionsQuery = useQuery({
    queryKey: queryKeys.submissionVersions(submissionId),
    queryFn: () => api.getSubmissionVersions(submissionId),
  });

  const switchMutation = useMutation({
    mutationFn: (versionId: number) => api.setSubmissionVersion(submissionId, versionId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: queryKeys.submissionVersions(submissionId),
      });
      toast.success('已切换当前歌词版本');
      onChanged();
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : '切换版本失败'),
  });

  const items = useMemo(() => versionsQuery.data?.items ?? [], [versionsQuery.data]);
  const currentId = versionsQuery.data?.currentVersionId ?? 0;

  // 手动对比：默认对比最后两个版本
  const [baseId, setBaseId] = useState(0);
  const [targetId, setTargetId] = useState(0);
  useEffect(() => {
    if (items.length === 0) return;
    const ids = new Set(items.map((i) => i.id));
    setTargetId((prev) => (ids.has(prev) ? prev : items[items.length - 1]!.id));
    setBaseId((prev) => {
      if (ids.has(prev)) return prev;
      const fallback = items.length > 1 ? items[items.length - 2]! : items[0]!;
      return fallback.id;
    });
  }, [items]);

  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState('');
  const [diff, setDiff] = useState<DiffState | null>(null);

  /** 生成两个版本之间的自动差异报告（与歌词修正使用同一套 diff 逻辑） */
  const generateDiff = async (baseVersionId: number, targetVersionId: number) => {
    if (!baseVersionId || !targetVersionId || baseVersionId === targetVersionId) return;
    const base = items.find((i) => i.id === baseVersionId);
    const target = items.find((i) => i.id === targetVersionId);
    if (!base || !target) return;
    // 同步下拉框，方便在此基础上继续调整对比范围
    setBaseId(baseVersionId);
    setTargetId(targetVersionId);
    setDiffLoading(true);
    setDiffError('');
    setDiff(null);
    try {
      const [baseTtml, targetTtml] = await Promise.all([
        api.getSubmissionVersionTtml(submissionId, baseVersionId),
        api.getSubmissionVersionTtml(submissionId, targetVersionId),
      ]);
      const { parseTTML } = await import('@/lib/ttml-processor');
      const [parsedBase, parsedTarget] = await Promise.all([
        parseTTML(baseTtml),
        parseTTML(targetTtml),
      ]);
      if (!parsedBase.success || !parsedTarget.success) {
        throw new Error(
          !parsedBase.success
            ? '原版本歌词解析失败，无法生成差异'
            : '对比版本歌词解析失败，无法生成差异'
        );
      }
      setDiff({
        base,
        target,
        snapshot: computeRevisionDiff(parsedBase.data, parsedTarget.data),
      });
    } catch (err) {
      setDiffError(err instanceof Error ? err.message : '生成差异报告失败');
    } finally {
      setDiffLoading(false);
    }
  };

  const manualCompareReady = baseId > 0 && targetId > 0 && baseId !== targetId;

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-line bg-card p-5">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <History className="h-4 w-4 text-ink-3" />
          <h3 className="text-sm font-semibold text-foreground">歌词版本</h3>
          <span className="text-xs text-ink-3">选择后作为当前版本，用于预览、编辑与审核发布</span>
        </div>

        {items.length > 1 && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md bg-surface-2 px-3 py-2">
            <span className="text-xs font-semibold text-ink-2">手动对比</span>
            <VersionPicker
              value={baseId}
              items={items}
              onChange={setBaseId}
              ariaLabel="选择对比的基准版本"
            />
            <ArrowLeftRight className="h-3.5 w-3.5 text-ink-3" />
            <VersionPicker
              value={targetId}
              items={items}
              onChange={setTargetId}
              ariaLabel="选择对比的目标版本"
            />
            <button
              type="button"
              disabled={!manualCompareReady || diffLoading}
              onClick={() => void generateDiff(baseId, targetId)}
              className="ml-auto inline-flex w-24 items-center justify-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs text-primary-foreground hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {diffLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
              生成差异报告
            </button>
          </div>
        )}

        {versionsQuery.isLoading ? (
          <div className="flex items-center gap-2 py-6 text-sm text-ink-3">
            <Loader2 className="h-4 w-4 animate-spin" />
            加载中…
          </div>
        ) : versionsQuery.isError ? (
          <p className="py-4 text-sm text-error">版本列表加载失败，请刷新重试</p>
        ) : items.length === 0 ? (
          <p className="py-4 text-sm text-ink-3">暂无版本记录</p>
        ) : (
          <ul className="space-y-2">
            {items.map((v, index) => {
              const isCurrent = v.id === currentId;
              const previous = index > 0 ? items[index - 1] : undefined;
              return (
                <li
                  key={v.id}
                  className="flex flex-wrap items-center gap-3 rounded-md border border-line bg-surface-2 px-3 py-2"
                >
                  <span className="shrink-0 text-xs font-semibold text-ink-2">
                    版本 {v.versionNo}
                  </span>
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="min-w-0 truncate text-xs text-ink-3" title={v.fileName}>
                      {v.fileName}
                    </span>
                    {v.kind === 'revision' && (
                      <span className="shrink-0 rounded-full bg-purple-500/10 px-2 py-0.5 text-xs font-medium text-purple-600">
                        修订版
                      </span>
                    )}
                  </span>
                  {previous && (
                    <button
                      type="button"
                      disabled={diffLoading}
                      onClick={() => void generateDiff(previous.id, v.id)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md bg-card px-2.5 py-1 text-xs text-ink-2 transition-colors hover:bg-background hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <ArrowLeftRight className="h-3 w-3" />
                      与上一版对比
                    </button>
                  )}
                  <span className="flex items-center gap-1.5 text-xs text-ink-2">
                    <UserLink
                      username={v.uploader}
                      className="inline-flex min-w-0 items-center gap-1.5"
                    >
                      <UserAvatar
                        avatar={v.uploaderInfo?.avatar}
                        name={v.uploaderInfo?.displayName || v.uploader}
                        size={16}
                        username={v.uploader}
                      />
                      <UserDisplayName
                        displayName={v.uploaderInfo?.displayName}
                        username={v.uploader}
                      />
                    </UserLink>
                    <span className="text-ink-3">· {formatDateTime(v.createdAt)}</span>
                  </span>
                  {isCurrent ? (
                    <span className="inline-flex w-24 items-center justify-center gap-1 rounded-md border border-line bg-card px-2 py-1 text-xs font-medium text-ink-2">
                      <Check className="h-3 w-3" />
                      当前
                    </span>
                  ) : canSwitch ? (
                    <button
                      type="button"
                      disabled={switchMutation.isPending}
                      onClick={() => switchMutation.mutate(v.id)}
                      className="inline-flex w-24 items-center justify-center rounded-md bg-primary px-2 py-1 text-xs text-primary-foreground hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {switchMutation.isPending && switchMutation.variables === v.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        '设为当前'
                      )}
                    </button>
                  ) : (
                    <span className="text-xs text-ink-3">审核中不可切换</span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <AnimatePresence initial={false}>
        {(diffLoading || diffError || diff) && (
          <motion.div
            key="version-diff-section"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2 }}
            className="space-y-2"
          >
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-foreground">
                {diff
                  ? `版本差异：版本 ${diff.base.versionNo} → 版本 ${diff.target.versionNo}`
                  : '版本差异'}
              </h3>
              {diff && (
                <span className="text-xs text-ink-3">
                  {formatDateTime(diff.base.createdAt)} → {formatDateTime(diff.target.createdAt)}
                </span>
              )}
              <button
                type="button"
                onClick={() => {
                  setDiff(null);
                  setDiffError('');
                }}
                className="ml-auto inline-flex items-center gap-1 text-xs text-ink-3 hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
                关闭
              </button>
            </div>
            {diffLoading ? (
              <div className="flex items-center gap-2 rounded-lg border border-line bg-card px-4 py-6 text-sm text-ink-3">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在解析歌词并生成差异报告…
              </div>
            ) : diffError ? (
              <div className="rounded-lg border border-line bg-card px-4 py-3 text-sm text-error">
                {diffError}
              </div>
            ) : diff ? (
              <motion.div
                key={`${diff.base.id}-${diff.target.id}`}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.25, ease: 'easeOut' }}
              >
                <RevisionDiffPreview snapshot={diff.snapshot} collapsible defaultOpen />
              </motion.div>
            ) : null}
          </motion.div>
        )}
      </AnimatePresence>

      <div className="rounded-lg border border-line bg-card p-5">
        <h3 className="mb-3 text-sm font-semibold text-foreground">当前版本预览</h3>
        {ttml ? (
          <LyricViewer ttml={ttml} showHeader={false} showActions={false} showLineNumbers />
        ) : (
          <p className="text-sm text-ink-3">(空)</p>
        )}
      </div>
    </div>
  );
}
