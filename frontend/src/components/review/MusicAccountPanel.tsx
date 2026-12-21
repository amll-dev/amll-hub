import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlertCircle,
  Check,
  Cookie,
  KeyRound,
  Loader2,
  LogOut,
  QrCode,
  RefreshCw,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';
import type {
  MusicAccountPlatform,
  MusicAccountQRCode,
  MusicAccountStatus,
  MusicQRState,
  QQMusicLoginType,
} from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
import { ListSkeleton } from '@/components/ui/Skeleton';

const PLATFORM_ORDER: MusicAccountPlatform[] = ['netease', 'qqmusic'];

const PLATFORM_META: Record<
  MusicAccountPlatform,
  {
    name: string;
    cookieHint: string;
    cookiePlaceholder: string;
  }
> = {
  netease: {
    name: '网易云音乐',
    cookieHint:
      '从已登录 music.163.com 的浏览器请求头中复制包含 MUSIC_U 的完整 Cookie',
    cookiePlaceholder: 'MUSIC_U=xxxx; __csrf=xxxx',
  },
  qqmusic: {
    name: 'QQ 音乐',
    cookieHint:
      '从已登录的 QQ 音乐客户端或网页请求头中复制包含 qm_keyst（或 qqmusic_key）与 uin 的完整 Cookie。',
    cookiePlaceholder: 'uin=xxxx; qm_keyst=xxxx; qqmusic_key=xxxx; ...',
  },
};

