import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';

/** 用户名链接：跳转到该用户的公开主页；没有用户名时降级为普通文本 */
export function UserLink({
  username,
  children,
  className,
  title,
}: {
  username?: string;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  const name = username?.trim();
  if (!name) return <span className={className}>{children}</span>;
  return (
    <Link
      to={`/user/${encodeURIComponent(name)}`}
      title={title ?? `查看 @${name} 的主页`}
      className={cn(
        'transition-colors hover:text-primary hover:underline underline-offset-2',
        className
      )}
    >
      {children}
    </Link>
  );
}
