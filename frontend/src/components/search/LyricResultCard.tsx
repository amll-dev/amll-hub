import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Calendar,
  Disc3,
  Download,
  Eye,
  FileText,
  Github,
  Hash,
  History,
  Loader2,
  Music2,
  Play,
  User,
} from 'lucide-react';
import { usePlayer } from '@/hooks/usePlayer';
import { api } from '@/lib/api';
import { downloadBlobFile } from '@/lib/download';
import { formatDate, formatNumber } from '@/lib/format';
import { sanitizeHighlightHtml } from '@/lib/markup';
import { cn } from '@/lib/utils';
import type { SearchHit, SearchIpMatchResult } from '@/lib/types';

function ResultActions({
  hit,
  viewHref,
  historyHref,
}: {
  hit: SearchHit;
  viewHref?: string;
  historyHref?: string;
}) {
  const { playHit, loading: playerLoading, track } = usePlayer();
  const navigate = useNavigate();
  const [downloading, setDownloading] = useState(false);
  const [dlError, setDlError] = useState<string | null>(null);

  // 该命中是否正在播放
  const isCurrent = track?.hit?.id === hit.id;

  const handlePlay = () => {
    if (playerLoading) return;
    void playHit(hit);
  };

  const handleDownload = async () => {
    if (downloading || !hit.rawLyricFile) return;
    setDownloading(true);
    setDlError(null);
    try {
      await downloadBlobFile(api.rawLyricDownloadURL(hit.rawLyricFile), hit.rawLyricFile);
    } catch (e) {
      setDlError(e instanceof Error ? e.message : '下载失败');
    } finally {
      setDownloading(false);
    }
  };

  const btnBase =
    'inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed';
  const btnIdle = 'text-ink-3 hover:bg-surface-2 hover:text-primary';
  const btnActive = 'bg-primary-tint text-primary';
  const btnDownload = 'text-ink-3 hover:bg-primary-tint hover:text-primary';

  const rawFile = hit.rawLyricFile;

  return (
    <div className="flex shrink-0 items-center gap-1">
      {/* 播放 */}
      <button
        type="button"
        onClick={handlePlay}
        disabled={playerLoading}
        title={isCurrent ? '正在播放' : '播放'}
        className={`${btnBase} ${isCurrent ? btnActive : btnIdle}`}
      >
        {playerLoading && isCurrent ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Play className="h-4 w-4" />
        )}
      </button>
      {/* 查看 — 跳转到歌词查看页（可被投稿列表覆盖为投稿详情） */}
      <button
        type="button"
        onClick={() =>
          navigate(viewHref ?? (rawFile ? `/lyric/${encodeURIComponent(rawFile)}` : ''))
        }
        disabled={!viewHref && !rawFile}
        title="查看歌词"
        className={`${btnBase} ${btnIdle}`}
      >
        <Eye className="h-4 w-4" />
      </button>
      {/* 历史版本 — 进入历史版本列表 */}
      <button
        type="button"
        onClick={() =>
          navigate(historyHref ?? (rawFile ? `/lyric/${encodeURIComponent(rawFile)}/versions` : ''))
        }
        disabled={!historyHref && !rawFile}
        title="查看历史版本"
        className={`${btnBase} ${btnIdle}`}
      >
        <History className="h-4 w-4" />
      </button>
      {/* 下载 */}
      <button
        type="button"
        onClick={handleDownload}
        disabled={downloading || !rawFile}
        title={dlError ? `下载失败：${dlError}` : '下载 TTML 歌词'}
        className={`${btnBase} ${btnDownload}`}
      >
        {downloading ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Download className="h-4 w-4" />
        )}
      </button>
    </div>
  );
}

