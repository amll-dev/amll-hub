import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import type { UserRoleFlags } from '@/lib/types';

const NO_ROLE: UserRoleFlags = { isAdmin: false, isReviewer: false };
/** 后端 /users/roles 单次最多接受 50 个用户名 */
const ROLE_BATCH_SIZE = 50;

interface RoleWaiter {
  resolve: (flags: UserRoleFlags) => void;
  reject: (reason?: unknown) => void;
}

// 同一轮渲染中所有头像/用户名请求先进入队列，下一个事件循环统一批量请求一次。
const pendingRoles = new Map<string, RoleWaiter[]>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function fetchUserRole(name: string): Promise<UserRoleFlags> {
  return new Promise((resolve, reject) => {
    const waiters = pendingRoles.get(name);
    if (waiters) {
      waiters.push({ resolve, reject });
    } else {
      pendingRoles.set(name, [{ resolve, reject }]);
    }
    if (flushTimer === null) {
      flushTimer = setTimeout(() => {
        flushTimer = null;
        void flushPendingRoles();
      }, 0);
    }
  });
}

async function flushPendingRoles() {
  const batch = Array.from(pendingRoles.entries());
  pendingRoles.clear();

  for (let i = 0; i < batch.length; i += ROLE_BATCH_SIZE) {
    const chunk = batch.slice(i, i + ROLE_BATCH_SIZE);
    const names = chunk.map(([name]) => name);
    try {
      const res = await api.getUserRoles(names);
      for (const [name, waiters] of chunk) {
        const flags = res.roles[name] ?? NO_ROLE;
        for (const waiter of waiters) waiter.resolve(flags);
      }
    } catch (err) {
      for (const [, waiters] of chunk) {
        for (const waiter of waiters) waiter.reject(err);
      }
    }
  }
}

/**
 * 查询某个站点用户的公开身份（管理员 / 审核员）。
 * 并发渲染的多个用户名会被合并成一次批量请求，再按名字分发结果。
 * enabled=false 用于调用方已直接拿到身份标识、无需再请求的场景。
 */
export function useUserRole(username?: string, enabled = true): UserRoleFlags {
  const { data } = useQuery({
    queryKey: queryKeys.userRole(username ?? ''),
    queryFn: () => (username ? fetchUserRole(username) : Promise.resolve(NO_ROLE)),
    enabled: enabled && !!username,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return data ?? NO_ROLE;
}
