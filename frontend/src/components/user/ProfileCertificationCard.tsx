import { cn } from '@/lib/utils';
import type { PublicUserProfile } from '@/lib/types';

/** 主页右栏身份认证卡 */
export function ProfileCertificationCard({
  profile,
  className,
}: {
  profile: PublicUserProfile;
  className?: string;
}) {
  if (!profile.isAdmin && !profile.isReviewer) return null;
  const roles: string[] = [];
  if (profile.isReviewer) roles.push('AMLL Hub 审核员');
  if (profile.isAdmin) roles.push('AMLL Hub 管理员');

  return (
    <div className={cn('rounded-lg border border-line bg-card p-4', className)}>
      <div className="flex items-center gap-1.5 text-base font-semibold text-foreground">
        <img
          src="/blue-lightning.png"
          alt=""
          width={18}
          height={18}
          className="h-[18px] w-[18px] shrink-0 rounded-full object-contain"
        />
        <span>AMLL Hub 身份认证</span>
      </div>
      <ul className="mt-2 space-y-1 pl-6 text-sm text-ink-2">
        {roles.map((role) => (
          <li key={role} className="leading-relaxed">
            {role}
          </li>
        ))}
      </ul>
    </div>
  );
}
