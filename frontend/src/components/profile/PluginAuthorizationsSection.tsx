import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { formatDateTime } from '@/lib/format';
import type { PluginAuthorization } from '@/lib/auth';
import { SectionCard } from './SectionCard';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

export function PluginAuthorizationsSection() {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<PluginAuthorization | null>(null);
  const [error, setError] = useState('');

  const authsQuery = useQuery({
    queryKey: queryKeys.pluginAuthorizations,
    queryFn: async () => (await api.listPluginAuthorizations()).items,
    staleTime: 15_000,
  });

  const revokeMutation = useMutation({
    mutationFn: (id: number) => api.revokePluginAuthorization(id),
    onSuccess: async () => {
      setPending(null);
      setError('');
      await queryClient.invalidateQueries({ queryKey: queryKeys.pluginAuthorizations });
    },
    onError: (e: Error) => setError(e.message || '撤销授权失败，请稍后重试'),
  });

  const authorizations = authsQuery.data ?? [];

  return (
    <SectionCard
      icon={<ShieldCheck />}
      title="已授权的应用"
      description="授权给其他应用账号的访问权限；撤销后应用将立即失去访问权"
    >
      {authsQuery.isLoading ? (
        <p className="flex items-center gap-2 text-sm text-ink-3">
          <Loader2 className="h-4 w-4 animate-spin" />
          正在加载…
        </p>
      ) : authsQuery.isError ? (
        <div className="flex items-center gap-3 text-sm text-ink-3">
          <span>已授权插件加载失败</span>
          <Button type="button" variant="ghost" size="sm" onClick={() => void authsQuery.refetch()}>
            重试
          </Button>
        </div>
      ) : authorizations.length === 0 ? (
        <p className="text-sm text-ink-3">
          当前无已授权的应用
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {authorizations.map((auth) => (
            <li
              key={auth.id}
              className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">
                  {auth.pluginName || '未知应用'}
                  {auth.pluginVersion && (
                    <span className="ml-2 rounded bg-surface-2 px-1.5 py-0.5 text-xs font-normal text-ink-3">
                      v{auth.pluginVersion}
                    </span>
                  )}
                </p>
                <p className="mt-1 text-xs text-ink-3">
                  {auth.pluginId} · 授权于 {formatDateTime(auth.createdAt)} · 最近使用{' '}
                  {auth.lastUsedAt ? formatDateTime(auth.lastUsedAt) : '尚未使用'}
                </p>
                {auth.scopes.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {auth.scopes.map((scope) => (
                      <span
                        key={scope.id}
                        title={scope.description}
                        className="rounded bg-primary-soft px-2 py-0.5 text-xs text-primary"
                      >
                        {scope.title}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setError('');
                  setPending(auth);
                }}
              >
                撤销授权
              </Button>
            </li>
          ))}
        </ul>
      )}

      <AlertDialog
        open={pending !== null}
        onOpenChange={(next) => {
          if (revokeMutation.isPending) return;
          if (!next) {
            setPending(null);
            setError('');
          }
        }}
      >
        <AlertDialogContent className="rounded-xl border-line bg-card">
          <AlertDialogHeader>
            <AlertDialogTitle>撤销插件授权</AlertDialogTitle>
            <AlertDialogDescription>
              撤销后 {pending?.pluginName || '该应用'} 将立即失去访问你 AMLL Hub
              账号的权限，需要重新登录授权才能继续使用。
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && <p className="text-sm text-error">{error}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={revokeMutation.isPending}>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-error text-white hover:bg-error/90"
              onClick={(e) => {
                // 等请求成功后再关弹窗，失败时把错误留在原地展示
                e.preventDefault();
                if (pending) revokeMutation.mutate(pending.id);
              }}
            >
              {revokeMutation.isPending ? '撤销中…' : '确认撤销'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SectionCard>
  );
}
