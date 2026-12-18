import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { Clock, Eye, Github, Hash, Loader2, Music, Play, User } from 'lucide-react';
import { api } from '@/lib/api';
import { useNotFoundRanking } from '@/hooks/useNotFoundRanking';
import { usePlayer } from '@/hooks/usePlayer';
import { formatNumber, formatRelativeTime } from '@/lib/format';
import { qmCoverProxy } from '@/lib/qm';
import { listItem, staggerContainer } from '@/lib/motion';
import { queryKeys } from '@/lib/query';
import type {
  LyricPlayPeriod,
  LyricPlayRankingItem,
  MusicPlatform,
  NotFoundRankingItem,
  SearchHit,
} from '@/lib/types';
import { ListPagination } from '@/components/ui/list-pagination';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { PageContainer } from '@/components/PageContainer';
import { EmptyState } from '@/components/ui/EmptyState';

// 服务端真分页：每页条数即请求 limit，offset 由页码推导，total 来自后端全量命中数
const PAGE_SIZE = 20;

const DAYS_OPTIONS = [1, 3, 7] as const;

type RankingTab = 'lyrics' | 'not-found';

const RANKING_TABS: { value: RankingTab; label: string }[] = [
  { value: 'lyrics', label: '歌词播放排行' },
  { value: 'not-found', label: '无歌词排行' },
];

const PERIOD_OPTIONS: { value: LyricPlayPeriod; label: string }[] = [
  { value: 'day', label: '日榜' },
  { value: 'week', label: '周榜' },
  { value: 'month', label: '月榜' },
  { value: 'total', label: '总榜' },
];

// 三态按钮基础样式
const btnBase =
  'inline-flex h-9 items-center justify-center rounded-md px-3 text-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const btnIdle = 'border border-input bg-card text-ink-2 hover:border-primary hover:text-primary';
const btnActive = 'bg-primary text-primary-foreground';

export function Ranking() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab: RankingTab = searchParams.get('tab') === 'not-found' ? 'not-found' : 'lyrics';

  const setTab = (next: RankingTab) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'not-found') params.set('tab', next);
    else params.delete('tab');
    setSearchParams(params, { replace: true });
  };

  return (
    <PageContainer width="sm">
      <div id="ranking-anchor" className="-mt-20 pt-20" />

      {/* 标题区 */}
      <div className="mb-5">
        <h1 className="text-3xl font-bold tracking-tight">排行榜</h1>
        <p className="mt-2 text-sm text-ink-2">歌词播放热度与未找到歌词的歌曲请求排行</p>
      </div>

      {/* 榜单切换（下划线滑动指示条） */}
      <div
        className="mb-6 flex items-center gap-1 border-b border-line"
        role="tablist"
        aria-label="排行榜类型"
      >
        {RANKING_TABS.map((t) => {
          const active = tab === t.value;
          return (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.value)}
              className={`relative inline-flex items-center justify-center px-4 py-2 text-sm font-medium transition-colors ${
                active ? 'text-primary' : 'text-ink-2 hover:text-foreground'
              }`}
            >
              {t.label}
              {active && (
                <motion.span
                  layoutId="ranking-tab-indicator"
                  className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-primary"
                  transition={{ type: 'spring', stiffness: 500, damping: 38 }}
                />
              )}
            </button>
          );
        })}
      </div>

      {tab === 'lyrics' ? <LyricsPlayRanking /> : <NotFoundRanking />}
    </PageContainer>
  );
}

