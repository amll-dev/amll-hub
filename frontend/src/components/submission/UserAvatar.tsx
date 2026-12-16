import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { useUserRole } from '@/hooks/useUserRole';
import { AvatarLightningBadge, isStaffRole } from '@/components/user/UserIdentityBadge';
import { UserHoverCard } from '@/components/user/UserHoverCard';
import type { UserRoleFlags } from '@/lib/types';

/** 头像 */
export function UserAvatar({
  avatar: avatarUrl,
  name,
  size = 32,
  username,
  isAdmin,
  isReviewer,
}: {
  avatar?: string;
  name?: string;
  size?: number;
  /** 站点用户名 */
  username?: string;
  /** 调用方已持有身份标识时可直接传入，免去额外请求 */
  isAdmin?: boolean;
  isReviewer?: boolean;
}) {
  const initial = (name || '?').charAt(0).toUpperCase();
  const explicitRoles = isAdmin !== undefined || isReviewer !== undefined;
  const fetched = useUserRole(username, !explicitRoles && !!username);
  const roles: UserRoleFlags = explicitRoles
    ? { isAdmin: !!isAdmin, isReviewer: !!isReviewer }
    : fetched;
  const staff = isStaffRole(roles);
  const roleLabel =
    roles.isAdmin && roles.isReviewer ? '管理员 · 审核员' : roles.isAdmin ? '管理员' : '审核员';

  const badgeSize = size <= 16 ? 7 : size <= 20 ? 8 : size <= 28 ? 10 : size <= 44 ? 12 : 16;

  const avatarNode = (
    <span className="relative inline-flex shrink-0">
      <Avatar style={{ width: size, height: size }}>
        {avatarUrl && <AvatarImage src={avatarUrl} alt="" />}
        <AvatarFallback style={{ fontSize: size * 0.4 }}>{initial}</AvatarFallback>
      </Avatar>
      {staff && (
        <AvatarLightningBadge
          label={roleLabel}
          size={badgeSize}
          className={size <= 24 ? 'ring-1' : undefined}
        />
      )}
    </span>
  );

  return <UserHoverCard username={username}>{avatarNode}</UserHoverCard>;
}
