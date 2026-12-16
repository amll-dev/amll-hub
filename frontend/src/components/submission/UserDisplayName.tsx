import { UserHoverCard } from '@/components/user/UserHoverCard';

/** 用户名展示 */
export function UserDisplayName({
  displayName,
  username,
}: {
  displayName?: string;
  username?: string;
}) {
  const showName = displayName || username || '匿名';
  const content = (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
      <span className="min-w-0 truncate">{showName}</span>
    </span>
  );
  return <UserHoverCard username={username}>{content}</UserHoverCard>;
}
