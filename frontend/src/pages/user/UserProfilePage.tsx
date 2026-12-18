import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { useQuery } from '@tanstack/react-query';
import { useSetAtom } from 'jotai';
import {
  CalendarRange,
  ChevronDown,
  Clapperboard,
  Eye,
  FileText,
  Home,
  PenLine,
  Settings,
} from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { headerLightTextAtom, headerTransparentAtom } from '@/atoms/header';
import { formatCount, formatNumber } from '@/lib/format';
import { absoluteUrl, breadcrumbJsonLd, clampDescription, useSeo, type SeoMeta } from '@/lib/seo';
import { cn } from '@/lib/utils';
import { PageContainer } from '@/components/PageContainer';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/Skeleton';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ProfileInfoCard } from '@/components/user/ProfileInfoCard';
import { ProfileBannerButton } from '@/components/user/ProfileBannerButton';
import { SignatureEditDialog } from '@/components/user/SignatureEditDialog';
import { UserHeader } from './UserHeader';
import { ProfileCertificationCard } from '@/components/user/ProfileCertificationCard';
import { UserOverviewTab } from './UserOverviewTab';
import { UserSubmissionsTab } from './UserSubmissionsTab';
import { UserActivityTab } from './UserActivityTab';
import type { PublicUserProfile, SubmissionStatus } from '@/lib/types';

type UserTab = 'overview' | 'submissions' | 'activity';

/** 顶栏高度（h-16）：头像底边越过它就算「滚过头像」 */
const HEADER_HEIGHT = 64;

/** 标签栏高度（h-12），侧栏吸顶要避开它 */
const TAB_BAR_HEIGHT = 48;

/** 本人视角下算作「待处理」的状态 */
const PENDING_STATUSES: SubmissionStatus[] = [
  'pending',
  'reviewing',
  'revised',
  'need_revision',
  'missing_audio',
];

const TABS: { value: UserTab; label: string; icon: typeof Home }[] = [
  { value: 'overview', label: '主页', icon: Home },
  { value: 'submissions', label: '投稿', icon: FileText },
  { value: 'activity', label: '贡献墙', icon: CalendarRange },
];