/** 扫码登录弹窗 */
function QRLoginDialog({
  platform,
  onClose,
  onLoggedIn,
}: {
  platform: MusicAccountPlatform;
  onClose: () => void;
  onLoggedIn: () => void;
}) {
  const meta = PLATFORM_META[platform];
  const [loginType, setLoginType] = useState<QQMusicLoginType>('qq');
  const [refreshSeed, setRefreshSeed] = useState(0);
  const [qr, setQr] = useState<MusicAccountQRCode | null>(null);
  const [qrLoading, setQrLoading] = useState(true);
  const [qrError, setQrError] = useState('');
  const [dataUrl, setDataUrl] = useState('');
  const [status, setStatus] = useState<MusicQRState>('waiting');
  const [scanned, setScanned] = useState<{ nickname?: string; avatarUrl?: string } | null>(null);
  const [pollError, setPollError] = useState('');

  // 获取二维码
  useEffect(() => {
    let cancelled = false;
    setQr(null);
    setDataUrl('');
    setQrLoading(true);
    setQrError('');
    setStatus('waiting');
    setScanned(null);
    setPollError('');
    api
      .createMusicAccountQR(platform, platform === 'qqmusic' ? loginType : undefined)
      .then((res) => {
        if (!cancelled) setQr(res);
      })
      .catch((err) => {
        if (!cancelled) setQrError(err instanceof Error ? err.message : '获取二维码失败');
      })
      .finally(() => {
        if (!cancelled) setQrLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [platform, loginType, refreshSeed]);

  // 渲染二维码图片
  useEffect(() => {
    if (!qr?.content) {
      setDataUrl('');
      return;
    }
    if (qr.content.startsWith('data:image')) {
      setDataUrl(qr.content);
      return;
    }
    let cancelled = false;
    void import('qrcode')
      .then((QRCode) =>
        QRCode.default.toDataURL(qr.content, {
          width: 208,
          margin: 1,
          color: { dark: '#1d1d1f', light: '#ffffff' },
        })
      )
      .then((url) => {
        if (!cancelled) setDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrError('生成二维码图片失败');
      });
    return () => {
      cancelled = true;
    };
  }, [qr?.content]);

  // 轮询扫码状态
  useEffect(() => {
    if (!qr?.key) return;
    let cancelled = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const res = await api.checkMusicAccountQR(platform, qr.key, qr.loginType);
        if (cancelled) return;
        setPollError('');
        if (res.state === 'success') {
          setStatus('success');
          setScanned({ nickname: res.nickname, avatarUrl: res.avatarUrl });
          toast.success(`${meta.name}登录成功`);
          onLoggedIn();
          timer = window.setTimeout(() => {
            if (!cancelled) onClose();
          }, 1000);
          return;
        }
        if (res.state === 'expired') {
          setStatus('expired');
          return;
        }
        if (res.state === 'scanned') {
          setStatus('scanned');
          setScanned({ nickname: res.nickname, avatarUrl: res.avatarUrl });
        }
        timer = window.setTimeout(() => void poll(), 1500);
      } catch (err) {
        if (cancelled) return;
        setPollError(err instanceof Error ? err.message : '查询登录状态失败');
        timer = window.setTimeout(() => void poll(), 3000);
      }
    };
    timer = window.setTimeout(() => void poll(), 600);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [platform, qr, meta.name, onLoggedIn, onClose]);

  const masked = status === 'scanned' || status === 'expired' || status === 'success';

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <QrCode className="h-4 w-4 text-primary" />
            扫码登录 · {meta.name}
          </DialogTitle>
          <DialogDescription>
            {platform === 'netease'
              ? '打开网易云音乐 App 扫一扫并确认登录'
              : loginType === 'wx'
                ? '打开微信扫一扫并确认登录'
                : '打开手机 QQ 扫一扫并确认登录'}
          </DialogDescription>
        </DialogHeader>

        {platform === 'qqmusic' && (
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              size="sm"
              variant={loginType === 'qq' ? 'default' : 'outline'}
              onClick={() => setLoginType('qq')}
              disabled={qrLoading}
            >
              QQ 扫码
            </Button>
            <Button
              type="button"
              size="sm"
              variant={loginType === 'wx' ? 'default' : 'outline'}
              onClick={() => setLoginType('wx')}
              disabled={qrLoading}
            >
              微信扫码
            </Button>
          </div>
        )}

        <div className="flex flex-col items-center gap-3 py-2">
          <div className="relative aspect-square w-52 rounded-lg border border-line bg-white p-3 shadow-sm">
            {dataUrl && (
              <img
                src={dataUrl}
                alt="登录二维码"
                width={208}
                height={208}
                className={cn(
                  'h-full w-full transition-opacity duration-300',
                  masked && 'opacity-15'
                )}
              />
            )}
            {(qrLoading || (!dataUrl && !qrError && !qr)) && (
              <div className="absolute inset-0 flex items-center justify-center">
                <Loader2 className="h-5 w-5 animate-spin text-ink-3" />
              </div>
            )}
            {!qrLoading && !dataUrl && qrError && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
                <AlertCircle className="h-5 w-5 text-error" />
                <p className="text-xs leading-relaxed text-error">{qrError}</p>
              </div>
            )}
            {status === 'scanned' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
                <span className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-full bg-white shadow-[0_2px_10px_rgba(0,0,0,0.08)]">
                  {scanned?.avatarUrl ? (
                    <img
                      src={scanned.avatarUrl}
                      alt=""
                      width={56}
                      height={56}
                      className="h-14 w-14 object-cover"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <Check className="h-7 w-7 text-primary" strokeWidth={2.5} />
                  )}
                </span>
                <div className="text-center leading-relaxed">
                  <p className="max-w-40 truncate text-xs font-medium text-ink-2">
                    {scanned?.nickname || '扫码成功'}
                  </p>
                  <p className="text-xs text-ink-2">请在手机上确认</p>
                </div>
              </div>
            )}
            {status === 'expired' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-white/80">
                <AlertCircle className="h-6 w-6 text-amber-600" />
                <p className="text-xs text-ink-2">二维码已过期</p>
              </div>
            )}
            {status === 'success' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
                <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white shadow-[0_2px_10px_rgba(0,0,0,0.08)]">
                  <Check className="h-7 w-7 text-primary" strokeWidth={2.5} />
                </span>
                <p className="text-xs font-medium text-ink-2">登录成功</p>
              </div>
            )}
          </div>

          {pollError && <p className="text-center text-xs text-error">状态查询失败：{pollError}</p>}

          {(status === 'expired' || qrError) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setRefreshSeed((seed) => seed + 1)}
            >
              <RefreshCw className="h-4 w-4" />
              刷新二维码
            </Button>
          )}

          <p className="text-center text-xs leading-relaxed text-ink-3">
            {platform === 'netease'
              ? '二维码有效期约 5 分钟，过期后请刷新'
              : '二维码有效期较短，过期后请刷新'}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Cookie 登录弹窗 */
