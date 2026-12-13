import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { cn } from '@/lib/utils';
import type { SearchIpMatchMember, SearchIpMatchResult, SearchIpMatchTeam } from '@/lib/types';

/** 把投稿的歌手字段（后端以 ", " 拼接多个歌手）拆成单个歌手名 */
export function splitArtistNames(artist?: string): string[] {
  if (!artist) return [];
  // 只按逗号拆分：歌手名本身可能含有「、」（如 25時、ナイトコードで。）或「/」
  const names = artist
    .split(/[,，]/)
    .map((name) => name.trim())
    .filter(Boolean);
  return Array.from(new Set(names));
}

/**
 * 批量查询歌手名匹配到的 IP 团队 / 成员。
 * 与搜索结果页共用同一匹配接口，按去重后的歌手集合缓存，避免列表每行都发请求。
 */
export function useIpMatch(artists: string[]) {
  const names = useMemo(() => {
    const seen = new Set<string>();
    const unique: string[] = [];
    for (const name of artists) {
      const lower = name.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      unique.push(name);
    }
    return unique.sort((a, b) => a.localeCompare(b));
  }, [artists]);

  return useQuery({
    queryKey: queryKeys.searchIpMatch(names),
    queryFn: () => api.matchSearchIp(names),
    enabled: names.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

interface MatchedIp {
  teams: SearchIpMatchTeam[];
  members: SearchIpMatchMember[];
}

/** 按歌手名从匹配结果中收集团队与成员（同名团队 / 同头像成员只保留一个） */
function collectMatchedIp(match: SearchIpMatchResult | undefined, artists: string[]): MatchedIp {
  if (!match || artists.length === 0) return { teams: [], members: [] };

  const teamByAlias = new Map<string, SearchIpMatchTeam>();
  for (const [alias, team] of Object.entries(match.teams)) {
    teamByAlias.set(alias.toLowerCase(), team);
  }
  const memberByAlias = new Map<string, SearchIpMatchMember>();
  for (const [alias, member] of Object.entries(match.members)) {
    memberByAlias.set(alias.toLowerCase(), member);
  }

  const teams = new Map<string, SearchIpMatchTeam>();
  const members = new Map<string, SearchIpMatchMember>();
  for (const artist of artists) {
    const lower = artist.toLowerCase();
    const team = teamByAlias.get(lower);
    if (team && team.logoKey) {
      if (!teams.has(team.name)) teams.set(team.name, team);
    }
    const member = memberByAlias.get(lower);
    if (member && member.avatarKey) {
      if (!members.has(member.avatarKey)) members.set(member.avatarKey, member);
    }
  }
  return { teams: Array.from(teams.values()), members: Array.from(members.values()) };
}

/** 列表行右侧的 IP 显示：团队 logo + 成员头像，和搜索结果页同源 */
export function IpMatchImages({
  match,
  artists,
  size = 'sm',
  className,
}: {
  match?: SearchIpMatchResult;
  /** 已拆分的单个歌手名 */
  artists: string[];
  size?: 'sm' | 'md';
  className?: string;
}) {
  const { teams, members } = collectMatchedIp(match, artists);
  if (teams.length === 0 && members.length === 0) return null;

  const logoClass = size === 'md' ? 'h-10 w-16' : 'h-9 w-14';
  const avatarClass = size === 'md' ? 'h-10 w-10' : 'h-9 w-9';

  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {teams.map((team) => (
        <span
          key={`team-${team.name}`}
          title={team.name}
          className={cn(
            'inline-flex shrink-0 items-center justify-center overflow-hidden rounded bg-surface-2',
            logoClass
          )}
        >
          <img
            src={api.searchIpImageUrl(team.logoKey)}
            alt={team.name}
            width={size === 'md' ? 64 : 56}
            height={size === 'md' ? 40 : 36}
            className="h-full w-full object-contain"
            onError={(e) => {
              e.currentTarget.style.display = 'none';
            }}
          />
        </span>
      ))}
      {members.map((member) => (
        <img
          key={`member-${member.avatarKey}`}
          src={api.searchIpImageUrl(member.avatarKey)}
          alt={member.name}
          title={member.team ? `${member.name} · ${member.team}` : member.name}
          width={size === 'md' ? 40 : 36}
          height={size === 'md' ? 40 : 36}
          className={cn('shrink-0 rounded-full object-contain', avatarClass)}
          onError={(e) => {
            e.currentTarget.style.display = 'none';
          }}
        />
      ))}
    </div>
  );
}

/** 侧边栏「投稿信息」卡片里的 IP 区块；没有匹配到团队 / 成员时不渲染 */
export function IpMatchInfoBlock({
  match,
  artists,
  label = 'IP',
}: {
  match?: SearchIpMatchResult;
  artists: string[];
  label?: string;
}) {
  const { teams, members } = collectMatchedIp(match, artists);
  if (teams.length === 0 && members.length === 0) return null;

  return (
    <div>
      <div className="text-xs text-ink-3">{label}</div>
      <IpMatchImages match={match} artists={artists} className="mt-1.5" />
    </div>
  );
}
