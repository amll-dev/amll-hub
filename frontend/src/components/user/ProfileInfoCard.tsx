import { Link } from 'react-router-dom';
import { Cake, CalendarDays, Github, ShieldQuestion, UserRound } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatDate } from '@/lib/format';
import { GENDER_LABEL } from '@/lib/profile';
import type { PublicUserProfile } from '@/lib/types';
import { cn } from '@/lib/utils';

interface RowDef {
  key: string;
  icon: typeof UserRound;
  label: string;
  value: string;
  /** 空值时对本人也隐藏（用户无法自行补全的字段，如加入时间） */
  hideWhenEmpty?: boolean;
}

/** 右栏「个人资料」卡：公开字段 + 加入时间 */
export function ProfileInfoCard({
  profile,
  className,
}: {
  profile: PublicUserProfile;
  className?: string;
}) {
  const rows: RowDef[] = [
    { key: 'name', icon: UserRound, label: '用户名', value: profile.name },
    {
      key: 'birthday',
      icon: Cake,
      label: '生日',
      value: profile.birthday ? formatDate(profile.birthday) : '',
    },
    {
      key: 'gender',
      icon: ShieldQuestion,
      label: '性别',
      // 「保密」等于没填，按空值处理
      value: profile.gender === 'unknown' ? '' : GENDER_LABEL[profile.gender],
    },
    {
      key: 'joined',
      icon: CalendarDays,
      label: '加入时间',
      value: profile.createdTime ? formatDate(profile.createdTime) : '',
      hideWhenEmpty: true,
    },
  ];
  if (profile.githubLogin) {
    rows.splice(1, 0, {
      key: 'github',
      icon: Github,
      label: 'GitHub',
      value: `@${profile.githubLogin}`,
    });
  }

  return (
    <Card className={cn('gap-0 p-4', className)}>
      <CardHeader className="flex-row items-center justify-between gap-2 px-0">
        <CardTitle className="text-sm">个人资料</CardTitle>
        {profile.isSelf && (
          <Link
            to="/profile/info"
            className="text-xs text-ink-3 transition-colors hover:text-primary"
          >
            编辑资料
          </Link>
        )}
      </CardHeader>
      <CardContent className="px-0 pt-2.5">
        <dl className="divide-y divide-line">
          {rows.map((row) => {
            const empty = !row.value;
            // 访客视角省略空字段；本人视角显示「未填写」提示去补
            // （加入时间这类用户改不了的字段，本人视角也直接隐藏）
            if (empty && (!profile.isSelf || row.hideWhenEmpty)) return null;
            const Icon = row.icon;
            return (
              <div key={row.key} className="flex items-center justify-between gap-4 py-2">
                <dt className="flex shrink-0 items-center gap-1.5 text-xs text-ink-3">
                  <Icon className="h-3.5 w-3.5" />
                  {row.label}
                </dt>
                <dd
                  className={cn(
                    'min-w-0 truncate text-xs',
                    empty ? 'text-ink-3' : 'font-medium text-foreground'
                  )}
                >
                  {empty ? '未填写' : row.value}
                </dd>
              </div>
            );
          })}
        </dl>
      </CardContent>
    </Card>
  );
}
