import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAtomValue } from 'jotai';
import { motion } from 'framer-motion';
import { Loader2, Music, Pause, Play } from 'lucide-react';
import { api } from '@/lib/api';
import { qmCoverProxy } from '@/lib/qm';
import { queryKeys } from '@/lib/query';
import { staggerContainer, whileInViewProps } from '@/lib/motion';
import { EmptyState } from '@/components/ui/EmptyState';
import { Button } from '@/components/ui/button';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { loadingAtom, playingAtom, trackAtom } from '@/atoms/player';
import { playerActions } from '@/boot/PlayerBoot';
import type { LatestSongItem } from '@/lib/types';

export function LatestEntries() {
  const { data, isPending, error, refetch } = useQuery({
    queryKey: queryKeys.latestSongs,
    queryFn: () => api.getLatestSongs(),
    staleTime: 60_000,
  });
  const items = data ?? [];

  return (
    <motion.section {...whileInViewProps} variants={staggerContainer} className="min-w-0">
      <h2 className="mb-4 text-xl font-bold">最新收录</h2>
      {isPending ? (
        <ul className="space-y-1">
          {Array.from({ length: 5 }).map((_, i) => (
            <li key={i} className="flex animate-pulse items-center gap-3 rounded-md p-2">
              <span className="w-6" />
              <div className="h-12 w-12 shrink-0 rounded-md bg-surface-2" />
              <div className="flex-1 space-y-2">
                <div className="h-3 w-3/4 rounded bg-surface-2" />
                <div className="h-2 w-1/2 rounded bg-surface-2" />
              </div>
            </li>
          ))}
        </ul>
      ) : error ? (
        // 请求失败与「确实没有数据」是两种状态，不能都落到「暂无数据」
        <EmptyState
          icon={Music}
          title="加载失败"
          description="最新收录暂时无法加载"
          action={
            <button
              type="button"
              onClick={() => void refetch()}
              className="inline-flex h-9 items-center rounded-md border border-input bg-card px-4 text-sm text-ink-2 transition-colors hover:bg-surface-2"
            >
              重试
            </button>
          }
        />
      ) : items.length === 0 ? (
        <EmptyState icon={Music} title="暂无数据" />
      ) : (
        <ul className="space-y-1">
          {items.map((e, idx) => (
            <motion.li
              key={e.id}
              initial={{ opacity: 0, y: 16 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.2 }}
              transition={{
                duration: 0.5,
                ease: [0.2, 0.8, 0.2, 1],
                delay: Math.min(idx * 0.06, 0.4),
              }}
              className="flex items-center gap-3 rounded-md p-2 transition-colors hover:bg-surface-2"
            >
              <span className="w-6 text-center text-sm text-ink-3">{idx + 1}</span>
              {(() => {
                const content = (
                  <>
                    <LatestCover item={e} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{e.title}</div>
                      <div className="truncate text-xs text-ink-2">{e.artist}</div>
                    </div>
                  </>
                );
                // 真实链接便于爬虫发现 /lyric/:filename 歌词详情页
                return e.rawLyricFile ? (
                  <Link
                    to={`/lyric/${encodeURIComponent(e.rawLyricFile)}`}
                    className="flex min-w-0 flex-1 items-center gap-3 hover:text-primary"
                  >
                    {content}
                  </Link>
                ) : (
                  <div className="flex min-w-0 flex-1 items-center gap-3">{content}</div>
                );
              })()}
              <LatestPlayButton item={e} />
            </motion.li>
          ))}
        </ul>
      )}
    </motion.section>
  );
}

function normalizeNcmId(id?: string): string {
  const v = id?.trim() ?? '';
  return /^\d+$/.test(v) && v !== '0' ? v : '';
}

function normalizeQqId(id?: string): string {
  const v = id?.trim() ?? '';
  return /^[A-Za-z0-9]+$/.test(v) && v !== '0' ? v : '';
}

/** 选择可播放音源 */
function getPlayableSource(item: LatestSongItem): { platform: 'ncm' | 'qq'; id: string } | null {
  const ncmId = normalizeNcmId(item.ncmId);
  if (ncmId) return { platform: 'ncm', id: ncmId };
  const qqId = normalizeQqId(item.qqId);
  if (qqId) return { platform: 'qq', id: qqId };
  return null;
}

/** 最新收录封面 */
function LatestCover({ item }: { item: LatestSongItem }) {
  const [failed, setFailed] = useState(false);
  const qqId = normalizeQqId(item.qqId);
  const ncmId = normalizeNcmId(item.ncmId);
  const source = item.coverUrl
    ? null
    : qqId
      ? ({ platform: 'qq', id: qqId } as const)
      : ncmId
        ? ({ platform: 'ncm', id: ncmId } as const)
        : null;

  const { data } = useQuery({
    queryKey: queryKeys.latestSongCover(source?.platform ?? '', source?.id ?? ''),
    queryFn: () => api.getOnlineSong(source!.platform, source!.id),
    enabled: !!source && !failed,
    staleTime: 24 * 60 * 60 * 1000,
    retry: false,
  });

  const rawCover = item.coverUrl || data?.coverUrl || '';
  const cover = rawCover ? qmCoverProxy(rawCover, 96) : '';
  if (!cover || failed) {
    return (
      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md bg-gradient-to-br from-primary-tint to-muted text-base font-bold text-primary">
        {item.title.charAt(0)}
      </div>
    );
  }
  return (
    <img
      src={cover}
      alt={item.title}
      width={48}
      height={48}
      className="h-12 w-12 shrink-0 rounded-md object-cover"
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

/** 最新收录单行播放按钮：仅订阅播放器所需 atoms，避免 timeupdate 触发整列表重渲染 */
function LatestPlayButton({ item }: { item: LatestSongItem }) {
  const track = useAtomValue(trackAtom);
  const playing = useAtomValue(playingAtom);
  const playerLoading = useAtomValue(loadingAtom);
  const playable = getPlayableSource(item);
  const canPlay = !!playable;
  const isCurrent =
    !!playable &&
    track?.ncmSongId === playable.id &&
    (track?.platform ?? 'ncm') === playable.platform;
  const isCurrentPlaying = isCurrent && playing;
  const isCurrentLoading = isCurrent && playerLoading;

  const handleClick = () => {
    if (!playable || playerLoading) return;
    if (isCurrent) {
      playerActions.toggle();
      return;
    }
    void playerActions.playNcmSong(playable.id, {
      name: item.title,
      artists: item.artist,
      cover: item.coverUrl ? qmCoverProxy(item.coverUrl, 800) : undefined,
      platform: playable.platform,
    });
  };

  const label = !playable
    ? '暂无可用音源'
    : isCurrentPlaying
      ? '暂停'
      : playable.platform === 'qq'
        ? '播放（QQ 音乐）'
        : '播放';

  return (
    <SimpleTooltip label={label}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={handleClick}
        disabled={!canPlay || playerLoading}
        aria-label={label}
        className={`h-8 w-8 shrink-0 ${isCurrent ? 'bg-primary-tint text-primary' : 'text-ink-3'}`}
      >
        {isCurrentLoading ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : isCurrentPlaying ? (
          <Pause className="h-4 w-4" />
        ) : (
          <Play className="h-4 w-4" />
        )}
      </Button>
    </SimpleTooltip>
  );
}