/** 公开用户主页 /user/:name */
export function UserProfilePage() {
  const { name = '' } = useParams<{ name: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const [bannerFailed, setBannerFailed] = useState(false);
  // 本人预览访客视角；切换用户时复位
  const [previewAsVisitor, setPreviewAsVisitor] = useState(false);
  // 签名编辑弹窗（本人视角直接改，不跳个人中心）
  const [signatureOpen, setSignatureOpen] = useState(false);
  const avatarRowRef = useRef<HTMLDivElement>(null);
  const setHeaderTransparent = useSetAtom(headerTransparentAtom);
  const setHeaderLightText = useSetAtom(headerLightTextAtom);

  const rawTab = searchParams.get('tab');
  const tab: UserTab = TABS.some((t) => t.value === rawTab) ? (rawTab as UserTab) : 'overview';

  const profileQuery = useQuery({
    queryKey: queryKeys.userProfile(name),
    queryFn: () => api.getUserProfile(name),
    enabled: name !== '',
    staleTime: 60_000,
    retry: false,
  });
  // 提前取出来：下面 data 判空的分支里再访问 profileQuery 会被收窄成 never
  const refetchProfile = profileQuery.refetch;
  const profile = profileQuery.data;
  const seoMeta = useMemo<SeoMeta | null>(() => {
    if (!profile) return null;
    const displayName = profile.displayName || profile.name;
    const heading =
      profile.displayName && profile.displayName !== profile.name
        ? `${profile.displayName}（@${profile.name}）`
        : profile.name;
    const description = clampDescription(
      profile.bio || `${heading} 在 AMLL Hub 的公开主页：查看歌词投稿与贡献记录。`
    );
    const canonicalPath = `/user/${encodeURIComponent(profile.name)}`;
    return {
      title: `${heading} 的个人主页 · AMLL Hub`,
      description,
      canonicalPath,
      type: 'profile',
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'ProfilePage',
          url: absoluteUrl(canonicalPath),
          mainEntity: {
            '@type': 'Person',
            name: displayName,
            alternateName: profile.name,
            ...(profile.bio ? { description: profile.bio } : {}),
            ...(profile.avatar ? { image: profile.avatar } : {}),
          },
        },
        breadcrumbJsonLd([
          { name: 'AMLL Hub', path: '/' },
          { name: displayName, path: canonicalPath },
        ]),
      ],
    };
  }, [profile]);
  useSeo(seoMeta);
  // 自定义背景图才会把顶栏文字转白（兜底渐变是浅色，保持主题色）
  const hasBanner = !!profile && profile.bannerKey !== '' && !bannerFailed;

  useEffect(() => {
    setPreviewAsVisitor(false);
  }, [name]);

  // 换过背景图后清掉上一次的加载失败标记，否则会一直显示兜底渐变
  useEffect(() => {
    setBannerFailed(false);
  }, [profile?.bannerKey]);

  // 顶栏叠层：页面顶部保持透明，滚过头像（头像底边越过顶栏）后才恢复毛玻璃。
  // 用 layout effect 让首帧就是透明，避免进入页面时先闪一下毛玻璃顶栏。
  useLayoutEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const el = avatarRowRef.current;
      const passed = el ? el.getBoundingClientRect().bottom <= HEADER_HEIGHT : window.scrollY > 8;
      setHeaderTransparent(!passed);
      setHeaderLightText(!passed && hasBanner);
    };
    const schedule = () => {
      if (raf === 0) raf = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (raf !== 0) window.cancelAnimationFrame(raf);
      // 离开页面必须复位，否则其他页面顶栏会一直透明/白字
      setHeaderTransparent(false);
      setHeaderLightText(false);
    };
  }, [setHeaderTransparent, setHeaderLightText, profile, hasBanner]);

  if (profileQuery.isPending) {
    return <UserProfileSkeleton />;
  }

  if (profileQuery.error) {
    return <UserProfileError error={profileQuery.error} onRetry={() => void refetchProfile()} />;
  }

  // 后端契约异常（code=200 但 data 为 null）时给错误态，不要白屏崩掉
  if (!profile) {
    return <UserProfileError error={null} onRetry={() => void refetchProfile()} />;
  }

  const showBanner = hasBanner;
  // 预览访客视角时，所有「本人可见」的差异都按访客渲染
  const isSelfView = profile.isSelf && !previewAsVisitor;
  const viewProfile: PublicUserProfile = { ...profile, isSelf: isSelfView };

  // 头部只展示能算出来的真实数据
  const stats = profile.stats ?? {};
  const approvedCount = stats.approved ?? 0;
  const totalCount = isSelfView
    ? Object.values(stats).reduce((n, v) => n + (v ?? 0), 0)
    : approvedCount;
  const pendingCount = isSelfView ? PENDING_STATUSES.reduce((n, s) => n + (stats[s] ?? 0), 0) : 0;
  const joinedDays = daysSince(profile.createdTime);

  return (
    /* flex-col：避免 banner 与下方内容的外边距合并，把整页内容一起顶上去 */
    <MotionConfig reducedMotion="user">
      <div className="flex flex-col pb-16">
        {/* 背景图从页面最上沿开始，透明顶栏叠在它上面。
          高度与「个人中心 → 主页背景图」的 8:1 裁切保持一致，避免两边显示的构图不同。
          z-30：保证横幅内容压在吸顶标签栏之上 */}
        <motion.div
          key={`header-${name}`}
          className="relative z-30 -mt-16"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.35, ease: [0.2, 0.8, 0.2, 1] }}
        >
          <div className="relative h-[180px] w-full overflow-hidden bg-surface-2 sm:h-[200px] lg:h-[210px]">
            {showBanner ? (
              <>
                <img
                  src={api.uploadFileUrl(profile.bannerKey)}
                  alt=""
                  width={1600}
                  height={200}
                  className="h-full w-full object-cover"
                  onError={() => setBannerFailed(true)}
                />
                {/* 底部压暗，保证白色昵称/签名在任何背景图上都能读清 */}
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-black/60 via-black/20 to-transparent" />
              </>
            ) : (
              <div className="h-full w-full bg-gradient-to-b from-primary/30 via-primary-tint to-surface-2 dark:from-primary/25 dark:via-primary/10 dark:to-background" />
            )}
          </div>

          {/* 头像 / 昵称 / 签名完全落在背景图内，右下角是视角切换与装扮 */}
          <div className="absolute inset-x-0 bottom-0">
            <div className="mx-auto w-full max-w-[1200px] px-6 pb-4">
              <UserHeader
                profile={viewProfile}
                anchorRef={avatarRowRef}
                overlayText={showBanner}
                readOnly={!isSelfView}
                onEditBio={() => setSignatureOpen(true)}
                actions={
                  profile.isSelf ? (
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <ViewModeSwitch
                        value={previewAsVisitor ? 'visitor' : 'self'}
                        overlay={showBanner}
                        onChange={(v) => setPreviewAsVisitor(v === 'visitor')}
                      />
                      {isSelfView && (
                        <ProfileBannerButton
                          username={name}
                          bannerKey={profile.bannerKey}
                          overlay={showBanner}
                        />
                      )}
                    </div>
                  ) : undefined
                }
              />
            </div>
          </div>
        </motion.div>

        {/* 全宽标签栏：与顶栏同宽，左侧 Tab（带投稿数），右侧设置入口 */}
        <div className="sticky top-16 z-20 border-b border-line bg-background/95 backdrop-blur-md">
          <div className="mx-auto flex w-full max-w-[1200px] items-center gap-1 px-6">
            <Tabs
              value={tab}
              onValueChange={(v) =>
                setSearchParams(v === 'overview' ? {} : { tab: v }, { replace: true })
              }
              className="min-w-0"
            >
              <TabsList className="h-12 w-auto gap-1 border-b-0 bg-transparent p-0">
                {TABS.map((t) => {
                  const Icon = t.icon;
                  return (
                    <TabsTrigger
                      key={t.value}
                      value={t.value}
                      className="h-12 gap-1.5 px-3 text-[13px] after:inset-x-2 after:bottom-0 after:h-0.5"
                    >
                      <Icon className="h-4 w-4" />
                      {t.label}
                      {t.value === 'submissions' && totalCount > 0 && (
                        <span className="text-xs text-ink-3">{formatNumber(totalCount)}</span>
                      )}
                    </TabsTrigger>
                  );
                })}
              </TabsList>
            </Tabs>

            {/* 设置入口（对齐参考图）：跳到个人中心，预览访客视角时隐藏 */}
            {isSelfView && (
              <Link
                to="/profile"
                className="inline-flex h-12 shrink-0 items-center gap-1.5 px-3 text-[13px] font-medium text-ink-2 transition-colors hover:text-primary"
              >
                <Settings className="h-4 w-4" />
                设置
              </Link>
            )}
          </div>
        </div>

        <PageContainer width="md" className="pb-16 pt-4">
          <AnimatePresence initial={false}>
            {previewAsVisitor && (
              <motion.div
                key="visitor-preview-tip"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.18, ease: 'easeOut' }}
                className="mb-4 flex flex-wrap items-center gap-2 rounded-md border border-line bg-card px-3 py-2 text-xs text-ink-2"
              >
                <Eye className="h-3.5 w-3.5 text-ink-3" />
                访客视角预览：仅展示已通过审核的投稿，隐藏仅本人可见的信息
                <button
                  type="button"
                  onClick={() => setPreviewAsVisitor(false)}
                  className="ml-auto font-medium text-primary hover:underline"
                >
                  退出预览
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_288px]">
            <div key={`${name}:${tab}:${isSelfView ? 'self' : 'visitor'}`} className="min-w-0">
              {tab === 'overview' && (
                <UserOverviewTab
                  name={name}
                  isSelf={isSelfView}
                  githubLogin={profile.githubLogin}
                />
              )}
              {tab === 'submissions' && (
                <UserSubmissionsTab
                  name={name}
                  isSelf={isSelfView}
                  githubLogin={profile.githubLogin}
                />
              )}
              {tab === 'activity' && <UserActivityTab name={name} isSelf={isSelfView} />}
            </div>

            <motion.aside
              key={`aside-${name}:${isSelfView ? 'self' : 'visitor'}`}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3, delay: 0.04, ease: [0.2, 0.8, 0.2, 1] }}
              className="space-y-3 lg:sticky lg:self-start"
              style={{ top: HEADER_HEIGHT + TAB_BAR_HEIGHT + 16 }}
            >
              {/* 统计行只占右栏，保证左栏内容与它同顶对齐 */}
              <div className="flex items-start justify-between gap-4 px-1">
                <HeaderStat label="投稿" value={formatCount(totalCount)} />
                <HeaderStat label="已通过" value={formatCount(approvedCount)} />
                {isSelfView && <HeaderStat label="待处理" value={formatCount(pendingCount)} />}
                {joinedDays !== null && <HeaderStat label="加入" value={`${joinedDays} 天`} />}
              </div>
              <ProfileCertificationCard profile={viewProfile} />
              <ProfileInfoCard profile={viewProfile} />
              {isSelfView && <CreatorShortcutsCard />}
            </motion.aside>
          </div>
        </PageContainer>

        {profile.isSelf && (
          <SignatureEditDialog
            open={signatureOpen}
            onOpenChange={setSignatureOpen}
            username={name}
            bio={profile.bio}
            birthday={profile.birthday}
            gender={profile.gender}
          />
        )}
      </div>
    </MotionConfig>
  );
}