export interface LyricResultCardProps {
  hit: SearchHit;
  ipMatch?: SearchIpMatchResult | null;
  /** 标题行前插槽（投稿列表用于类型 / 状态徽章） */
  leading?: ReactNode;
  /** 覆盖查看 / 历史版本跳转地址 */
  viewHref?: string;
  historyHref?: string;
  /** 自定义操作区；不传时使用搜索默认操作（播放 / 查看 / 历史版本 / 下载） */
  actions?: ReactNode;
  /** 歌词累计播放量（不传时不显示） */
  playCount?: number;
  className?: string;
}

/** 歌词搜索结果卡片（搜索页与公开主页歌词列表共用） */
export function LyricResultCard({
  hit,
  ipMatch,
  leading,
  viewHref,
  historyHref,
  actions,
  playCount,
  className,
}: LyricResultCardProps) {
  const platforms = Object.entries(hit.platformIds ?? {}).flatMap(([k, ids]) =>
    (ids ?? []).map((id) => ({ platform: k, id }))
  );
  // 标题用真实 <Link> 渲染，让爬虫能顺着搜索结果发现歌词详情页（onClick 按钮不可抓取）
  const viewTarget =
    viewHref ?? (hit.rawLyricFile ? `/lyric/${encodeURIComponent(hit.rawLyricFile)}` : undefined);
  const titleText = hit.musicNames.length > 0 ? hit.musicNames.join(' / ') : '未知歌曲';

  return (
    <div
      className={cn(
        'flex flex-col gap-3 rounded-lg border border-line bg-card p-4 transition-colors hover:bg-surface-2 sm:flex-row sm:items-center',
        className
      )}
    >
      <div className="min-w-0 flex-1">
        {/* 标题 + 团队 logo */}
        <div className="flex flex-wrap items-center gap-2">
          {leading}
          {viewTarget ? (
            <Link
              to={viewTarget}
              className="break-words font-semibold text-foreground hover:text-primary"
            >
              {titleText}
            </Link>
          ) : (
            <span className="break-words font-semibold text-foreground">{titleText}</span>
          )}
          {/* 团队 logo */}
          {ipMatch &&
            (() => {
              // 构建小写 key → team 的映射
              const lowerTeamMap = new Map<string, (typeof ipMatch.teams)[string]>();
              for (const [k, v] of Object.entries(ipMatch.teams)) {
                lowerTeamMap.set(k.toLowerCase(), v);
              }
              const seen = new Set<string>();
              return hit.artists
                .filter((a) => {
                  const team = lowerTeamMap.get(a.toLowerCase());
                  if (!team) return false;
                  if (seen.has(team.name)) return false;
                  seen.add(team.name);
                  return true;
                })
                .map((artistName) => {
                  const team = lowerTeamMap.get(artistName.toLowerCase());
                  if (!team) return null;
                  return (
                    <span
                      key={`team-${artistName}`}
                      className="inline-flex h-10 w-16 shrink-0 items-center justify-center overflow-hidden rounded bg-surface-2"
                      title={team.name}
                    >
                      {team.logoKey && (
                        <img
                          src={api.searchIpImageUrl(team.logoKey)}
                          alt={team.name}
                          width={64}
                          height={40}
                          className="h-full w-full object-contain"
                          onError={(e) => {
                            (e.target as HTMLImageElement).style.display = 'none';
                          }}
                        />
                      )}
                    </span>
                  );
                });
            })()}
        </div>
        {/* 艺术家 + 头像（头像显示在名字下方） */}
        {hit.artists.length > 0 && (
          <div className="mt-1 flex items-start gap-1 text-sm text-ink-2">
            <User className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div className="break-words">
              <span>{hit.artists.join(' / ')}</span>
              {/* 匹配到的成员头像显示在名字下方（按 member 去重） */}
              {ipMatch && (
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  {(() => {
                    // 构建小写 key → member 的映射
                    const lowerMemberMap = new Map<string, (typeof ipMatch.members)[string]>();
                    for (const [k, v] of Object.entries(ipMatch.members)) {
                      lowerMemberMap.set(k.toLowerCase(), v);
                    }
                    const seen = new Set<string>();
                    return hit.artists
                      .filter((a) => {
                        const member = lowerMemberMap.get(a.toLowerCase());
                        if (!member) return false;
                        // 用 avatarKey 去重，同一个人的多个别名只显示一次
                        if (seen.has(member.avatarKey)) return false;
                        seen.add(member.avatarKey);
                        return true;
                      })
                      .map((artistName) => {
                        const member = lowerMemberMap.get(artistName.toLowerCase());
                        if (!member) return null;
                        return (
                          <img
                            key={`member-${artistName}`}
                            src={api.searchIpImageUrl(member.avatarKey)}
                            alt={artistName}
                            width={40}
                            height={40}
                            className="h-10 w-10 rounded-full object-contain"
                            onError={(e) => {
                              (e.target as HTMLImageElement).style.display = 'none';
                            }}
                          />
                        );
                      });
                  })()}
                </div>
              )}
            </div>
          </div>
        )}
        {hit.albums.length > 0 && (
          <div className="mt-1 flex items-start gap-1 text-sm text-ink-2">
            <Disc3 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{hit.albums.join(' / ')}</span>
          </div>
        )}
        {hit.lyricSnippet && (
          <div
            className="mt-2 line-clamp-2 break-words text-xs text-ink-3 [&_mark]:rounded [&_mark]:bg-primary-tint [&_mark]:px-0.5 [&_mark]:text-primary"
            dangerouslySetInnerHTML={{ __html: sanitizeHighlightHtml(hit.lyricSnippet) }}
          />
        )}
        {platforms.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1">
            {platforms.map((p, idx) => (
              <span
                key={`${p.platform}-${p.id}-${idx}`}
                className="inline-flex items-center gap-0.5 rounded border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink-3"
              >
                <Hash className="h-2.5 w-2.5" />
                {p.platform}:{p.id}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-2 sm:items-end">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-3 sm:flex-col sm:items-end sm:gap-1">
          {playCount !== undefined && (
            <div className="flex items-center gap-1" title="累计播放次数">
              <Play className="h-3.5 w-3.5" />
              {formatNumber(playCount)} 次播放
            </div>
          )}
          <div className="flex items-center gap-1">
            <FileText className="h-3.5 w-3.5" />
            {formatNumber(hit.wordCount)} 字
          </div>
          <div className="flex items-center gap-1">
            <Music2 className="h-3.5 w-3.5" />
            {formatNumber(hit.lineCount)} 行
          </div>
          {hit.commitTimestamp && (
            <div className="flex items-center gap-1">
              <Calendar className="h-3.5 w-3.5" />
              {formatDate(hit.commitTimestamp)}
            </div>
          )}
          {(hit.ttmlAuthorGithubLogin || hit.ttmlAuthorGithub) && (
            <div className="flex items-center gap-1 truncate">
              <Github className="h-3.5 w-3.5 shrink-0" />
              {hit.ttmlAuthorGithubLogin &&
                (hit.ttmlAuthorUsername ? (
                  <Link
                    to={`/user/${encodeURIComponent(hit.ttmlAuthorUsername)}`}
                    title={`查看 @${hit.ttmlAuthorUsername} 的主页`}
                    className="hover:underline"
                  >
                    {hit.ttmlAuthorGithubLogin}
                  </Link>
                ) : (
                  <span>{hit.ttmlAuthorGithubLogin}</span>
                ))}
              {hit.ttmlAuthorGithubLogin && hit.ttmlAuthorGithub && (
                <span className="text-ink-3">·</span>
              )}
              {hit.ttmlAuthorGithub && <span className="text-ink-3">{hit.ttmlAuthorGithub}</span>}
            </div>
          )}
        </div>
        {actions ?? <ResultActions hit={hit} viewHref={viewHref} historyHref={historyHref} />}
      </div>
    </div>
  );
}
