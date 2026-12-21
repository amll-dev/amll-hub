import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  Loader2,
  LogIn,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { api } from '@/lib/api';
import type { PluginScopeInfo } from '@/lib/auth';
import { cn } from '@/lib/utils';
import { PageContainer } from '@/components/PageContainer';
import { Button } from '@/components/ui/button';

const pageCardClass = 'rounded-xl border border-line bg-card p-8 shadow-sm';
const narrowClass = 'mx-auto w-full max-w-[560px]';

function AuthHeader({
  tone,
  icon,
  title,
  description,
}: {
  tone: 'primary' | 'success' | 'muted' | 'error';
  icon: ReactNode;
  title: string;
  description?: string;
}) {
  const toneClass =
    tone === 'success'
      ? 'bg-green-50 text-green-600'
      : tone === 'error'
        ? 'bg-red-50 text-error'
        : tone === 'muted'
          ? 'bg-surface-2 text-ink-3'
          : 'bg-primary-soft text-primary';
  return (
    <div className="flex flex-col items-center text-center">
      <span
        className={`mb-4 flex h-14 w-14 items-center justify-center rounded-full ${toneClass} [&_svg]:h-7 [&_svg]:w-7`}
      >
        {icon}
      </span>
      <h1 className="text-xl font-bold tracking-tight text-foreground">{title}</h1>
      {description && <p className="mt-2 max-w-md text-sm text-ink-3">{description}</p>}
    </div>
  );
}