function CookieLoginDialog({
  platform,
  onClose,
  onLoggedIn,
}: {
  platform: MusicAccountPlatform;
  onClose: () => void;
  onLoggedIn: () => void;
}) {
  const meta = PLATFORM_META[platform];
  const [cookie, setCookie] = useState('');
  const [error, setError] = useState('');

  const loginMutation = useMutation({
    mutationFn: (value: string) => api.loginMusicAccountWithCookie(platform, value),
    onSuccess: () => {
      toast.success(`${meta.name}登录成功`);
      onLoggedIn();
      onClose();
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Cookie 登录失败'),
  });

  const submit = () => {
    const value = cookie.trim();
    if (!value || loginMutation.isPending) return;
    setError('');
    loginMutation.mutate(value);
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !loginMutation.isPending) onClose();
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Cookie className="h-4 w-4 text-primary" />
            Cookie 登录 · {meta.name}
          </DialogTitle>
          <DialogDescription>保存前会先校验 Cookie 有效性，校验通过后立即生效</DialogDescription>
        </DialogHeader>

        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <p className="rounded-md border border-line bg-surface-2 p-3 text-xs leading-relaxed text-ink-2">
            {meta.cookieHint}
          </p>
          <Textarea
            value={cookie}
            onChange={(e) => {
              setCookie(e.target.value);
              if (error) setError('');
            }}
            placeholder={meta.cookiePlaceholder}
            rows={5}
            autoFocus
            spellCheck={false}
            className="font-mono text-xs"
          />
          {error && <p className="text-xs text-error">{error}</p>}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClose}
              disabled={loginMutation.isPending}
            >
              取消
            </Button>
            <Button type="submit" size="sm" disabled={!cookie.trim() || loginMutation.isPending}>
              {loginMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Cookie className="h-4 w-4" />
              )}
              登录
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** 单个音源账号卡片 */
function PlatformCard({
  platform,
  status,
  loggingOut,
  onLogout,
  onQRLogin,
  onCookieLogin,
}: {
  platform: MusicAccountPlatform;
  status?: MusicAccountStatus;
  loggingOut: boolean;
  onLogout: () => void;
  onQRLogin: () => void;
  onCookieLogin: () => void;
}) {
  const meta = PLATFORM_META[platform];
  const profile = status?.profile;
  const loggedIn = !!status?.loggedIn;
  const hasCredential = !!status?.hasCredential;

  return (
    <div className="rounded-lg border border-line bg-surface-2 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">
            {meta.name}
            {loggedIn ? (
              <Badge variant="success" className="rounded-full">
                已登录
              </Badge>
            ) : hasCredential ? (
              <Badge variant="warning" className="rounded-full">
                登录已失效
              </Badge>
            ) : (
              <Badge variant="secondary" className="rounded-full">
                未登录
              </Badge>
            )}
            {loggedIn && profile?.isVip && (
              <Badge variant="default" className="rounded-full bg-amber-500 text-white">
                VIP{profile.vipLevel ? ` Lv.${profile.vipLevel}` : ''}
              </Badge>
            )}
          </p>
          <div className="mt-2 flex items-center gap-2.5">
            {loggedIn && profile ? (
              <>
                {profile.avatarUrl ? (
                  <img
                    src={profile.avatarUrl}
                    alt={profile.nickname}
                    width={32}
                    height={32}
                    className="h-8 w-8 shrink-0 rounded-full border border-line object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line bg-card text-ink-3">
                    <UserRound className="h-4 w-4" />
                  </span>
                )}
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-foreground">
                    {profile.nickname || '未知昵称'}
                  </p>
                  <p className="mt-0.5 text-[11px] text-ink-3">UID：{profile.userId}</p>
                </div>
              </>
            ) : hasCredential ? (
              <>
                <AlertCircle className="h-4 w-4 shrink-0 text-amber-600" />
                <p className="text-xs leading-relaxed text-ink-2">
                  {status?.message || '当前凭据已失效，请重新登录'}
                </p>
              </>
            ) : (
              <>
                <AlertCircle className="h-4 w-4 shrink-0 text-ink-3" />
                <p className="text-xs leading-relaxed text-ink-2">
                  当前未登录，音源解析服务可能不可用；扫码或使用 Cookie 登录后即时生效。
                </p>
              </>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={onQRLogin} disabled={loggingOut}>
            <QrCode className="h-4 w-4" />
            扫码登录
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onCookieLogin}
            disabled={loggingOut}
          >
            <Cookie className="h-4 w-4" />
            Cookie 登录
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onLogout}
            disabled={!hasCredential || loggingOut}
            className="border-error/40 text-error hover:bg-error/10 hover:text-error"
          >
            {loggingOut ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <LogOut className="h-4 w-4" />
            )}
            退出登录
          </Button>
        </div>
      </div>
    </div>
  );
}

