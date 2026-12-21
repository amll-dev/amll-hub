import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { useSearchContext } from '@/hooks/useSearchContext';
import { useLyricPlayCounts } from '@/hooks/useLyricPlayCounts';
import { api } from '@/lib/api';
import { listItem, staggerContainer } from '@/lib/motion';
import { SearchTabs } from '@/components/search/SearchTabs';
import { CommunitySearchList } from '@/components/search/CommunitySearchList';
import { LyricResultCard } from '@/components/search/LyricResultCard';
import { RelatedUsers, UserSearchList } from '@/components/search/UserSearchList';
import type { SearchIpMatchResult } from '@/lib/types';

// 结果区顶部的锚点 id，分页切换时滚到此位置
const RESULTS_ANCHOR_ID = 'search-results-anchor';

function Pagination() {
  const { page, pageSize, totalHits, loading, setPage } = useSearchContext();
  const totalPages = Math.max(1, Math.ceil(totalHits / pageSize));
  if (totalPages <= 1) return null;

  // 计算显示的页码窗口：当前页附近最多 5 个
  const win = 2;
  let start = Math.max(1, page - win);
  let end = Math.min(totalPages, page + win);
  // 靠近边界时扩展另一侧，保持窗口宽度
  if (end - start < win * 2) {
    if (start === 1) end = Math.min(totalPages, start + win * 2);
    else start = Math.max(1, end - win * 2);
  }
  const pages = Array.from({ length: end - start + 1 }, (_, i) => start + i);

  const btnBase =
    'inline-flex h-9 min-w-9 items-center justify-center rounded-md px-3 text-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
  const btnIdle = 'border border-input bg-card text-ink-2 hover:border-primary hover:text-primary';
  const btnActive = 'bg-primary text-primary-foreground';

  // 切页：触发请求 + 滚到结果区顶部
  const go = (p: number) => {
    setPage(p);
    requestAnimationFrame(() => {
      document
        .getElementById(RESULTS_ANCHOR_ID)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  return (
    <div className="mt-8 flex items-center justify-center gap-1.5">
      <button
        type="button"
        onClick={() => go(page - 1)}
        disabled={page <= 1 || loading}
        className={`${btnBase} ${btnIdle}`}
        aria-label="上一页"
      >
        <ChevronLeft className="h-4 w-4" />
      </button>

      {start > 1 && (
        <>
          <button
            type="button"
            onClick={() => go(1)}
            disabled={loading}
            className={`${btnBase} ${btnIdle}`}
          >
            1
          </button>
          {start > 2 && <span className="px-1 text-ink-3">…</span>}
        </>
      )}

      {pages.map((p) => (
        <button
          key={p}
          type="button"
          onClick={() => go(p)}
          disabled={loading}
          className={`${btnBase} ${p === page ? btnActive : btnIdle}`}
        >
          {p}
        </button>
      ))}

      {end < totalPages && (
        <>
          {end < totalPages - 1 && <span className="px-1 text-ink-3">…</span>}
          <button
            type="button"
            onClick={() => go(totalPages)}
            disabled={loading}
            className={`${btnBase} ${btnIdle}`}
          >
            {totalPages}
          </button>
        </>
      )}

      <button
        type="button"
        onClick={() => go(page + 1)}
        disabled={page >= totalPages || loading}
        className={`${btnBase} ${btnIdle}`}
        aria-label="下一页"
      >
        <ChevronRight className="h-4 w-4" />
      </button>
    </div>
  );
}

export function SearchResults() {
  const { hits, communityHits, loading, error, query, totalHits, tab, setTab, counts, userMore } =
    useSearchContext();
  const isUserTab = tab === 'user';
  const isCommunityTab = tab === 'community';
  const [ipMatch, setIpMatch] = useState<SearchIpMatchResult | null>(null);
  const playCounts = useLyricPlayCounts(hits.map((hit) => hit.rawLyricFile));

  // 当 hits 变化时，收集所有 artists 去重并请求 IP 匹配
  useEffect(() => {
    if (hits.length === 0) {
      setIpMatch(null);
      return;
    }
    const artistSet = new Set<string>();
    for (const hit of hits) {
      for (const artist of hit.artists) {
        artistSet.add(artist);
      }
    }
    if (artistSet.size === 0) {
      setIpMatch(null);
      return;
    }
    let cancelled = false;
    api
      .matchSearchIp(Array.from(artistSet))
      .then((result) => {
        if (!cancelled) setIpMatch(result);
      })
      .catch(() => {
        // 匹配失败不影响搜索结果展示
      });
    return () => {
      cancelled = true;
    };
  }, [hits]);

  const showSkeleton = loading || (hits.length === 0 && totalHits > 0);

  return (
    <motion.section
      initial="hidden"
      animate="show"
      variants={staggerContainer}
      className="mx-auto max-w-[1200px] px-6 py-12"
    >
      {/* 分页切换的滚动锚点：scroll-mt 预留顶栏高度，避免贴顶 */}
      <div id={RESULTS_ANCHOR_ID} className="scroll-mt-20" />

      {/* 搜索范围 Tab */}
      <SearchTabs value={tab} onChange={setTab} counts={counts} userMore={userMore} />

      <div className="mb-6 mt-6 flex flex-wrap items-center gap-2">
        <h2 className="text-2xl font-bold tracking-tight">搜索结果</h2>
        {loading && !isUserTab && <Loader2 className="h-4 w-4 animate-spin text-ink-3" />}
        <p className="mt-1 text-sm text-ink-2">
          “{query}” {isUserTab ? '的用户匹配' : loading ? '搜索中…' : `共 ${totalHits} 条`}
        </p>
      </div>

      {isUserTab ? (
        <UserSearchList q={query} />
      ) : isCommunityTab ? (
        <CommunitySearchList hits={communityHits} loading={loading} error={error} />
      ) : error ? (
        <p className="py-12 text-center text-sm text-error">{error}</p>
      ) : showSkeleton ? (
        <div className="space-y-2">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="amll-skeleton h-20 w-full rounded-md" />
          ))}
        </div>
      ) : hits.length === 0 ? (
        <div className="py-16 text-center">
          <p className="text-ink-2">未找到匹配结果</p>
          <p className="mt-2 text-sm text-ink-3">
            尝试更换关键词，或在「请愿」区为这首歌发起歌词请求。
          </p>
        </div>
      ) : (
        <ul className="space-y-2">
          {hits.map((hit) => (
            <motion.li key={hit.id} variants={listItem}>
              <LyricResultCard
                hit={hit}
                ipMatch={ipMatch}
                playCount={hit.rawLyricFile ? playCounts[hit.rawLyricFile] : undefined}
              />
            </motion.li>
          ))}
        </ul>
      )}

      {!isUserTab && <Pagination />}
      {tab === 'all' && <RelatedUsers q={query} />}
    </motion.section>
  );
}