function ScopeList({ scopes }: { scopes: PluginScopeInfo[] }) {
  if (scopes.length === 0) return null;
  return (
    <ul className="mt-3 space-y-3 border-t border-line pt-3">
      {scopes.map((scope) => (
        <li key={scope.id} className="flex items-start gap-2.5">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">{scope.title}</p>
            <p className="mt-0.5 text-xs leading-relaxed text-ink-3">{scope.description}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

function AuthBadges() {
  return (
    <div className="mb-4 flex items-center justify-center gap-3">
      <span className="flex h-14 w-14 items-center justify-center rounded-full border border-line bg-card shadow-sm">
        <img
          src="/amll-ttml-tool-logo.png"
          alt=""
          width={38}
          height={38}
          className="h-[38px] w-[38px] rounded-lg object-contain"
        />
      </span>
      <span className="flex items-center gap-1.5" aria-hidden="true">
        <span className="w-4 border-t border-dashed border-line" />
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <Check className="h-3 w-3" strokeWidth={3} />
        </span>
        <span className="w-4 border-t border-dashed border-line" />
      </span>
      <span className="flex h-14 w-14 items-center justify-center rounded-full border border-line bg-card shadow-sm">
        <img
          src="/favicon.ico"
          alt=""
          width={40}
          height={40}
          className="h-10 w-10 rounded-lg object-cover"
        />
      </span>
    </div>
  );
}

/*  应用设备码授权页 */
export function PluginAuthPage() {
  const [searchParams] = useSearchParams();
  const code = (searchParams.get('code') ?? '').trim();
  const { user, loading: authLoading, openLogin } = useAuth();
  const [outcome, setOutcome] = useState<'idle' | 'approved' | 'denied'>('idle');
  const [actionError, setActionError] = useState('');
  const [permissionsOpen, setPermissionsOpen] = useState(false);

  const infoQuery = useQuery({
    queryKey: ['plugin-auth-request', code],
    queryFn: () => api.getPluginAuthRequest(code),
    enabled: code !== '',
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

  const approveMutation = useMutation({
    mutationFn: () => api.approvePluginAuth(code),
    onSuccess: () => {
      setActionError('');
      setOutcome('approved');
    },
    onError: (e) => setActionError(e instanceof Error ? e.message : '授权失败，请稍后重试'),
  });

  const denyMutation = useMutation({
    mutationFn: () => api.denyPluginAuth(code),
    onSuccess: () => {
      setActionError('');
      setOutcome('denied');
    },
    onError: (e) => setActionError(e instanceof Error ? e.message : '取消授权失败，请稍后重试'),
  });

  const busy = approveMutation.isPending || denyMutation.isPending;

  // 缺少授权码
  if (!code) {
    return (
      <PageContainer width="form">
        <div className={cn(narrowClass, pageCardClass)}>
          <AuthHeader
            tone="error"
            icon={<AlertCircle />}
            title="缺少授权码"
            description="请回到 AMLL TTML Tool 重新点击登录按钮发起授权，不要直接打开此页面。"
          />
        </div>
      </PageContainer>
    );
  }

  if (infoQuery.isPending) {
    return (
      <PageContainer width="form">
        <div className={cn(narrowClass, pageCardClass)}>
          <p className="flex items-center justify-center gap-2 py-8 text-sm text-ink-3">
            <Loader2 className="h-4 w-4 animate-spin" />
            正在读取授权请求…
          </p>
        </div>
      </PageContainer>
    );
  }

  if (infoQuery.isError) {
    return (
      <PageContainer width="form">
        <div className={cn(narrowClass, pageCardClass)}>
          <AuthHeader
            tone="error"
            icon={<AlertCircle />}
            title="加载授权请求失败"
            description={
              infoQuery.error instanceof Error ? infoQuery.error.message : '网络异常，请稍后重试'
            }
          />
          <div className="mt-5 flex justify-center">
            <Button type="button" variant="outline" onClick={() => void infoQuery.refetch()}>
              重试
            </Button>
          </div>
        </div>
      </PageContainer>
    );
  }

  const info = infoQuery.data;
  const status = outcome !== 'idle' ? outcome : info.status;
  const pluginName =
    info.pluginId === 'amllhub.auth' ? 'AMLL TTML Tool' : info.pluginName || '外部插件';

  if (status === 'expired') {
    return (
      <PageContainer width="form">
        <div className={cn(narrowClass, pageCardClass)}>
          <AuthHeader
            tone="error"
            icon={<AlertCircle />}
            title="授权请求已过期"
            description="该授权请求不存在或已过期（有效期 10 分钟），请回到 AMLL TTML Tool 重新点击登录。"
          />
        </div>
      </PageContainer>
    );
  }

  if (status === 'approved') {
    return (
      <PageContainer width="form">
        <div className={cn(narrowClass, pageCardClass)}>
          <AuthHeader
            tone="success"
            icon={<CheckCircle2 />}
            title="已授权"
            description="请返回 AMLL TTML Tool 完成登录。你可以安全的关闭此页面。"
          />
        </div>
      </PageContainer>
    );
  }

  if (status === 'denied') {
    return (
      <PageContainer width="form">
        <div className={cn(narrowClass, pageCardClass)}>
          <AuthHeader
            tone="muted"
            icon={<X />}
            title="已取消授权"
            description={`你已拒绝本次授权请求，${pluginName} 不会获得任何账号访问权限。可以关闭此页面返回 AMLL TTML Tool。`}
          />
        </div>
      </PageContainer>
    );
  }

  const scopes = info.scopes ?? [];
  const scopesSummary = scopes.map((scope) => scope.title).join('、');

  return (
    <PageContainer width="form">
      <div className={narrowClass}>
        <div className="flex flex-col items-center text-center">
          <AuthBadges />
          <h1 className="text-2xl font-bold tracking-tight text-foreground">授权 {pluginName}</h1>
        </div>

        <div className="mt-5 overflow-hidden rounded-xl border border-line bg-card shadow-sm">
          <div className="p-6">
            <div className="flex items-start gap-3">
              <img
                src="/amll-ttml-tool-logo.png"
                alt=""
                width={28}
                height={28}
                className="mt-0.5 h-7 w-7 shrink-0 rounded-md object-contain"
              />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground">{pluginName}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-ink-3">
                  希望访问你的{' '}
                  <span className="font-medium text-foreground">
                    {user ? user.name : 'AMLL Hub'}
                  </span>{' '}
                  账号
                </p>
              </div>
            </div>

            {scopes.length > 0 && (
              <div className="mt-4">
                <button
                  type="button"
                  aria-expanded={permissionsOpen}
                  onClick={() => setPermissionsOpen((open) => !open)}
                  className="flex w-full items-center gap-3 rounded-lg px-1 py-2 text-left transition-colors hover:bg-surface-1"
                >
                  <ShieldCheck className="h-5 w-5 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground">本插件权限</span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-ink-3">
                      {scopesSummary}
                    </span>
                  </span>
                  <ChevronDown
                    className={cn(
                      'h-4 w-4 shrink-0 text-primary transition-transform duration-300',
                      permissionsOpen && 'rotate-180'
                    )}
                  />
                </button>
                <div
                  className={cn(
                    'grid transition-[grid-template-rows,opacity] duration-300 ease-out',
                    permissionsOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
                  )}
                >
                  <div className="min-h-0 overflow-hidden">
                    <ScopeList scopes={scopes} />
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="border-t border-line p-5">
            {authLoading ? (
              <p className="flex items-center justify-center gap-2 py-2 text-sm text-ink-3">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在检查登录状态…
              </p>
            ) : !user ? (
              <div className="text-center">
                <p className="text-sm text-ink-2">
                  请先登录 AMLL Hub 账号，登录后即可在本页直接授权
                </p>
                <Button type="button" className="mt-3 w-full" onClick={() => openLogin()}>
                  <LogIn className="h-4 w-4" />
                  登录 AMLL Hub
                </Button>
                <p className="mt-3 text-xs text-ink-3">尚未注册？登录弹窗中可切换到注册账号</p>
              </div>
            ) : (
              <>
                {actionError && (
                  <p className="mb-3 flex items-start gap-1.5 text-sm text-error">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    {actionError}
                  </p>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-10 w-full"
                    disabled={busy}
                    onClick={() => {
                      setActionError('');
                      denyMutation.mutate();
                    }}
                  >
                    {denyMutation.isPending ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        取消中…
                      </>
                    ) : (
                      '取消'
                    )}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    className="h-10 w-full"
                    disabled={busy}
                    onClick={() => {
                      setActionError('');
                      approveMutation.mutate();
                    }}
                  >
                    {approveMutation.isPending ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        授权中…
                      </>
                    ) : (
                      '同意授权'
                    )}
                  </Button>
                </div>
                <p className="mt-3 text-center text-xs leading-relaxed text-ink-3">
                  授权后 AMLL TTML Tool 将自动完成登录
                </p>
              </>
            )}
          </div>
        </div>
      </div>
    </PageContainer>
  );
}
