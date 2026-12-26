import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';

const EMPTY_COUNTS: Record<string, number> = {};

/**
 * 批量获取歌词播放量：按文件列表（内部排序去重）一次请求获取映射。
 * 用于搜索卡片 / 用户主页投稿列表等场景，避免每张卡片单独发请求。
 */
export function useLyricPlayCounts(files: string[]): Record<string, number> {
  // 以拼接串作为依赖，父组件每次渲染传新数组时也不会触发重复计算
  const fileKey = files
    .map((file) => file.trim())
    .filter(Boolean)
    .sort()
    .join('\n');
  const uniqueFiles = useMemo(
    () => (fileKey ? Array.from(new Set(fileKey.split('\n'))) : []),
    [fileKey]
  );

  const { data } = useQuery({
    queryKey: queryKeys.lyricPlayCounts(uniqueFiles),
    queryFn: async () => {
      // 后端单次最多接受 100 个文件名，超出时按 100 个一批分片请求后合并
      const chunks: string[][] = [];
      for (let i = 0; i < uniqueFiles.length; i += 100) {
        chunks.push(uniqueFiles.slice(i, i + 100));
      }
      const results = await Promise.all(chunks.map((chunk) => api.getLyricPlayCounts(chunk)));
      const counts: Record<string, number> = {};
      for (const result of results) {
        Object.assign(counts, result.counts);
      }
      return { counts };
    },
    enabled: uniqueFiles.length > 0,
    staleTime: 60_000,
  });

  return data?.counts ?? EMPTY_COUNTS;
}
