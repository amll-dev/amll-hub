import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import type { UserRoleFlags } from '@/lib/types';

const NO_ROLE: UserRoleFlags = { isAdmin: false, isReviewer: false };

/**
 * 查询某个站点用户的公开身份（管理员 / 审核员）。
 * enabled=false 用于调用方已直接拿到身份标识、无需再请求的场景。
 */
export function useUserRole(username?: string, enabled = true): UserRoleFlags {
  const { data } = useQuery({
    queryKey: queryKeys.userRole(username ?? ''),
    queryFn: async () => {
      if (!username) return NO_ROLE;
      const res = await api.getUserRoles([username]);
      return res.roles[username] ?? NO_ROLE;
    },
    enabled: enabled && !!username,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return data ?? NO_ROLE;
}
