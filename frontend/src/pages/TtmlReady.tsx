import { useMemo, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { ListMusic, Loader2, Music, Play } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { usePlayer, type PlaylistItem } from '@/hooks/usePlayer';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { formatDuration } from '@/lib/format';
import { buttonTap, fadeUp, indexedListItem, listContainer } from '@/lib/motion';
import type { NcmPlaylistDetail, NcmPlaylistTrack } from '@/lib/types';
import { PageContainer } from '@/components/PageContainer';
import { ListPagination } from '@/components/ui/list-pagination';
import { SegmentedSwitch } from '@/components/shared/SegmentedSwitch';
import { EmptyState } from '@/components/ui/EmptyState';
import { RowSkeleton } from '@/components/ui/Skeleton';

/** 单页曲目数 */
const PAGE_SIZE = 50;

/** 歌单 Tab：与后端白名单 key 一一对应 */
const READY_TABS = [
  { value: 'all', label: '总歌单' },
  { value: 'hoyomix', label: 'HOYO-MiX 特辑' },
  { value: 'chinese', label: '华语特辑' },
  { value: 'japanese', label: '日语特辑' },
  { value: 'english', label: '英语特辑' },
] as const;

type ReadyTab = (typeof READY_TABS)[number]['value'];

function isReadyTab(v: string | null): v is ReadyTab {
  return !!v && READY_TABS.some((t) => t.value === v);
}

export function TtmlReady() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const tab: ReadyTab = isReadyTab(tabParam) ? tabParam : 'all';

  // 当前 Tab 写回 URL：刷新 / 登录后跳回都停在同一个歌单
  const setTab = (next: ReadyTab) => {
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (next === 'all') params.delete('tab');
        else params.set('tab', next);
        return params;
      },
      { replace: true }
    );
  };

  const playlistQuery = useQuery({
    queryKey: queryKeys.ttmlReadyPlaylist(tab),
    queryFn: () => api.parseTtmlReadyPlaylist(tab),
    staleTime: 5 * 60_000,
  });

  const errorMsg = playlistQuery.error instanceof Error ? playlistQuery.error.message : '加载失败';

  return (
    <PageContainer>
      <motion.div initial="hidden" animate="show" variants={fadeUp}>
        <h1 className="text-3xl font-bold tracking-tight">AMLL TTML Ready</h1>
      </motion.div>

      {/* 歌单切换 */}
      <div className="mt-6 overflow-x-auto pb-1">
        <SegmentedSwitch options={READY_TABS} value={tab} onChange={setTab} className="w-max" />
      </div>

      <div className="mt-6">
        {playlistQuery.isPending ? (
          <ReadyPlaylistSkeleton />
        ) : playlistQuery.error ? (
          <div className="rounded-2xl border border-line bg-card p-8 text-center">
            <p className="text-sm text-error">{errorMsg}</p>
            <button
              type="button"
              onClick={() => void playlistQuery.refetch()}
              className="mt-4 inline-flex h-9 items-center rounded-md border border-line bg-card px-4 text-sm text-ink-2 transition-colors hover:border-primary hover:text-primary"
            >
              重试
            </button>
          </div>
        ) : playlistQuery.data?.playlist ? (
          <ReadyPlaylistView key={tab} playlist={playlistQuery.data.playlist} />
        ) : (
          <EmptyState size="sm" icon={ListMusic} title="暂无歌单数据" />
        )}
      </div>
    </PageContainer>
  );
}

