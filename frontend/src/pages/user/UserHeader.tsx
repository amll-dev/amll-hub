import type { Ref } from 'react';
import { Link } from 'react-router-dom';
import { Cake, Pencil, UserRound } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { formatDate } from '@/lib/format';
import { GENDER_LABEL } from '@/lib/profile';
import type { PublicUserProfile } from '@/lib/types';

/**
 * 主页头部：头像 / 昵称 / 签名，整体叠在 banner 底部。
 * overlayText 为 true（有自定义背景图）时文字改用白色 + 投影，直接压在图片上。
 */
export function UserHeader({
  profile,
  anchorRef,
  overlayText = false,
}: {
  profile: PublicUserProfile;
  /** 头像行，供页面判断「是否已滚过头像」 */
  anchorRef?: Ref<HTMLDivElement>;
  /** 背景图上的文字用白色 */
  overlayText?: boolean;
}) {
  const initial = (profile.displayName || profile.name || '?').charAt(0).toUpperCase();

  const meta: { key: string; icon: typeof Cake; text: string }[] = [
    {
      key: 'birthday',
      icon: Cake,
      text: profile.birthday ? formatDate(profile.birthday) : '',
    },
    {
      key: 'gender',
      icon: UserRound,
      text: profile.gender === 'unknown' ? '' : GENDER_LABEL[profile.gender],
    },
  ].filter((m) => m.text !== '');

  const nameClass = overlayText ? 'text-white' : 'text-foreground';
  const subClass = overlayText ? 'text-white/80' : 'text-ink-3';
  const bioClass = overlayText ? 'text-white/90' : 'text-ink-2';
  // 图片内容不可控，白色文字加投影保证可读
  const shadowClass = overlayText ? 'drop-shadow-[0_1px_3px_rgba(0,0,0,0.55)]' : '';

  return (
    <div className="relative">
      <div ref={anchorRef} className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex min-w-0 items-end gap-4">
          <Avatar
            className={`h-24 w-24 shrink-0 ring-4 sm:h-28 sm:w-28 ${
              overlayText ? 'ring-white/70' : 'ring-background'
            }`}
          >
            {profile.avatar && <AvatarImage src={profile.avatar} alt="" />}
            <AvatarFallback className="text-3xl">{initial}</AvatarFallback>
          </Avatar>
          <div className={`min-w-0 pb-1 ${shadowClass}`}>
            <h1 className={`truncate text-2xl font-bold tracking-tight ${nameClass}`}>
              {profile.displayName || profile.name}
            </h1>
            <p className={`mt-0.5 truncate text-sm ${subClass}`}>@{profile.name}</p>
            {profile.bio ? (
              <p
                className={`mt-1.5 max-w-2xl whitespace-pre-line text-sm leading-relaxed ${bioClass}`}
              >
                {profile.bio}
              </p>
            ) : (
              profile.isSelf && (
                <p className={`mt-1.5 text-sm ${subClass}`}>
                  还没有个性签名，
                  <Link
                    to="/profile/info"
                    className={overlayText ? 'underline' : 'text-primary hover:underline'}
                  >
                    去写一句
                  </Link>
                </p>
              )
            )}
          </div>
        </div>

        {profile.isSelf && (
          <div className="pb-1">
            <Button asChild variant="secondary" size="sm">
              <Link to="/profile/info">
                <Pencil className="mr-1.5 h-3.5 w-3.5" />
                编辑资料
              </Link>
            </Button>
          </div>
        )}
      </div>

      {meta.length > 0 && (
        <div
          className={`mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs ${subClass} ${shadowClass}`}
        >
          {meta.map((m) => {
            const Icon = m.icon;
            return (
              <span key={m.key} className="inline-flex items-center gap-1">
                <Icon className="h-3.5 w-3.5" />
                {m.text}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
