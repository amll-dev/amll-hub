import { cn } from '@/lib/utils';
import type { UserRoleFlags } from '@/lib/types';

export function isStaffRole(roles?: Partial<UserRoleFlags> | null): boolean {
  return !!roles && (!!roles.isAdmin || !!roles.isReviewer);
}

/** 头像右下角认证 */
export function AvatarLightningBadge({
  label,
  className,
  size = 14,
}: {
  label: string;
  className?: string;
  size?: number;
}) {
  return (
    <span
      title={label}
      aria-label={label}
      style={{ width: size, height: size }}
      className={cn(
        'pointer-events-none absolute bottom-0 right-0 z-10 inline-flex translate-x-[15%] translate-y-[15%] select-none items-center justify-center rounded-full ring-2 ring-background',
        className
      )}
    >
      <img
        src="/blue-lightning.png"
        alt=""
        style={{ width: size, height: size }}
        className="rounded-full object-contain"
      />
    </span>
  );
}

export function roleLabelOf(isAdmin?: boolean, isReviewer?: boolean): string {
  if (isAdmin && isReviewer) return '管理员 · 审核员';
  if (isAdmin) return '管理员';
  if (isReviewer) return '审核员';
  return '';
}

/** 仅蓝闪电图标 */
export function LightningOnlyBadge({
  isAdmin,
  isReviewer,
  size = 12,
  className,
}: {
  isAdmin?: boolean;
  isReviewer?: boolean;
  size?: number;
  className?: string;
}) {
  if (!isAdmin && !isReviewer) return null;
  const label = roleLabelOf(isAdmin, isReviewer);
  return (
    <img
      src="/blue-lightning.png"
      alt={label}
      title={label}
      width={size}
      height={size}
      style={{ width: size, height: size }}
      className={cn('inline-block shrink-0 select-none rounded-full object-contain', className)}
    />
  );
}

/** 管理员 / 审核员身份标识 */
export function UserIdentityBadge({
  isAdmin,
  isReviewer,
  overlay = false,
  className,
}: {
  isAdmin?: boolean;
  isReviewer?: boolean;
  /** 叠在主页背景图上时使用白色半透明样式 */
  overlay?: boolean;
  className?: string;
}) {
  if (!isAdmin && !isReviewer) return null;
  const roles: { key: string; label: string }[] = [];
  if (isAdmin) roles.push({ key: 'admin', label: '管理员' });
  if (isReviewer) roles.push({ key: 'reviewer', label: '审核员' });

  return (
    <span className={cn('inline-flex shrink-0 flex-wrap items-center gap-1', className)}>
      {roles.map((role) => (
        <span
          key={role.key}
          title={role.label}
          className={cn(
            'inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-none',
            overlay
              ? 'border-white/35 bg-white/15 text-white backdrop-blur-sm'
              : 'border-line bg-surface-2 text-ink-2'
          )}
        >
          <img
            src="/blue-lightning.png"
            alt=""
            width={12}
            height={12}
            className="h-3 w-3 rounded-full object-contain"
          />
          {role.label}
        </span>
      ))}
    </span>
  );
}
