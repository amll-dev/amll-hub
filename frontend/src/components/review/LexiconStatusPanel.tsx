import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, Database, History, Loader2, RefreshCw, RotateCcw } from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { formatDateTime } from '@/lib/format';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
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

const triggerLabel: Record<string, string> = {
  api: 'API',
  cron: '定时任务',
  github_action: 'GitHub Action',
  manual: '手动同步',
  manual_full: '手动全量同步',
};

function syncStatusMeta(status: string): { label: string; className: string } {
  switch (status) {
    case 'running':
      return { label: '同步中', className: 'bg-blue-100 text-blue-700' };
    case 'success':
      return { label: '成功', className: 'bg-green-100 text-green-700' };
    case 'failed':
      return { label: '失败', className: 'bg-red-100 text-red-700' };
    default:
      return { label: status, className: 'bg-surface-2 text-ink-2' };
  }
}

function shortSha(sha?: string): string {
  return sha ? sha.slice(0, 7) : '—';
}

function formatDuration(start?: string, end?: string): string {
  if (!start || !end) return '—';
  const ms = new Date(end).getTime() - new Date(start).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分 ${sec % 60} 秒`;
  return `${Math.floor(min / 60)} 小时 ${min % 60} 分`;
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('已复制完整提交编号');
  } catch {
    toast.error('复制失败');
  }
}

function CommitValue({ commit }: { commit?: string }) {
  if (!commit) return <span className="text-sm text-ink-3">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-sm text-foreground">
      <span title={commit}>{shortSha(commit)}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-7 w-7 text-ink-3 hover:text-primary"
        onClick={() => void copyText(commit)}
        title="复制完整提交编号"
      >
        <Copy className="h-3.5 w-3.5" />
      </Button>
    </span>
  );
}

function InfoCard({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-surface-2 p-4">
      <p className="text-xs text-ink-3">{label}</p>
      <div className="mt-1.5 flex flex-col gap-1">{children}</div>
    </div>
  );
}

/** 审核中心 · 词库状态面板 */
export function LexiconStatusPanel() {
  const queryClient = useQueryClient();
  const [fullOpen, setFullOpen] = useState(false);

  const statusQuery = useQuery({
    queryKey: queryKeys.lexiconStatus,
    queryFn: () => api.getLexiconStatus(),
    // 同步进行中加快轮询看进度，空闲时低频刷新上游最新 commit
    refetchInterval: (query) => (query.state.data?.syncing ? 3000 : 15000),
  });

  const triggerMutation = useMutation({
    mutationFn: (full: boolean) => (full ? api.triggerLexiconFullSync() : api.triggerLexiconSync()),
    onSuccess: (res) => {
      toast.success(res.message || '已触发同步');
      void queryClient.invalidateQueries({ queryKey: queryKeys.lexiconStatus });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : '触发同步失败'),
  });

  const data = statusQuery.data;
  const syncing = data?.syncing ?? false;
  const errorMsg =
    statusQuery.error instanceof Error
      ? statusQuery.error.message
      : statusQuery.error
        ? '加载失败'
        : '';
  const histories = data?.histories ?? [];
  const progress = data?.progress;
  const percent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : 0;

  const normalPending = triggerMutation.isPending && triggerMutation.variables === false;
  const fullPending = triggerMutation.isPending && triggerMutation.variables === true;

  return (
    <div className="space-y-5">
      {/* 标题 + 操作 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-bold tracking-tight text-foreground">
            <Database className="h-5 w-5 text-primary" />
            词库状态
          </h2>
          <p className="mt-1 text-xs text-ink-3">词库的同步状态、最新提交哈希与手动触发</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => triggerMutation.mutate(false)}
            disabled={triggerMutation.isPending}
            className="border-line text-foreground hover:bg-surface-2"
          >
            {normalPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4" />
            )}
            手动同步
          </Button>
          <AlertDialog open={fullOpen} onOpenChange={setFullOpen}>
            <AlertDialogTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={triggerMutation.isPending}
                className="border-error/40 text-error hover:bg-error/10 hover:text-error"
              >
                {fullPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RotateCcw className="h-4 w-4" />
                )}
                全量同步
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>确认触发全量同步？</AlertDialogTitle>
                <AlertDialogDescription>
                  全量同步会忽略本地 commit
                  与文件差异，重新下载上游全部词库文件、重新入库并重建搜索索引，耗时较长且会消耗较多
                  GitHub 配额。确认继续？
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={triggerMutation.isPending}>取消</AlertDialogCancel>
                <AlertDialogAction
                  className="bg-error text-white hover:bg-error/90"
                  disabled={triggerMutation.isPending}
                  onClick={() => triggerMutation.mutate(true)}
                >
                  开始全量同步
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>

      {statusQuery.isPending ? (
        <ListSkeleton rows={5} />
      ) : errorMsg ? (
        <p className="py-10 text-center text-sm text-error">{errorMsg}</p>
      ) : data ? (
        <div className="space-y-4">
          {/* 当前同步状态 */}
          <div className="rounded-lg border border-line bg-surface-2 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-2 text-sm font-medium text-foreground">
                当前同步状态
                {syncing ? (
                  <Badge
                    variant="outline"
                    className="inline-flex items-center gap-1 rounded-full border-transparent bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-700"
                  >
                    <Loader2 className="h-3 w-3 animate-spin" />
                    同步中
                  </Badge>
                ) : (
                  <Badge
                    variant="outline"
                    className="rounded-full border-transparent bg-green-100 px-2 py-0.5 text-xs font-medium text-green-700"
                  >
                    空闲
                  </Badge>
                )}
              </p>
              {syncing && data.startedAt && (
                <span className="text-xs text-ink-3">开始于 {formatDateTime(data.startedAt)}</span>
              )}
            </div>
            {syncing ? (
              progress ? (
                <div className="mt-3 space-y-2">
                  <div className="flex items-center justify-between text-xs text-ink-3">
                    <span>
                      已下载 {progress.downloaded} / {progress.total}
                      {progress.failed > 0 ? `，失败 ${progress.failed}` : ''}
                    </span>
                    <span>{percent}%</span>
                  </div>
                  <Progress
                    value={percent}
                    indicatorColor={progress.failed > 0 ? 'error' : 'primary'}
                  />
                  {progress.currentFile && (
                    <p className="truncate text-xs text-ink-3" title={progress.currentFile}>
                      当前文件：{progress.currentFile}
                    </p>
                  )}
                </div>
              ) : (
                <p className="mt-2 text-xs text-ink-3">正在准备同步（拉取索引 / 计算差异）…</p>
              )
            ) : (
              <p className="mt-2 text-xs text-ink-3">
                {data.latestHistory
                  ? `最近一次同步：${syncStatusMeta(data.latestHistory.status).label}（#${data.latestHistory.id}）`
                  : '暂无同步记录'}
              </p>
            )}
          </div>

          {/* 关键信息 */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <InfoCard label="最近同步提交">
              <CommitValue commit={data.lastSyncedCommit} />
              <span className="text-xs text-ink-3">
                {data.lastSyncedAt ? formatDateTime(data.lastSyncedAt) : '尚未同步'}
              </span>
            </InfoCard>
            <InfoCard label="最新同步编号">
              <span className="font-mono text-sm text-foreground">
                {data.latestHistory ? `#${data.latestHistory.id}` : '—'}
              </span>
              <span className="text-xs text-ink-3">
                {data.latestHistory
                  ? `${triggerLabel[data.latestHistory.triggeredBy] ?? data.latestHistory.triggeredBy} · ${formatDateTime(data.latestHistory.startedAt)}`
                  : '暂无记录'}
              </span>
            </InfoCard>
            <InfoCard label="上游最新提交">
              <CommitValue commit={data.remoteCommit} />
              {data.remoteError ? (
                <span className="break-all text-xs text-error">获取失败：{data.remoteError}</span>
              ) : data.remoteCommit ? (
                <span className={`text-xs ${data.upToDate ? 'text-green-700' : 'text-amber-700'}`}>
                  {data.upToDate ? '本地已是最新' : '本地落后于上游'}
                </span>
              ) : (
                <span className="text-xs text-ink-3">—</span>
              )}
            </InfoCard>
            <InfoCard label="本次触发结果">
              <span className="text-sm text-foreground">
                {triggerMutation.data?.message ?? '—'}
              </span>
              <span className="text-xs text-ink-3">
                {triggerMutation.data?.targetCommit
                  ? `目标提交 ${shortSha(triggerMutation.data.targetCommit)}`
                  : '点击右上角按钮手动触发'}
              </span>
            </InfoCard>
          </div>

          {/* 同步历史 */}
          <div className="rounded-lg border border-line bg-surface-2 p-4">
            <p className="mb-3 flex items-center gap-1.5 text-sm font-medium text-foreground">
              <History className="h-4 w-4" />
              同步历史（最近 {histories.length} 条）
            </p>
            {histories.length === 0 ? (
              <EmptyState
                icon={History}
                title="暂无同步记录"
                description="触发同步后会在这里显示历史记录"
              />
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>编号</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead>触发方式</TableHead>
                      <TableHead>目标提交</TableHead>
                      <TableHead>新增 / 更新 / 删除</TableHead>
                      <TableHead>开始时间</TableHead>
                      <TableHead>耗时</TableHead>
                      <TableHead>错误</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {histories.map((h) => {
                      const meta = syncStatusMeta(h.status);
                      return (
                        <TableRow key={h.id}>
                          <TableCell className="font-mono text-xs text-ink-2">#{h.id}</TableCell>
                          <TableCell>
                            <Badge
                              variant="outline"
                              className={`inline-flex items-center rounded-full border-transparent px-2 py-0.5 text-xs font-medium ${meta.className}`}
                            >
                              {meta.label}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs text-ink-2">
                            {triggerLabel[h.triggeredBy] ?? h.triggeredBy}
                          </TableCell>
                          <TableCell>
                            <CommitValue commit={h.targetCommit} />
                          </TableCell>
                          <TableCell className="text-xs text-ink-2">
                            {h.addedCount} / {h.updatedCount} / {h.deletedCount}
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-xs text-ink-3">
                            {formatDateTime(h.startedAt)}
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-xs text-ink-3">
                            {formatDuration(h.startedAt, h.completedAt)}
                          </TableCell>
                          <TableCell
                            className="max-w-[220px] truncate text-xs text-error"
                            title={h.errorMessage || undefined}
                          >
                            {h.errorMessage || '—'}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
