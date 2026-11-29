import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/hooks/useAuth';
import { api } from '@/lib/api';
import { normalizeUserPreferences } from '@/lib/preferences';
import { queryKeys } from '@/lib/query';
import type { UpdateUserPreferencesPayload, UserPreferences } from '@/lib/types';

/** 当前用户的个性化配置（未登录时不请求） */
export function useUserPreferences() {
  const { user } = useAuth();
  return useQuery({
    queryKey: queryKeys.userPreferences,
    queryFn: async () => normalizeUserPreferences(await api.getUserPreferences()),
    enabled: !!user,
    staleTime: 5 * 60_000,
  });
}

/** 更新个性化配置：成功后把完整结果写回缓存 */
export function useUpdateUserPreferences() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: UpdateUserPreferencesPayload) => api.updateUserPreferences(payload),
    onSuccess: (data) => {
      queryClient.setQueryData<UserPreferences>(
        queryKeys.userPreferences,
        normalizeUserPreferences(data)
      );
    },
  });
}

export type PreferenceSaveState = 'idle' | 'saving' | 'saved' | 'error';

/**
 * 防抖保存：同一批操作只发一次 PUT，不同分组（amll / editor）会合并进同一个请求。
 * 组件卸载时补一次，避免滑杆拖完立刻切页导致最后一次修改丢失。
 */
export function useDebouncedPreferenceSave(delay = 600) {
  const { mutate } = useUpdateUserPreferences();
  const [state, setState] = useState<PreferenceSaveState>('idle');
  const timerRef = useRef<number | null>(null);
  const pendingRef = useRef<UpdateUserPreferencesPayload | null>(null);

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const payload = pendingRef.current;
    pendingRef.current = null;
    if (!payload) return;
    setState('saving');
    mutate(payload, {
      onSuccess: () => setState('saved'),
      onError: () => setState('error'),
    });
  }, [mutate]);

  const schedule = useCallback(
    (patch: UpdateUserPreferencesPayload) => {
      pendingRef.current = { ...pendingRef.current, ...patch };
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(flush, delay);
    },
    [delay, flush]
  );

  useEffect(() => () => flush(), [flush]);

  return { schedule, state, flush };
}
