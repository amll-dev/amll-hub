import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import type { SearchIpMatchResult } from '@/lib/types';

/** 批量匹配艺人对应的搜索 IP 团队 / 成员（与搜索页一致的展示） */
export function useSearchIpMatch(artists: string[]): SearchIpMatchResult | null {
  const names = useMemo(
    () => Array.from(new Set(artists.filter((name) => name.trim() !== ''))).sort(),
    [artists]
  );
  const { data } = useQuery({
    queryKey: queryKeys.searchIpMatch(names),
    queryFn: () => api.matchSearchIp(names),
    enabled: names.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return names.length > 0 ? (data ?? null) : null;
}
