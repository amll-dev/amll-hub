import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, MonitorSmartphone } from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { formatDateTime } from '@/lib/format';
import type { LoginDevice } from '@/lib/auth';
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

/**
 * 账号安全页 · 登录设备管理
 *
 * 数据来自后端 auth:devices（登录时写入的设备名 / IP / 地点 / 最后登录时间），
 * 本机按请求头 X-Device-ID 与记录中的 deviceId 匹配。
 * 「下线」只吊销那一台设备已签发的 token，其他设备不受影响。
 */
export function LoginDevicesSection() {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<LoginDevice | null>(null);
  const [error, setError] = useState('');

  const devicesQuery = useQuery({
    queryKey: queryKeys.loginDevices,
    queryFn: async () => (await api.listLoginDevices()).items,
    staleTime: 15_000,
  });

  const revokeMutation = useMutation({
    mutationFn: (deviceId: string) => api.revokeLoginDevice(deviceId),
    onSuccess: async () => {
      setPending(null);
      setError('');
      await queryClient.invalidateQueries({ queryKey: queryKeys.loginDevices });
    },
    onError: (e: Error) => setError(e.message || '下线失败，请稍后重试'),
  });

  const devices = devicesQuery.data ?? [];

  return (
    <SectionCard
      icon={<MonitorSmartphone />}
      title="登录设备"
      description="在此账号登录过的设备；下线后该设备需重新登录"
    >
      {devicesQuery.isLoading ? (
        <p className="flex items-center gap-2 text-sm text-ink-3">
          <Loader2 className="h-4 w-4 animate-spin" />
          正在加载…
        </p>
      ) : devicesQuery.isError ? (
        <div className="flex items-center gap-3 text-sm text-ink-3">
          <span>登录设备加载失败</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void devicesQuery.refetch()}
          >
            重试
          </Button>
        </div>
      ) : devices.length === 0 ? (
        <p className="text-sm text-ink-3">暂无登录设备记录，下次登录后会出现在这里。</p>
      ) : (
        <ul className="divide-y divide-line">
          {devices.map((device) => (
            <li
              key={device.deviceId}
              className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">
                  {device.name || '未知设备'}
                  {device.current && (
                    <span className="ml-2 rounded bg-primary-soft px-1.5 py-0.5 text-xs font-medium text-primary">
                      本机
                    </span>
                  )}
                </p>
                <p className="mt-1 text-xs text-ink-3">
                  IP {device.ip || '—'}
                  {device.location ? ` · ${device.location}` : ''}
                  {device.lastSeen ? ` · 最后登录 ${formatDateTime(device.lastSeen)}` : ''}
                </p>
              </div>
              {!device.current && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setError('');
                    setPending(device);
                  }}
                >
                  下线
                </Button>
              )}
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
            <AlertDialogTitle>下线该设备</AlertDialogTitle>
            <AlertDialogDescription>
              {pending?.name || '该设备'} 将立即退出登录，需要重新登录才能继续使用。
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
                if (pending) revokeMutation.mutate(pending.deviceId);
              }}
            >
              {revokeMutation.isPending ? '下线中…' : '确认下线'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SectionCard>
  );
}