/** 音源账号管理面板 */
export function MusicAccountPanel() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const isAdmin = !!user?.isAdmin;

  const [qrPlatform, setQrPlatform] = useState<MusicAccountPlatform | null>(null);
  const [cookiePlatform, setCookiePlatform] = useState<MusicAccountPlatform | null>(null);
  const [logoutPlatform, setLogoutPlatform] = useState<MusicAccountPlatform | null>(null);

  const statusQuery = useQuery({
    queryKey: queryKeys.musicAccountStatus,
    queryFn: () => api.getMusicAccountStatus(),
    enabled: isAdmin,
    staleTime: 15_000,
  });

  const handleLoggedIn = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.musicAccountStatus });
  }, [queryClient]);

  const closeQR = useCallback(() => setQrPlatform(null), []);
  const closeCookie = useCallback(() => setCookiePlatform(null), []);

  const logoutMutation = useMutation({
    mutationFn: (platform: MusicAccountPlatform) => api.logoutMusicAccount(platform),
    onSuccess: (_data, platform) => {
      toast.success(`${PLATFORM_META[platform].name}已退出登录`);
      setLogoutPlatform(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.musicAccountStatus });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : '退出登录失败'),
  });

  // 接口本身是 RequireAdmin，这里只做界面兜底
  if (!isAdmin || !user) {
    return (
      <div className="flex min-h-[40vh] flex-col items-center justify-center text-center">
        <ShieldCheck className="h-10 w-10 text-ink-3" />
        <p className="mt-3 text-sm text-ink-3">需要超级管理员权限</p>
        <Link to="/" className="mt-4 text-sm text-primary hover:underline">
          返回首页
        </Link>
      </div>
    );
  }

  const data = statusQuery.data;
  const errorMsg =
    statusQuery.error instanceof Error
      ? statusQuery.error.message
      : statusQuery.error
        ? '加载失败'
        : '';
  const refreshing = statusQuery.isFetching;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-bold tracking-tight text-foreground">
            <KeyRound className="h-5 w-5 text-primary" />
            音源账号管理
          </h2>
          <p className="mt-1 text-xs text-ink-3">查看网易云音乐与 QQ 音乐的服务端登录状态</p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void statusQuery.refetch()}
          disabled={refreshing}
          className="border-line text-foreground hover:bg-surface-2"
        >
          <RefreshCw className={cn('h-4 w-4', refreshing && 'animate-spin')} />
          刷新状态
        </Button>
      </div>

      {statusQuery.isPending ? (
        <ListSkeleton rows={2} />
      ) : errorMsg ? (
        <div className="flex flex-col items-center gap-3 py-10 text-center">
          <AlertCircle className="h-6 w-6 text-error" />
          <p className="text-sm text-error">{errorMsg}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void statusQuery.refetch()}
          >
            重试
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          {PLATFORM_ORDER.map((platform) => (
            <PlatformCard
              key={platform}
              platform={platform}
              status={data?.[platform]}
              loggingOut={logoutMutation.isPending && logoutMutation.variables === platform}
              onLogout={() => setLogoutPlatform(platform)}
              onQRLogin={() => setQrPlatform(platform)}
              onCookieLogin={() => setCookiePlatform(platform)}
            />
          ))}
        </div>
      )}

      {qrPlatform && (
        <QRLoginDialog platform={qrPlatform} onClose={closeQR} onLoggedIn={handleLoggedIn} />
      )}
      {cookiePlatform && (
        <CookieLoginDialog
          platform={cookiePlatform}
          onClose={closeCookie}
          onLoggedIn={handleLoggedIn}
        />
      )}

      <AlertDialog
        open={logoutPlatform !== null}
        onOpenChange={(open) => {
          if (!open && !logoutMutation.isPending) setLogoutPlatform(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              确认退出{logoutPlatform ? PLATFORM_META[logoutPlatform].name : ''}账号？
            </AlertDialogTitle>
            <AlertDialogDescription>
              退出后将清空服务端保存的登录凭据，音源解析服务会进入未登录状态；需要使用时需重新扫码或使用
              Cookie 登录。s
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={logoutMutation.isPending}>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-error text-white hover:bg-error/90"
              disabled={logoutMutation.isPending}
              onClick={() => {
                if (logoutPlatform) logoutMutation.mutate(logoutPlatform);
              }}
            >
              {logoutMutation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              退出登录
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
