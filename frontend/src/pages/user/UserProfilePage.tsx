import { useLayoutEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useSetAtom } from 'jotai';
import { Home } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { headerLightTextAtom, headerTransparentAtom } from '@/atoms/header';
import { PageContainer } from '@/components/PageContainer';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/Skeleton';
import { ProfileInfoCard } from '@/components/user/ProfileInfoCard';
import { SubmissionDistributionCard } from '@/components/user/SubmissionDistributionCard';
import { UserHeader } from './UserHeader';
import { UserOverviewTab } from './UserOverviewTab';
import { UserSubmissionsTab } from './UserSubmissionsTab';
import { UserActivityTab } from './UserActivityTab';

type UserTab = 'overview' | 'submissions' | 'activity';

/** 顶栏高度（h-16）：头像底边越过它就算「滚过头像」 */
const HEADER_HEIGHT = 64;

const TABS: { value: UserTab; label: string }[] = [
  { value: 'overview', label: '主页' },
  { value: 'submissions', label: '投稿' },
  { value: 'activity', label: '贡献墙' },
];

/** 公开用户主页 /user/:name */
export function UserProfilePage() {
  const { name = '' } = useParams<{ name: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const [bannerFailed, setBannerFailed] = useState(false);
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
  // 自定义背景图才会把顶栏文字转白（兜底渐变是浅色，保持主题色）
  const hasBanner = !!profile && profile.bannerKey !== '' && !bannerFailed;

  // 顶栏叠层：页面顶部保持透明，滚过头像（头像底边越过顶栏）后才恢复毛玻璃。
  // 用 layout effect 让首帧就是透明，避免进入页面时先闪一下毛玻璃顶栏。
  useLayoutEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const el = avatarRowRef.current;
      const passed = el
        ? el.getBoundingClientRect().bottom <= HEADER_HEIGHT
        : window.scrollY > 8;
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

  return (
    /* flex-col：避免 banner 与下方内容的外边距合并，把整页内容一起顶上去 */
    <div className="flex flex-col pb-16">
      {/* 背景图从页面最上沿开始，透明顶栏叠在它上面。
          用 3:1 与「个人中心 → 主页背景图」的裁切/预览保持一致，避免两边显示的构图不同 */}
      <div className="relative -mt-16 aspect-[3/1] min-h-[240px] w-full overflow-hidden bg-surface-2">
        <div className="absolute inset-0">
          {showBanner ? (
            <img
              src={api.uploadFileUrl(profile.bannerKey)}
              alt=""
              width={1200}
              height={400}
              className="h-full w-full object-cover"
              onError={() => setBannerFailed(true)}
            />
          ) : (
            <div className="h-full w-full bg-gradient-to-b from-primary/30 via-primary-tint to-surface-2 dark:from-primary/25 dark:via-primary/10 dark:to-background" />
          )}
        </div>

        {/* 头像 / 昵称 / 签名都在背景图内部，顶部留出透明顶栏的高度 */}
        <div className="relative mx-auto flex min-h-full w-full max-w-[1280px] flex-col justify-end px-6 pb-6 pt-24">
          <UserHeader profile={profile} anchorRef={avatarRowRef} overlayText={showBanner} />
        </div>
      </div>

      <PageContainer width="lg" className="pb-16 pt-0">
        <div className="mt-6 border-b border-line">
          <Tabs
            value={tab}
            onValueChange={(v) =>
              setSearchParams(v === 'overview' ? {} : { tab: v }, { replace: true })
            }
          >
            <TabsList className="h-auto w-full gap-6 border-b-0 bg-transparent p-0">
              {TABS.map((t) => (
                <TabsTrigger key={t.value} value={t.value} className="px-0 pb-3 pt-2">
                  {t.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="min-w-0">
            {tab === 'overview' && <UserOverviewTab name={name} isSelf={profile.isSelf} />}
            {tab === 'submissions' && <UserSubmissionsTab name={name} isSelf={profile.isSelf} />}
            {tab === 'activity' && <UserActivityTab name={name} isSelf={profile.isSelf} />}
          </div>

          <aside className="space-y-4 lg:sticky lg:top-20 lg:self-start">
            <ProfileInfoCard profile={profile} />
            <SubmissionDistributionCard profile={profile} />
          </aside>
        </div>
      </PageContainer>
    </div>
  );
}

/** 整页骨架：banner（内含头像行）+ 标签栏 + 双栏 */
function UserProfileSkeleton() {
  return (
    <div className="flex flex-col pb-16">
      {/* 与真实 banner 同款：3:1 伸到透明顶栏背后，头像行压在背景图内部 */}
      <div className="relative -mt-16 aspect-[3/1] min-h-[240px] w-full overflow-hidden bg-surface-2">
        <div className="mx-auto flex min-h-full w-full max-w-[1280px] flex-col justify-end px-6 pb-6 pt-24">
          <div className="flex items-end gap-4">
            <Skeleton className="h-24 w-24 shrink-0 rounded-full ring-4 ring-background sm:h-28 sm:w-28" />
            <div className="pb-1">
              <Skeleton className="h-6 w-40" />
              <Skeleton className="mt-2 h-4 w-24" />
            </div>
          </div>
          <Skeleton className="mt-4 h-4 w-full max-w-xl" />
        </div>
      </div>
      <PageContainer width="lg" className="pb-16 pt-0">
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="space-y-3">
            <Skeleton className="h-32 w-full rounded-lg" />
            <Skeleton className="h-16 w-full rounded-md" />
            <Skeleton className="h-16 w-full rounded-md" />
          </div>
          <div className="space-y-4">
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