/** 歌词播放排行榜 */
function LyricsPlayRanking() {
  const [period, setPeriod] = useState<LyricPlayPeriod>('week');
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState<string | null>(null);

  const { data, isPending, error, refetch } = useQuery({
    queryKey: queryKeys.lyricPlayRanking(period, page, PAGE_SIZE),
    queryFn: () => api.getLyricPlayRanking({ period, page, pageSize: PAGE_SIZE }),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

  const items = useMemo(() => data?.items ?? [], [data]);
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  useEffect(() => {
    if (data && page > totalPages) setPage(totalPages);
  }, [data, page, totalPages]);

  const changePeriod = (p: LyricPlayPeriod) => {
    setPeriod(p);
    setPage(1);
  };

  const goPage = (p: number) => {
    setPage(p);
    requestAnimationFrame(() => {
      document
        .getElementById('ranking-anchor')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 2500);
  };

  return (
    <>
      {/* 周期切换 */}
      <div className="mb-6 flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-2">
          <span className="text-sm text-ink-3">时间</span>
          <div className="flex gap-1.5">
            {PERIOD_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => changePeriod(option.value)}
                className={`${btnBase} ${period === option.value ? btnActive : btnIdle}`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {notice && (
        <div className="mb-4 rounded-md border border-line bg-surface-2 px-4 py-2 text-sm text-ink-2">
          {notice}
        </div>
      )}

      {isPending ? (
        <RankingSkeleton />
      ) : error ? (
        <div className="py-16 text-center">
          <p className="text-error">{error instanceof Error ? error.message : '加载失败'}</p>
          <button
            type="button"
            onClick={() => void refetch()}
            className={`${btnBase} ${btnIdle} mt-4`}
          >
            重试
          </button>
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title="暂无播放排行数据"
          description="还没有人获取过歌词，快去搜索并播放一首吧"
        />
      ) : (
        <>
          <motion.ol
            key={`${period}-${page}`}
            initial="hidden"
            animate="show"
            variants={staggerContainer}
            className="divide-y divide-line rounded-lg border border-line bg-card"
          >
            {items.map((item) => (
              <motion.li key={`${item.groupId}-${item.rank}`} variants={listItem}>
                <LyricPlayRankingRow item={item} onNotice={showNotice} />
              </motion.li>
            ))}
          </motion.ol>

          <ListPagination
            page={page}
            totalPages={totalPages}
            onPageChange={goPage}
            className="mt-8"
          />

          <p className="mt-4 text-center text-xs text-ink-3">
            共 {total.toLocaleString('zh-CN')} 首（最多展示前 100 名）· 第 {page} / {totalPages} 页
          </p>
        </>
      )}
    </>
  );
}

/** 歌词播放排行单行 */
function LyricPlayRankingRow({
  item,
  onNotice,
}: {
  item: LyricPlayRankingItem;
  onNotice: (msg: string) => void;
}) {
  const title = item.musicNames.length > 0 ? item.musicNames.join(' / ') : '未知歌曲';
  const lyricHref = `/lyric/${encodeURIComponent(item.rawLyricFile)}`;
  const authorName = item.ttmlAuthorGithubLogin || item.ttmlAuthorGithub || '';
  const authorNode = item.ttmlAuthorUsername ? (
    <Link
      to={`/user/${encodeURIComponent(item.ttmlAuthorUsername)}`}
      title={`查看 @${item.ttmlAuthorUsername} 的主页`}
      className="hover:text-primary hover:underline"
    >
      {authorName}
    </Link>
  ) : (
    <span>{authorName}</span>
  );

  return (
    <div className="flex items-center gap-4 p-4 transition-colors hover:bg-surface-2">
      <span
        className={`min-w-8 shrink-0 text-center text-2xl font-bold tabular-nums ${
          item.rank === 1 ? 'text-primary' : item.rank <= 3 ? 'text-foreground' : 'text-ink-3'
        }`}
      >
        {item.rank}
      </span>

      <LyricRankingCover item={item} />

      <div className="min-w-0 flex-1">
        <Link
          to={lyricHref}
          className="block truncate font-medium text-foreground hover:text-primary"
        >
          {title}
        </Link>
        {item.artists.length > 0 && (
          <div className="flex items-center gap-1 truncate text-sm text-ink-2">
            <User className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{item.artists.join(' / ')}</span>
          </div>
        )}
        {authorName && (
          <div className="flex items-center gap-1 truncate text-xs text-ink-3">
            <Github className="h-3 w-3 shrink-0" />
            {authorNode}
          </div>
        )}
        <div className="mt-0.5 text-xs text-ink-3 sm:hidden">
          {formatNumber(item.playCount)} 次播放
        </div>
      </div>

      <div className="hidden shrink-0 flex-col items-end gap-1 sm:flex">
        <span className="text-sm font-medium tabular-nums text-foreground">
          {formatNumber(item.playCount)} 次播放
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <LyricPlayButton item={item} onNotice={onNotice} />
        <SimpleTooltip label="查看歌词">
          <Link
            to={lyricHref}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-surface-2 hover:text-primary"
            aria-label="查看歌词"
          >
            <Eye className="h-4 w-4" />
          </Link>
        </SimpleTooltip>
      </div>
    </div>
  );
}

/** 歌词播放排行封面：通过平台 ID 懒加载在线歌曲封面，无封面时显示占位 */
function LyricRankingCover({ item }: { item: LyricPlayRankingItem }) {
  const [failed, setFailed] = useState(false);
  const source = useMemo(() => {
    const ncm = item.platformIds?.ncm?.[0];
    if (ncm) return { platform: 'ncm' as const, id: ncm };
    const qq = item.platformIds?.qq?.[0];
    if (qq) return { platform: 'qq' as const, id: qq };
    return null;
  }, [item.platformIds]);

  const { data } = useQuery({
    queryKey: queryKeys.lyricRankingCover(source?.platform ?? '', source?.id ?? ''),
    queryFn: () => api.getOnlineSong(source!.platform, source!.id),
    enabled: !!source && !failed,
    staleTime: 24 * 60 * 60 * 1000,
    retry: false,
  });

  const cover = data?.coverUrl ? qmCoverProxy(data.coverUrl) : '';
  if (!cover || failed) {
    return (
      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded bg-surface-2">
        <Music className="h-5 w-5 text-ink-3" />
      </div>
    );
  }
  return (
    <img
      src={cover}
      alt=""
      width={48}
      height={48}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className="h-12 w-12 shrink-0 rounded object-cover"
    />
  );
}

/** 将排行项转为播放器可用的 SearchHit（播放时获取歌词同样计入播放量） */
function rankingItemToHit(item: LyricPlayRankingItem): SearchHit {
  return {
    id: `lyric_${item.songId}`,
    musicNames: item.musicNames,
    artists: item.artists,
    albums: item.albums,
    platformIds: item.platformIds ?? {},
    rawLyricFile: item.rawLyricFile,
    wordCount: item.wordCount,
    lineCount: item.lineCount,
    commitTimestamp: item.commitTimestamp ?? null,
    ttmlAuthorGithub: item.ttmlAuthorGithub,
    ttmlAuthorGithubLogin: item.ttmlAuthorGithubLogin,
    ttmlAuthorUsername: item.ttmlAuthorUsername,
  };
}

/** 歌词播放排行播放按钮 */
function LyricPlayButton({
  item,
  onNotice,
}: {
  item: LyricPlayRankingItem;
  onNotice: (msg: string) => void;
}) {
  const { playHit, loading: playerLoading, track } = usePlayer();
  const hit = useMemo(() => rankingItemToHit(item), [item]);
  const canPlay =
    (item.platformIds?.ncm?.length ?? 0) > 0 || (item.platformIds?.qq?.length ?? 0) > 0;
  const isCurrent = track?.hit?.id === hit.id;

  const handleClick = () => {
    if (playerLoading) return;
    if (!canPlay) {
      onNotice('该歌曲没有关联的网易云或 QQ 音乐 ID，无法播放');
      return;
    }
    void playHit(hit);
  };

  return (
    <SimpleTooltip label={isCurrent ? '正在播放' : '播放'}>
      <button
        type="button"
        onClick={handleClick}
        disabled={playerLoading}
        className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors disabled:opacity-50 ${
          isCurrent
            ? 'bg-primary-tint text-primary'
            : 'text-ink-3 hover:bg-surface-2 hover:text-primary'
        }`}
      >
        {playerLoading && isCurrent ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Play className="h-4 w-4" />
        )}
      </button>
    </SimpleTooltip>
  );
}

/** 无歌词排行榜（原有榜单） */
function NotFoundRanking() {
  const [days, setDays] = useState<number>(7);
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState<string | null>(null);

  const { data, loading, error, refresh } = useNotFoundRanking({
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
    days,
  });

  // 用 useMemo 稳定 items 引用；服务端已按 offset/limit 返回本页数据，无需前端切片
  const items = useMemo(() => data?.items ?? [], [data]);
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // 榜单每周清空或数据减少后，当前页可能越界，自动收回
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  // 切换过滤条件后回到第一页
  const changeDays = (d: number) => {
    setDays(d);
    setPage(1);
  };

  const goPage = (p: number) => {
    setPage(p);
    requestAnimationFrame(() => {
      document
        .getElementById('ranking-anchor')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 2500);
  };

  return (
    <>
      {/* 过滤区 */}
      <div className="mb-6 flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-2">
          <span className="text-sm text-ink-3">时间</span>
          <div className="flex gap-1.5">
            {DAYS_OPTIONS.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => changeDays(d)}
                className={`${btnBase} ${days === d ? btnActive : btnIdle}`}
              >
                {d === 7 ? '本周' : `${d} 天`}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 瞬时提示 */}
      {notice && (
        <div className="mb-4 rounded-md border border-line bg-surface-2 px-4 py-2 text-sm text-ink-2">
          {notice}
        </div>
      )}

      {/* 内容区 */}
      {loading ? (
        <RankingSkeleton />
      ) : error ? (
        <div className="py-16 text-center">
          <p className="text-error">{error}</p>
          <button
            type="button"
            onClick={() => void refresh()}
            className={`${btnBase} ${btnIdle} mt-4`}
          >
            重试
          </button>
        </div>
      ) : items.length === 0 ? (
        <EmptyState title="暂无排行榜数据" description="换个时间范围试试" />
      ) : (
        <>
          {/* 用 animate 而非 whileInView：榜单是页面主体，无需等滚动进入视口；
              且 whileInView + once:true 不会把已完成的 show 变体传播给后挂载的子节点，
              切换时间范围后新出现的行会永久停在 opacity:0 */}
          <motion.ol
            key={`${days}-${page}`}
            initial="hidden"
            animate="show"
            variants={staggerContainer}
            className="divide-y divide-line rounded-lg border border-line bg-card"
          >
            {items.map((item, idx) => {
              const rank = (page - 1) * PAGE_SIZE + idx + 1;
              return (
                <motion.li
                  key={`${item.platform}:${item.platformId}`}
                  variants={listItem}
                  className="flex items-center gap-4 p-4 transition-colors hover:bg-surface-2"
                >
                  <span
                    className={`min-w-8 shrink-0 text-center text-2xl font-bold tabular-nums ${
                      rank === 1 ? 'text-primary' : 'text-ink-3'
                    }`}
                  >
                    {rank}
                  </span>

                  <Cover cover={item.cover} />

                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{item.songName || '未知歌曲'}</div>
                    {item.artists.length > 0 && (
                      <div className="truncate text-sm text-ink-2">{item.artists.join(' / ')}</div>
                    )}
                    <div className="truncate text-xs text-ink-3">
                      <Hash className="mr-1 inline h-3 w-3" />
                      {item.platform}:{item.platformId}
                    </div>
                  </div>

                  <div className="hidden shrink-0 flex-col items-end gap-1 sm:flex">
                    <span className="text-sm text-ink-2">
                      {item.requestCount.toLocaleString('zh-CN')} 次请求
                    </span>
                    {item.lastSeenAt && (
                      <span className="flex items-center gap-1 text-xs text-ink-3">
                        <Clock className="h-3 w-3" />
                        {formatRelativeTime(item.lastSeenAt)}
                      </span>
                    )}
                  </div>

                  <PlayButton item={item} onUnsupported={() => showNotice('暂不支持该平台播放')} />
                </motion.li>
              );
            })}
          </motion.ol>

          {/* 分页：真分页下页数可能很多，改用带页码窗口收敛的通用分页条 */}
          <ListPagination
            page={page}
            totalPages={totalPages}
            onPageChange={goPage}
            className="mt-8"
          />

          <p className="mt-4 text-center text-xs text-ink-3">
            共 {total.toLocaleString('zh-CN')} 首 · 第 {page} / {totalPages} 页
          </p>
        </>
      )}
    </>
  );
}

/** 封面：有图显示图片，无图占位 */
function Cover({ cover }: { cover: string }) {
  const [failed, setFailed] = useState(false);
  if (!cover || failed) {
    return (
      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded bg-surface-2">
        <Music className="h-5 w-5 text-ink-3" />
      </div>
    );
  }
  return (
    <img
      src={cover}
      alt=""
      width={48}
      height={48}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className="h-12 w-12 shrink-0 rounded object-cover"
    />
  );
}

/** 播放按钮 */
function PlayButton({
  item,
  onUnsupported,
}: {
  item: NotFoundRankingItem;
  onUnsupported: () => void;
}) {
  const { playNcmSong, loading: playerLoading, track } = usePlayer();
  const canPlay = item.platform === 'ncm' || item.platform === 'qq';
  const isCurrent =
    canPlay && track?.ncmSongId === item.platformId && (track?.platform ?? 'ncm') === item.platform;

  const handleClick = () => {
    if (playerLoading) return;
    if (!canPlay) {
      onUnsupported();
      return;
    }
    void playNcmSong(item.platformId, {
      name: item.songName,
      artists: item.artists.join(' / '),
      cover: item.cover ? qmCoverProxy(item.cover) : undefined,
      platform: item.platform as MusicPlatform,
      skipTtml: true,
    });
  };

  return (
    <SimpleTooltip label={isCurrent ? '正在播放' : '播放'}>
      <button
        type="button"
        onClick={handleClick}
        disabled={playerLoading}
        className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors disabled:opacity-50 ${
          isCurrent
            ? 'bg-primary-tint text-primary'
            : 'text-ink-3 hover:bg-surface-2 hover:text-primary'
        }`}
      >
        {playerLoading && isCurrent ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Play className="h-4 w-4" />
        )}
      </button>
    </SimpleTooltip>
  );
}

/** 骨架屏 */
function RankingSkeleton() {
  return (
    <div className="divide-y divide-line rounded-lg border border-line bg-card">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="flex items-center gap-4 p-4">
          <div className="amll-skeleton h-7 w-7 rounded" />
          <div className="amll-skeleton h-12 w-12 rounded" />
          <div className="flex-1 space-y-2">
            <div className="amll-skeleton h-4 w-1/3 rounded" />
            <div className="amll-skeleton h-3 w-1/4 rounded" />
          </div>
          <div className="amll-skeleton h-3 w-20 rounded" />
          <div className="amll-skeleton h-8 w-8 rounded-md" />
        </div>
      ))}
    </div>
  );
}
