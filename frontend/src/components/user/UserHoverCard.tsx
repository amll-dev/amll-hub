import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { formatCount } from '@/lib/format';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { AvatarLightningBadge, isStaffRole, roleLabelOf } from './UserIdentityBadge';

function joinedDaysSince(input?: string): number | null {
  if (!input) return null;
  const t = Date.parse(input);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((Date.now() - t) / 86_400_000));
}

/**
 * 用户悬停卡片：
 * 悬停在头像或用户名上时展示封面、头像、昵称、身份、个性签名、统计与主页入口。
 * 资料按需加载，复用公开主页接口与 React Query 缓存，不额外请求。
 */
export function UserHoverCard({ username, children }: { username?: string; children: ReactNode }) {
  const name = username?.trim();
  const [open, setOpen] = useState(false);
  const [bannerFailed, setBannerFailed] = useState(false);

  const profileQuery = useQuery({
    queryKey: queryKeys.userProfile(name ?? ''),
    queryFn: () => api.getUserProfile(name!),
    enabled: !!name && open,
    staleTime: 60_000,
    retry: false,
  });
  const profile = profileQuery.data;

  useEffect(() => {
    setBannerFailed(false);
  }, [name, profile?.bannerKey]);

  if (!name) return <>{children}</>;

  const bannerUrl =
    profile && profile.bannerKey && !bannerFailed ? api.uploadFileUrl(profile.bannerKey) : '';
  const displayName = profile?.displayName || profile?.name || name;
  const initial = displayName.charAt(0).toUpperCase();
  const stats = profile?.stats ?? {};
  const totalCount = Object.values(stats).reduce((sum, v) => sum + (v ?? 0), 0);
  const approvedCount = stats.approved ?? 0;
  const joinedDays = joinedDaysSince(profile?.createdTime);
  const certRoles: string[] = [];
  if (profile?.isReviewer) certRoles.push('AMLL Hub 审核员');
  if (profile?.isAdmin) certRoles.push('AMLL Hub 管理员');

  return (
    <HoverCard open={open} onOpenChange={setOpen} openDelay={180} closeDelay={160}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent
        align="start"
        side="bottom"
        sideOffset={8}
        collisionPadding={8}
        className="z-[120] w-[336px] overflow-hidden rounded-xl border-line bg-card p-0 shadow-xl"
      >
        {profileQuery.isPending ? (
          <div aria-label="加载用户资料">
            <div className="amll-skeleton h-20 w-full rounded-none" />
            <div className="px-4 pb-4">
              <div className="amll-skeleton -mt-7 h-14 w-14 rounded-full" />
              <div className="amll-skeleton mt-3 h-4 w-28" />
              <div className="amll-skeleton mt-2 h-3 w-20" />
              <div className="amll-skeleton mt-3 h-3 w-full" />
              <div className="amll-skeleton mt-3 h-3 w-2/3" />
              <div className="amll-skeleton mt-4 h-8 w-24" />
            </div>
          </div>
        ) : !profile ? (
          <div className="p-4">
            <p className="truncate text-sm font-semibold text-foreground">@{name}</p>
            <p className="mt-1 text-xs text-ink-3">暂时无法加载该用户资料</p>
            <Button asChild size="sm" className="mt-3 h-8 px-4 text-xs">
              <Link to={`/user/${encodeURIComponent(name)}`} onClick={() => setOpen(false)}>
                查看主页
              </Link>
            </Button>
          </div>
        ) : (
          <>
            {/* 顶部封面 */}
            <div className="relative h-20 w-full overflow-hidden bg-surface-2">
              {bannerUrl ? (
                <img
                  src={bannerUrl}
                  alt=""
                  className="h-full w-full object-cover"
                  onError={() => setBannerFailed(true)}
                />
              ) : (
                <div className="h-full w-full bg-gradient-to-br from-primary/30 via-primary-tint to-surface-2 dark:from-primary/25 dark:via-primary/10 dark:to-background" />
              )}
            </div>

            <div className="px-4 pb-4">
              <div className="relative -mt-7 flex items-end justify-between">
                <div className="relative shrink-0">
                  <Avatar className="h-14 w-14 ring-4 ring-card">
                    {profile.avatar && <AvatarImage src={profile.avatar} alt={displayName} />}
                    <AvatarFallback className="text-lg">{initial}</AvatarFallback>
                  </Avatar>
                  {isStaffRole(profile) && (
                    <AvatarLightningBadge
                      label={roleLabelOf(profile.isAdmin, profile.isReviewer)}
                      size={16}
                    />
                  )}
                </div>
              </div>

              <div className="mt-2 flex min-w-0 items-center gap-1.5">
                <span className="truncate text-sm font-semibold text-foreground">
                  {displayName}
                </span>
              </div>
              <p className="mt-0.5 truncate text-xs text-ink-3">@{profile.name}</p>

              {profile.bio ? (
                <p className="mt-2 line-clamp-2 whitespace-pre-line text-xs leading-relaxed text-ink-2">
                  {profile.bio}
                </p>
              ) : (
                <p className="mt-2 text-xs text-ink-3">还没有填写个性签名</p>
              )}

              {/* 统计行 */}
              <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-ink-3">
                <span>
                  <strong className="mr-1 text-sm font-semibold text-foreground tabular-nums">
                    {formatCount(totalCount)}
                  </strong>
                  投稿
                </span>
                <span>
                  <strong className="mr-1 text-sm font-semibold text-foreground tabular-nums">
                    {formatCount(approvedCount)}
                  </strong>
                  已通过
                </span>
                <span>
                  加入{' '}
                  <strong className="mx-0.5 text-sm font-semibold text-foreground tabular-nums">
                    {joinedDays === null ? '—' : joinedDays}
                  </strong>
                  天
                </span>
              </div>

              {/* 身份认证行 */}
              {certRoles.length > 0 && (
                <div className="mt-2 flex items-start gap-1.5 text-xs leading-relaxed text-ink-2">
                  <img
                    src="/blue-lightning.png"
                    alt=""
                    width={14}
                    height={14}
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded-full object-contain"
                  />
                  <span className="min-w-0 break-words">
                    AMLL Hub 身份认证：{certRoles.join('、')}
                  </span>
                </div>
              )}

              <Button asChild size="sm" className="mt-3 h-8 px-5 text-xs">
                <Link
                  to={`/user/${encodeURIComponent(profile.name)}`}
                  onClick={() => setOpen(false)}
                >
                  查看主页
                </Link>
              </Button>
            </div>
          </>
        )}
      </HoverCardContent>
    </HoverCard>
  );
}