/** 歌单内容 */
function ReadyPlaylistView({ playlist }: { playlist: NcmPlaylistDetail }) {
  const { user, openLogin } = useAuth();
  const { playAll, playNcmSong, track, loading: playerLoading } = usePlayer();
  const location = useLocation();
  const [page, setPage] = useState(1);
  const listAnchorRef = useRef<HTMLDivElement>(null);

  const tracks = useMemo(() => playlist.tracks ?? [], [playlist.tracks]);
  const totalPages = Math.max(1, Math.ceil(tracks.length / PAGE_SIZE));
  // 数据刷新后曲目减少时收回越界页码
  const currentPage = Math.min(page, totalPages);
  const pagedTracks = useMemo(
    () => tracks.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [tracks, currentPage]
  );

  const goPage = (next: number) => {
    setPage(next);
    requestAnimationFrame(() => {
      listAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };
  const items: PlaylistItem[] = useMemo(
    () =>
      tracks.map((t) => ({
        songId: String(t.id),
        name: t.name,
        artists: t.ar.map((a) => a.name).join(' / '),
        cover: t.al?.picUrl,
        platform: 'ncm' as const,
      })),
    [tracks]
  );

  // 未登录只弹登录窗，登录成功后跳回当前 Tab
  const requireLogin = () => openLogin(`${location.pathname}${location.search}`);

  const handlePlayAll = () => {
    if (items.length === 0) return;
    if (!user) {
      requireLogin();
      return;
    }
    playAll(items);
  };

  const handlePlayTrack = (t: NcmPlaylistTrack) => {
    if (playerLoading) return;
    if (!user) {
      requireLogin();
      return;
    }
    void playNcmSong(String(t.id), {
      name: t.name,
      artists: t.ar.map((a) => a.name).join(' / '),
      cover: t.al?.picUrl,
      platform: 'ncm',
    });
  };

  return (
    <div>
      {/* 歌单基础信息 + 播放全部 */}
      <div className="mb-3 flex items-center gap-4 rounded-xl border border-line p-4">
        <Cover src={playlist.coverImgUrl} alt={playlist.name} size="lg" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-semibold text-foreground">{playlist.name}</p>
          <p className="mt-1 text-xs text-ink-2">
            创建者：{playlist.creator?.nickname ?? '未知'} · 共 {playlist.trackCount} 首
          </p>
        </div>
        {items.length > 0 && (
          <motion.button
            type="button"
            onClick={handlePlayAll}
            {...buttonTap}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
          >
            <Play className="h-3.5 w-3.5" />
            播放全部
          </motion.button>
        )}
      </div>

      <div ref={listAnchorRef} className="scroll-mt-24" />

      {tracks.length > 0 ? (
        <>
          <motion.ul
            key={currentPage}
            variants={listContainer}
            initial="hidden"
            animate="show"
            className="divide-y divide-line rounded-xl border border-line"
          >
            {pagedTracks.map((t, idx) => {
              const isCurrent = track?.ncmSongId === String(t.id);
              return (
                <motion.li key={t.id} variants={indexedListItem(idx)}>
                  <div
                    className={`flex w-full items-center gap-4 px-4 py-3 text-left transition-colors ${
                      isCurrent ? 'bg-primary-tint' : 'hover:bg-surface-2'
                    }`}
                  >
                    <Cover src={t.al?.picUrl} alt={t.name} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-foreground">{t.name}</p>
                      <p className="truncate text-xs text-ink-2">
                        {t.ar.map((a) => a.name).join(' / ')}
                        {t.al?.name ? ` · ${t.al.name}` : ''}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs text-ink-3">{formatDuration(t.dt)}</span>
                    <button
                      type="button"
                      onClick={() => handlePlayTrack(t)}
                      disabled={playerLoading}
                      title={isCurrent ? '正在播放' : '播放'}
                      aria-label={isCurrent ? '正在播放' : `播放 ${t.name}`}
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
                  </div>
                </motion.li>
              );
            })}
          </motion.ul>

          <ListPagination
            page={currentPage}
            totalPages={totalPages}
            onPageChange={goPage}
            className="mt-6"
          />
          <p className="mt-2 text-center text-xs text-ink-3">
            共 {tracks.length.toLocaleString('zh-CN')} 首 · 第 {currentPage} / {totalPages} 页
          </p>
        </>
      ) : (
        <EmptyState size="sm" icon={Music} title="歌单为空" />
      )}
    </div>
  );
}

function Cover({ src, alt, size = 'sm' }: { src?: string; alt: string; size?: 'sm' | 'lg' }) {
  const dim = size === 'lg' ? 'h-16 w-16' : 'h-12 w-12';
  const dimPx = size === 'lg' ? 64 : 48;
  return src ? (
    <img
      src={src}
      alt={alt}
      width={dimPx}
      height={dimPx}
      loading="lazy"
      decoding="async"
      className={`${dim} shrink-0 rounded-md object-cover shadow-sm`}
    />
  ) : (
    <div
      className={`${dim} flex shrink-0 items-center justify-center rounded-md bg-surface-2 text-ink-3`}
    >
      <Music className="h-5 w-5" />
    </div>
  );
}

function ReadyPlaylistSkeleton() {
  return (
    <div>
      <div className="mb-3 flex items-center gap-4 rounded-xl border border-line p-4">
        <div className="amll-skeleton h-16 w-16 shrink-0 rounded-md" />
        <div className="flex-1 space-y-2">
          <div className="amll-skeleton h-4 w-1/3 rounded" />
          <div className="amll-skeleton h-3 w-1/4 rounded" />
        </div>
        <div className="amll-skeleton h-8 w-24 shrink-0 rounded-lg" />
      </div>
      <RowSkeleton rows={6} rowClassName="h-16 rounded-xl" />
    </div>
  );
}
