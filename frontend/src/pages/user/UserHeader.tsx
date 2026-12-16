import type { ReactNode, Ref } from 'react';
import { Pencil } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { AvatarLightningBadge, isStaffRole } from '@/components/user/UserIdentityBadge';
import { cn } from '@/lib/utils';
import type { PublicUserProfile } from '@/lib/types';

/**
 * 主页头部：头像 / 昵称 / 签名，整体压在 banner 底部，头像完全位于背景图内。
 * overlayText 为 true（有自定义背景图）时文字改用白色 + 投影，直接压在图片上。
 */
export function UserHeader({
  profile,
  anchorRef,
  overlayText = false,
  readOnly = false,
  actions,
  onEditBio,
}: {
  profile: PublicUserProfile;
  /** 头像行，供页面判断「是否已滚过头像」 */
  anchorRef?: Ref<HTMLDivElement>;
  /** 背景图上的文字用白色 */
  overlayText?: boolean;
  /** 本人预览访客视角时隐藏「去写一句」等本人入口 */
  readOnly?: boolean;
  /** 横幅右下角操作区（视角切换 / 装扮） */
  actions?: ReactNode;
  /** 本人点击「编辑签名」：页内弹窗编辑，不跳转 */
  onEditBio?: () => void;
}) {
  const initial = (profile.displayName || profile.name || '?').charAt(0).toUpperCase();
  const canEditBio = profile.isSelf && !readOnly && !!onEditBio;

  const nameClass = overlayText ? 'text-white' : 'text-foreground';
  const subClass = overlayText ? 'text-white/75' : 'text-ink-3';
  const bioClass = overlayText ? 'text-white/90' : 'text-ink-2';
  // 图片内容不可控，白色文字加投影保证可读
  const shadowClass = overlayText ? 'drop-shadow-[0_1px_3px_rgba(0,0,0,0.55)]' : '';

  return (
    <div ref={anchorRef} className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex min-w-0 items-end gap-4">
        <div className="relative shrink-0">
          <Avatar
            className={cn(
              'h-16 w-16 shrink-0 ring-4 sm:h-20 sm:w-20',
              overlayText ? 'ring-white/80' : 'ring-background'
            )}
          >
            {profile.avatar && <AvatarImage src={profile.avatar} alt="" />}
            <AvatarFallback className="text-xl">{initial}</AvatarFallback>
          </Avatar>
          {isStaffRole(profile) && (
            <AvatarLightningBadge
              label={
                profile.isAdmin && profile.isReviewer
                  ? '管理员 · 审核员'
                  : profile.isAdmin
                    ? '管理员'
                    : '审核员'
              }
              className={overlayText ? 'ring-white/80' : undefined}
              size={16}
            />
          )}
        </div>

        <div className={cn('min-w-0', shadowClass)}>
          <h1 className={cn('truncate text-lg font-bold tracking-tight', nameClass)}>
            {profile.displayName || profile.name}
          </h1>
          <p className={cn('mt-0.5 truncate text-xs', subClass)}>@{profile.name}</p>
          {profile.bio ? (
            <div className="mt-1 flex min-w-0 items-start gap-1.5">
              <p
                className={cn(
                  'line-clamp-1 max-w-2xl whitespace-pre-line text-sm leading-relaxed sm:line-clamp-2',
                  bioClass
                )}
              >
                {profile.bio}
              </p>
              {canEditBio && (
                <button
                  type="button"
                  onClick={() => onEditBio?.()}
                  aria-label="编辑个性签名"
                  title="编辑个性签名"
                  className={cn(
                    'mt-0.5 shrink-0 rounded p-0.5 transition-colors',
                    overlayText
                      ? 'text-white/70 hover:bg-white/20 hover:text-white'
                      : 'text-ink-3 hover:bg-surface-2 hover:text-primary'
                  )}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ) : (
            canEditBio && (
              <p className={cn('mt-1 text-xs', subClass)}>
                还没有个性签名，
                <button
                  type="button"
                  onClick={() => onEditBio?.()}
                  className={cn(
                    'font-medium',
                    overlayText ? 'underline' : 'text-primary hover:underline'
                  )}
                >
                  去写一句
                </button>
              </p>
            )
          )}
        </div>
      </div>

      {actions && <div className="shrink-0">{actions}</div>}
    </div>
  );
}