/** 统计项：数值在上、标签在下 */
function HeaderStat({ label, value }: { label: string; value: string }) {
  return (
    <span className="flex flex-col items-center leading-none">
      <span className="text-sm font-semibold text-foreground">{value}</span>
      <span className="mt-1 text-xs text-ink-3">{label}</span>
    </span>
  );
}

/** 横幅右下角：本人 / 访客视角下拉切换 */
function ViewModeSwitch({
  value,
  onChange,
  overlay,
}: {
  value: 'self' | 'visitor';
  onChange: (value: 'self' | 'visitor') => void;
  /** 叠在背景图上时用白色半透明样式 */
  overlay: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            'inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-xs font-medium transition-colors',
            overlay
              ? 'border border-white/30 bg-white/15 text-white backdrop-blur-sm hover:bg-white/25'
              : 'bg-surface-2 text-ink-2 hover:text-foreground'
          )}
        >
          {value === 'self' ? '本人视角' : '访客视角'}
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[7.5rem]">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(v) => onChange(v as 'self' | 'visitor')}
        >
          <DropdownMenuRadioItem value="self">本人视角</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="visitor">访客视角</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 右栏「创作中心」快捷入口（仅本人视角） */
function CreatorShortcutsCard() {
  return (
    <Card className="gap-0 p-4">
      <CardHeader className="px-0">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Clapperboard className="h-4 w-4 text-ink-3" />
          创作中心
        </CardTitle>
      </CardHeader>
      <CardContent className="px-0 pt-3">
        <div className="grid grid-cols-2 gap-2">
          <Button asChild variant="outline" className="h-8 px-3 text-xs">
            <Link to="/creator?tab=lyrics">
              <PenLine className="h-3.5 w-3.5" />
              歌词投稿
            </Link>
          </Button>
          <Button asChild variant="secondary" className="h-8 px-3 text-xs">
            <Link to="/creator?view=lyrics">
              <FileText className="h-3.5 w-3.5" />
              投稿管理
            </Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/** 注册时间 → 加入天数（无法解析时返回 null，头部不显示该项） */
function daysSince(input?: string): number | null {
  if (!input) return null;
  const t = Date.parse(input);
  if (Number.isNaN(t)) return null;
  return Math.max(1, Math.floor((Date.now() - t) / 86_400_000));
}

/** 整页骨架：横幅（内含头像行）+ 标签栏 + 双栏 */
function UserProfileSkeleton() {
  return (
    <div className="flex flex-col pb-16">
      <div className="relative z-30 -mt-16">
        <div className="relative h-[180px] w-full overflow-hidden bg-surface-2 sm:h-[200px] lg:h-[210px]" />
        <div className="absolute inset-x-0 bottom-0">
          <div className="mx-auto flex w-full max-w-[1200px] items-end gap-4 px-6 pb-4">
            <Skeleton className="h-16 w-16 shrink-0 rounded-full ring-4 ring-background sm:h-20 sm:w-20" />
            <div>
              <Skeleton className="h-6 w-40" />
              <Skeleton className="mt-2 h-4 w-24" />
            </div>
          </div>
        </div>
      </div>

      <div className="border-b border-line">
        <div className="mx-auto flex h-12 w-full max-w-[1200px] items-center justify-between px-6">
          <Skeleton className="h-5 w-52" />
          <Skeleton className="hidden h-8 w-64 sm:block" />
        </div>
      </div>

      <PageContainer width="md" className="pb-16 pt-4">
        <div className="mb-4 flex justify-end">
          <Skeleton className="h-8 w-52" />
        </div>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_288px]">
          <div className="space-y-3">
            <Skeleton className="h-32 w-full rounded-lg" />
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-16 w-full rounded-md" />
            <Skeleton className="h-16 w-full rounded-md" />
          </div>
          <div className="space-y-3">
            <Skeleton className="h-48 w-full rounded-lg" />
            <Skeleton className="h-32 w-full rounded-lg" />
          </div>
        </div>
      </PageContainer>
    </div>
  );
}

/** 用户不存在 / 加载失败 */
function UserProfileError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const notFound = error instanceof ApiError && error.code === 404;

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-6 py-24 text-center">
      <p className="text-6xl font-bold tracking-tight text-primary">{notFound ? '404' : '!'}</p>
      <h1 className="mt-4 text-xl font-bold tracking-tight text-foreground">
        {notFound ? '用户不存在' : '主页加载失败'}
      </h1>
      <p className="mt-3 text-sm text-ink-2">
        {notFound
          ? '该用户可能已注销，或用户名有误。'
          : error instanceof Error
            ? error.message
            : '请稍后重试。'}
      </p>
      <div className="mt-8 flex items-center gap-3">
        {!notFound && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex h-11 items-center justify-center rounded-md border border-input bg-card px-6 text-sm font-semibold text-ink-2 transition-colors hover:border-primary hover:text-primary"
          >
            重试
          </button>
        )}
        <Link
          to="/"
          className="inline-flex h-11 items-center justify-center gap-2 rounded-md bg-primary px-6 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-hover"
        >
          <Home className="h-4 w-4" />
          返回首页
        </Link>
      </div>
    </div>
  );
}
