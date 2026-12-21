import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAtom } from 'jotai';
import {
  resetCreatorCenter,
  submitTabAtom,
  viewAtom,
  type SubmitTab,
  type View,
} from '@/atoms/creatorCenter';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeft,
  CalendarDays,
  Compass,
  FileText,
  FolderOpen,
  Home,
  ListMusic,
  Package,
  ScrollText,
  Search,
  Upload,
  UserRound,
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { buttonTap, fadeUp, staggerContainer } from '@/lib/motion';
import { formatDateTime, formatGreeting } from '@/lib/format';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { parseMarkupText } from '@/lib/markup';
import { useRecruitmentMe } from '@/hooks/useRecruitment';
import { useRecruitmentSync } from '@/hooks/useRecruitmentSync';
import { CreatorHome } from '@/components/center/CreatorHome';
import { NavItem } from '@/components/NavItem';
import { PageContainer } from '@/components/PageContainer';
import { NotificationBellResponsive } from '@/components/notification/NotificationBellResponsive';
import { statusMeta, LANG_FILTER_OPTIONS } from '@/components/submission/status';
import { SubmissionListPanel } from '@/components/submission/SubmissionListPanel';
import { SubmissionSquareList } from '@/components/submission/SubmissionSquareList';
import { UserAvatar } from '@/components/submission/UserAvatar';
import { UserDisplayName } from '@/components/submission/UserDisplayName';
import { UserLink } from '@/components/user/UserLink';
import {
  AvatarLightningBadge,
  isStaffRole,
  roleLabelOf,
} from '@/components/user/UserIdentityBadge';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { CardDetailSkeleton, ListSkeleton } from '@/components/ui/Skeleton';
import { ListPagination } from '@/components/ui/list-pagination';
import { LyricSubmitForm } from '@/components/creator/LyricSubmitForm';
import { DailyRecommendForm } from '@/components/creator/DailyRecommendForm';
import { SearchIpForm } from '@/components/creator/SearchIpForm';
import { SearchIpDetail } from '@/components/creator/SearchIpDetail';
import { RequestList } from '@/components/petition/RequestList';
import { RequestSubmitPanel } from '@/components/petition/RequestSubmitPanel';
import { RequestEditPanel } from '@/components/petition/RequestEditPanel';
import { PlaceholderList } from '@/components/placeholder/PlaceholderList';
import { PlaceholderSubmitPanel } from '@/components/placeholder/PlaceholderSubmitPanel';
import { PlaceholderEditPanel } from '@/components/placeholder/PlaceholderEditPanel';
import { PluginSubmissionList } from '@/components/plugin/PluginSubmissionList';
import { PluginSubmitForm } from '@/components/plugin/PluginSubmitForm';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { EmptyState } from '@/components/ui/EmptyState';

/** 歌词管理列表分页大小（无限滚动） */
const LIST_PAGE_SIZE = 20;

const submitTabs: { key: SubmitTab; label: string }[] = [
  { key: 'lyrics', label: '歌词投稿' },
  { key: 'daily', label: '每日推荐投稿' },
  { key: 'search-ip', label: '搜索IP显示投稿' },
  { key: 'requests', label: '歌词请愿' },
  { key: 'placeholders', label: '歌词占位' },
  { key: 'plugins', label: '插件投稿' },
];

const submitMenuOptions: { key: SubmitTab; label: string; icon: typeof FileText }[] = [
  { key: 'lyrics', label: '歌词投稿', icon: FileText },
  { key: 'daily', label: '每日推荐投稿', icon: CalendarDays },
  { key: 'search-ip', label: '搜索IP显示投稿', icon: Search },
  { key: 'requests', label: '歌词请愿', icon: ScrollText },
  { key: 'placeholders', label: '歌词占位', icon: ListMusic },
  { key: 'plugins', label: '插件投稿', icon: Package },
];

// 歌词管理下的状态筛选
type LyricsStatusTab = 'all' | 'draft' | 'processing' | 'approved' | 'rejected';

const lyricsStatusTabs: { key: LyricsStatusTab; label: string }[] = [
  { key: 'all', label: '全部稿件' },
  { key: 'draft', label: '草稿' },
  { key: 'processing', label: '进行中' },
  { key: 'approved', label: '已通过' },
  { key: 'rejected', label: '未通过' },
];

// 状态与语言的展示元数据统一在 status.ts（纯模块，不带 marked 依赖）

/** 歌词管理列表（分页：每页 20 条） */
function LyricsList() {
  const [statusTab, setStatusTab] = useState<LyricsStatusTab>('all');
  const [language, setLanguage] = useState('');
  const navigate = useNavigate();

  const openDetail = (id: number) => {
    navigate(`/creator/lyrics/detail?id=${id}`);
  };

  return (
    <motion.div variants={staggerContainer} initial="hidden" animate="show" className="space-y-4">
      {/* 状态筛选 */}
      <motion.div variants={fadeUp} className="flex flex-wrap gap-2">
        {lyricsStatusTabs.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setStatusTab(t.key)}
            className={`rounded-full px-3 py-1 text-xs transition-colors ${
              statusTab === t.key
                ? 'bg-primary text-primary-foreground'
                : 'bg-surface-2 text-ink-2 hover:bg-surface-2 hover:text-foreground'
            }`}
          >
            {t.label}
          </button>
        ))}
      </motion.div>

      {/* 语言筛选 */}
      <motion.div variants={fadeUp} className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-ink-3">语言</span>
        {LANG_FILTER_OPTIONS.map((o) => (
          <button
            key={o.value || '__all__'}
            type="button"
            onClick={() => setLanguage(o.value)}
            className={`rounded-full px-2.5 py-1 text-xs transition-colors ${
              language === o.value
                ? 'bg-primary text-primary-foreground'
                : 'bg-surface-2 text-ink-2 hover:bg-surface-2 hover:text-foreground'
            }`}
          >
            {o.label}
          </button>
        ))}
      </motion.div>

      <SubmissionListPanel
        mode="creator"
        status={statusTab}
        language={language}
        onOpen={openDetail}
      />
    </motion.div>
  );
}

/** 每日推荐管理列表 */
function DailyRecommendList() {
  const [page, setPage] = useState(1);
  const { data, isPending, error } = useQuery({
    queryKey: queryKeys.dailySubmissions(page),
    queryFn: () => api.listDailySubmissions({ page, limit: LIST_PAGE_SIZE }),
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
  const errorMsg = error instanceof Error ? error.message : error ? '加载失败' : '';
  const [detailId, setDetailId] = useState<number | null>(null);

  // 条目减少后当前页可能越界
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  if (detailId !== null) {
    return <DailyRecommendDetail id={detailId} onBack={() => setDetailId(null)} />;
  }

  return (
    <>
      {isPending ? (
        <ListSkeleton rows={6} />
      ) : errorMsg ? (
        <p className="py-12 text-center text-sm text-error">{errorMsg}</p>
      ) : items.length === 0 ? (
        <EmptyState icon={CalendarDays} title="暂无每日推荐投稿" description="换个筛选条件试试" />
      ) : (
        <>
          <p className="mb-3 text-xs text-ink-3">
            共 {total} 条 · 第 {page} / {totalPages} 页
          </p>
          <ul className="space-y-2">
            {items.map((item) => {
              const meta = statusMeta[item.status] ?? {
                label: item.status,
                className: 'bg-surface-2 text-ink-2',
              };
              return (
                <li
                  key={item.id}
                  className="cursor-pointer rounded-md border border-line bg-background px-4 py-3 transition-colors hover:bg-surface-2"
                  onClick={() => setDetailId(item.id)}
                >
                  <div className="flex items-center gap-2">
                    <span className="shrink-0 text-xs text-ink-3">{item.date}</span>
                    <span className="truncate font-medium text-foreground">
                      {item.songName} - {item.artist}
                    </span>
                    <Badge
                      variant="outline"
                      className={`shrink-0 inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-xs ${meta.className} border-transparent`}
                    >
                      {meta.label}
                    </Badge>
                  </div>
                  <p className="mt-1 text-xs text-ink-3">提交于 {formatDateTime(item.createdAt)}</p>
                </li>
              );
            })}
          </ul>
          <ListPagination page={page} totalPages={totalPages} onPageChange={setPage} />
        </>
      )}
    </>
  );
}

/** 每日推荐投稿详情 */
function DailyRecommendDetail({ id, onBack }: { id: number; onBack: () => void }) {
  const {
    data: detail,
    isPending,
    error,
  } = useQuery({
    queryKey: queryKeys.dailySubmission(id),
    queryFn: () => api.getDailySubmission(id),
    staleTime: 15_000,
  });
  const errorMsg = error instanceof Error ? error.message : error ? '加载失败' : '';

  if (isPending) {
    return <CardDetailSkeleton />;
  }
  if (errorMsg || !detail) {
    return (
      <div className="py-12 text-center">
        <p className="text-sm text-error">{errorMsg || '未找到该投稿'}</p>
        <button
          type="button"
          onClick={onBack}
          className="mt-4 inline-flex h-9 items-center rounded-md border border-line bg-card px-4 text-sm text-ink-2 hover:bg-surface-2"
        >
          返回列表
        </button>
      </div>
    );
  }

  const meta = statusMeta[detail.status] ?? {
    label: detail.status,
    className: 'bg-surface-2 text-ink-2',
  };
  const coverUrl = detail.coverKey ? api.dailyCoverUrl(detail.coverKey) : '';
  const commentHtml = parseMarkupText(detail.comment || '');
  const submitterDisplayName =
    typeof detail.submitterInfo?.displayName === 'string'
      ? detail.submitterInfo.displayName
      : undefined;
  const submitterAvatar =
    typeof detail.submitterInfo?.avatar === 'string' ? detail.submitterInfo.avatar : '';

  return (
    <div>
      <button
        type="button"
        onClick={onBack}
        className="mb-4 inline-flex items-center gap-1 text-sm text-ink-2 hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        返回列表
      </button>

      <div className="rounded-lg border border-line bg-card p-6">
        <div className="flex flex-wrap items-center gap-3">
          <span className="shrink-0 rounded bg-surface-2 px-2 py-1 text-xs text-ink-2">
            {detail.date}
          </span>
          <h3 className="text-lg font-semibold text-foreground">{detail.songName}</h3>
          <Badge
            variant="outline"
            className={`shrink-0 inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-xs ${meta.className} border-transparent`}
          >
            {meta.label}
          </Badge>
        </div>
        <p className="mt-1 text-sm text-ink-2">{detail.artist}</p>
        {detail.ncmId && <p className="mt-1 text-xs text-ink-3">网易云ID：{detail.ncmId}</p>}

        {coverUrl && (
          <img
            src={coverUrl}
            alt={detail.songName}
            width={160}
            height={160}
            loading="lazy"
            decoding="async"
            className="mt-4 h-40 w-40 rounded-md border border-line object-cover"
          />
        )}

        <div className="mt-4">
          <p className="mb-2 text-xs font-medium text-ink-3">推荐语：</p>
          <div
            className="rounded-md border border-line bg-background p-4 text-sm leading-relaxed text-ink-2"
            dangerouslySetInnerHTML={{ __html: commentHtml }}
          />
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
          <UserLink username={detail.submitter} className="inline-flex min-w-0 items-center gap-2">
            <UserAvatar
              avatar={submitterAvatar}
              name={submitterDisplayName || detail.submitter}
              size={20}
              username={detail.submitter}
            />
            <span className="font-medium text-foreground">
              <UserDisplayName displayName={submitterDisplayName} username={detail.submitter} />
            </span>
          </UserLink>
          <span className="text-xs text-ink-3">提交于 {formatDateTime(detail.createdAt)}</span>
        </div>
      </div>
    </div>
  );
}

/** 搜索IP管理列表 */
function SearchIpList() {
  const [page, setPage] = useState(1);
  const { data, isPending, error } = useQuery({
    queryKey: queryKeys.searchIpSubmissions('mine', undefined, page),
    queryFn: () => api.listSearchIpSubmissions({ page, limit: LIST_PAGE_SIZE }),
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
  const errorMsg = error instanceof Error ? error.message : error ? '加载失败' : '';
  const [detailId, setDetailId] = useState<number | null>(null);

  // 条目减少后当前页可能越界
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  // 点击进入详情
  if (detailId !== null) {
    return <SearchIpDetail id={detailId} onBack={() => setDetailId(null)} />;
  }

  return (
    <>
      {isPending ? (
        <ListSkeleton rows={6} />
      ) : errorMsg ? (
        <p className="py-12 text-center text-sm text-error">{errorMsg}</p>
      ) : items.length === 0 ? (
        <EmptyState icon={Search} title="暂无搜索IP投稿" description="换个筛选条件试试" />
      ) : (
        <>
          <p className="mb-3 text-xs text-ink-3">
            共 {total} 条 · 第 {page} / {totalPages} 页
          </p>
          <ul className="space-y-2">
            {items.map((item) => {
              const meta = statusMeta[item.status] ?? {
                label: item.status,
                className: 'bg-surface-2 text-ink-2',
              };
              return (
                <li
                  key={item.id}
                  className="cursor-pointer rounded-md border border-line bg-background px-4 py-3 transition-colors hover:bg-surface-2"
                  onClick={() => setDetailId(item.id)}
                >
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium text-foreground">
                      {item.title || '未命名'}
                    </span>
                    <Badge
                      variant="outline"
                      className={`shrink-0 inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-xs ${meta.className} border-transparent`}
                    >
                      {meta.label}
                    </Badge>
                  </div>
                  <p className="mt-1 text-xs text-ink-3">{formatDateTime(item.createdAt)}</p>
                </li>
              );
            })}
          </ul>
          <ListPagination page={page} totalPages={totalPages} onPageChange={setPage} />
        </>
      )}
    </>
  );
}

/** 搜索IP投稿详情（见 components/creator/SearchIpDetail.tsx） */

/** 创作中心内部路由：在这些页面之间切换时不要复位视图状态 */
function isCreatorCenterPath(path: string) {
  return (
    path === '/creator' ||
    path === '/creator/plugins' ||
    path === '/creator/requests' ||
    path === '/creator/placeholders' ||
    path === '/creator/gallery' ||
    /^\/creator\/requests\/\d+\/edit$/.test(path) ||
    /^\/creator\/placeholders\/\d+\/edit$/.test(path)
  );
}

export function CreatorCenter() {
  const { user, openLogin } = useAuth();
  const queryClient = useQueryClient();
  useRecruitmentSync(Boolean(user));
  const participation = useRecruitmentMe(user?.name, Boolean(user));
  const exitRecruitment = useMutation({
    mutationFn: api.reviewerRecruitment.exit,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.recruitmentRoot });
    },
  });
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  // 页面状态存全局 atoms（卸载时复位，语义同原 useState）
  const [view, setView] = useAtom(viewAtom);
  const [submitTab, setSubmitTab] = useAtom(submitTabAtom);

  // 投稿下拉菜单 hover 开关：纯局部一次性 UI 状态，保留 useState
  const [submitMenuOpen, setSubmitMenuOpen] = useState(false);

  // 离开页面时复位；仅在真正离开创作中心时执行，内部路由切换保留当前视图
  useEffect(
    () => () => {
      if (!isCreatorCenterPath(window.location.pathname)) resetCreatorCenter();
    },
    []
  );

  // 支持 ?tab=lyrics|daily|search-ip|requests|placeholders|plugins 直达对应投稿表单
  useEffect(() => {
    const tab = searchParams.get('tab');
    if (tab === 'plugins') {
      setSubmitTab('plugins');
      setView('submit');
      return;
    }
    if (
      tab === 'lyrics' ||
      tab === 'daily' ||
      tab === 'search-ip' ||
      tab === 'requests' ||
      tab === 'placeholders'
    ) {
      setSubmitTab(tab);
      setView('submit');
    }
  }, [searchParams, setSubmitTab, setView]);

  // 歌词请愿列表对游客开放
  const onRequestsRoute = location.pathname === '/creator/requests';
  // 歌词制作占位列表
  const onPlaceholdersRoute = location.pathname === '/creator/placeholders';
  // 投稿广场对游客开放
  const onGalleryRoute = location.pathname === '/creator/gallery';
  // 插件管理入口：/creator/plugins 映射到内容管理的插件 Tab
  const onPluginsRoute = location.pathname === '/creator/plugins';
  // 编辑请愿
  const editMatch = /^\/creator\/requests\/(\d+)\/edit$/.exec(location.pathname);
  const editingId = editMatch ? Number(editMatch[1]) : null;
  // 编辑占位
  const editPlaceholderMatch = /^\/creator\/placeholders\/(\d+)\/edit$/.exec(location.pathname);
  const editingPlaceholderId = editPlaceholderMatch ? Number(editPlaceholderMatch[1]) : null;

  useEffect(() => {
    if (onRequestsRoute) setView('requests');
    else if (editingId) setView('request-edit');
    else if (onPlaceholdersRoute) setView('placeholders');
    else if (editingPlaceholderId) setView('placeholder-edit');
    else if (onPluginsRoute) setView('plugins');
    else if (onGalleryRoute) setView('gallery');
  }, [
    onRequestsRoute,
    editingId,
    onPlaceholdersRoute,
    editingPlaceholderId,
    onPluginsRoute,
    onGalleryRoute,
    setView,
  ]);

  // 支持 ?view=lyrics 等参数直接恢复管理视图（歌词详情页返回时使用）
  useEffect(() => {
    if (location.pathname !== '/creator') return;
    const viewParam = searchParams.get('view');
    if (!viewParam) return;
    const allowed: View[] = [
      'home',
      'lyrics',
      'daily',
      'search-ip',
      'my-requests',
      'my-placeholders',
      'requests',
      'placeholders',
      'plugins',
      'gallery',
    ];
    if (allowed.includes(viewParam as View)) {
      setView(viewParam as View);
    }
  }, [location.pathname, searchParams, setView]);

  // 侧边栏切换视图：只在 /creator 同步地址栏参数，不改变路径，避免组件重挂载闪屏
  const goView = (next: View) => {
    setView(next);
    if (location.pathname === '/creator') {
      navigate(`/creator?view=${next}`, { replace: true });
    } else if (location.pathname === '/creator/gallery' && user && next !== 'gallery') {
      // 已登录用户从广场离开时回到创作中心，同步地址栏参数
      navigate(`/creator?view=${next}`, { replace: true });
    }
  };

  // 插件管理同样在当前页面内切换，不跳独立路由
  const goPlugins = () => {
    setView('plugins');
    if (location.pathname === '/creator') {
      navigate('/creator?view=plugins', { replace: true });
    }
  };

  // 未登录拦截（请愿 / 占位列表 / 投稿广场对游客开放）
  if (!user && !onRequestsRoute && !onPlaceholdersRoute && !onGalleryRoute) {
    return (
      <PageContainer className="py-32 text-center">
        <h1 className="text-2xl font-bold tracking-tight">请先登录</h1>
        <p className="mt-3 text-ink-2">登录后可进入创作中心</p>
        <motion.button
          type="button"
          onClick={() => openLogin()}
          {...buttonTap}
          className={buttonVariants({ className: 'mt-8' })}
        >
          去登录
        </motion.button>
      </PageContainer>
    );
  }

  const initial = (user?.displayName || user?.name || '?').charAt(0).toUpperCase();

  return (
    // 锁定视口高度：顶栏与侧边栏固定，只有右侧内容区独立滚动
    <div className="flex h-dvh flex-col overflow-hidden bg-background">
      {/* 顶栏 */}
      <header className="z-50 shrink-0 border-b border-line bg-card/80 backdrop-blur-xl">
        <div className="flex h-16 items-center justify-between px-6">
          {/* 左：logo + 标题 + 返回主站 */}
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-4">
              <Link to="/">
                <img
                  src="/logo.png"
                  alt="AMLL-Hub"
                  width={32}
                  height={32}
                  className="h-8 w-8 rounded-md object-contain"
                />
              </Link>
              <div className="relative">
                <span className="text-lg font-bold tracking-tight text-foreground">
                  AMLL Hub 创作中心
                </span>
                <span className="absolute inset-x-0 top-full mt-0.5 whitespace-nowrap text-center text-[11px] leading-none text-ink-3">
                  测试版本，不代表最终品质
                </span>
              </div>
              <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-500">
                测试版
              </span>
            </div>
            <Separator orientation="vertical" className="mx-1 h-5" />
            <Link
              to="/"
              className="flex items-center gap-1 text-sm text-ink-2 transition-colors hover:text-primary"
            >
              <ArrowLeft className="h-4 w-4" />
              返回主站
            </Link>
          </div>
          {/* 右：消息通知 + 头像 + 欢迎语 */}
          <div className="flex items-center gap-4">
            {user && (
              <>
                <NotificationBellResponsive />
                <Separator orientation="vertical" className="mx-1 h-5" />
              </>
            )}
            {user ? (
              <div className="flex items-center gap-2">
                <div className="relative shrink-0">
                  <div
                    className={`flex h-9 w-9 items-center justify-center overflow-hidden rounded-full text-sm font-semibold ${
                      user.avatar ? '' : 'bg-primary text-primary-foreground'
                    }`}
                  >
                    {user.avatar ? (
                      <img
                        src={user.avatar}
                        alt={user.displayName || user.name}
                        width={36}
                        height={36}
                        decoding="async"
                        className="h-9 w-9 rounded-full object-cover"
                      />
                    ) : (
                      initial
                    )}
                  </div>
                  {isStaffRole(user) && (
                    <AvatarLightningBadge
                      label={roleLabelOf(user.isAdmin, user.isReviewer)}
                      size={14}
                    />
                  )}
                </div>
                <span className="hidden text-sm text-ink-2 sm:inline">
                  {formatGreeting()}，{user.displayName || user.name}
                </span>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => openLogin(`${location.pathname}${location.search}`)}
                className={buttonVariants({ size: 'sm' })}
              >
                登录
              </button>
            )}
          </div>
        </div>
      </header>

      {/* 主体：侧边栏 + 主内容区（底部留出固定 footer 的空间） */}
      <div className="flex min-h-0 w-full flex-1 gap-6 px-6 py-6 pb-[76px]">
        {/* 左侧边栏 */}
        <aside className="hidden w-56 shrink-0 md:block">
          {/* 投稿按钮区 */}
          {user && (
            <div
              className="relative"
              onMouseEnter={() => setSubmitMenuOpen(true)}
              onMouseLeave={() => setSubmitMenuOpen(false)}
            >
              <button
                type="button"
                onClick={() => {
                  setSubmitTab('lyrics');
                  setView('submit');
                }}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-md bg-primary text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-hover"
              >
                <Upload className="h-4 w-4" />
                投稿
              </button>
              <AnimatePresence>
                {submitMenuOpen && (
                  <motion.div
                    initial={{ opacity: 0, x: -8 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -8 }}
                    transition={{ duration: 0.15 }}
                    className="absolute left-full top-0 z-50 ml-2 w-48 overflow-hidden rounded-md border border-line bg-card py-1 shadow-lg"
                  >
                    {submitMenuOptions.map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => {
                          setSubmitTab(opt.key);
                          setView('submit');
                          setSubmitMenuOpen(false);
                        }}
                        className="flex w-full items-center gap-2 px-4 py-2.5 text-sm text-ink-2 transition-colors hover:bg-surface-2 hover:text-primary"
                      >
                        <opt.icon className="h-4 w-4" />
                        {opt.label}
                      </button>
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}

          {/* 导航菜单 */}
          <nav className="mt-6 space-y-6">
            {user && (
              <div>
                <p className="mb-2 px-3 text-xs font-medium uppercase tracking-wider text-ink-3">
                  内容管理
                </p>
                <div className="space-y-1">
                  <NavItem
                    icon={<Home className="h-4 w-4" />}
                    label="首页"
                    active={view === 'home'}
                    onClick={() => goView('home')}
                  />
                  <NavItem
                    icon={<FolderOpen className="h-4 w-4" />}
                    label="歌词管理"
                    active={view === 'lyrics'}
                    onClick={() => goView('lyrics')}
                  />
                  <NavItem
                    icon={<CalendarDays className="h-4 w-4" />}
                    label="每日推荐管理"
                    active={view === 'daily'}
                    onClick={() => goView('daily')}
                  />
                  <NavItem
                    icon={<Search className="h-4 w-4" />}
                    label="搜索IP管理"
                    active={view === 'search-ip'}
                    onClick={() => goView('search-ip')}
                  />
                  <NavItem
                    icon={<Package className="h-4 w-4" />}
                    label="插件管理"
                    active={view === 'plugins'}
                    onClick={goPlugins}
                  />
                  <NavItem
                    icon={<UserRound className="h-4 w-4" />}
                    label="我的请愿"
                    active={view === 'my-requests'}
                    onClick={() => goView('my-requests')}
                  />
                  <NavItem
                    icon={<ListMusic className="h-4 w-4" />}
                    label="我的占位"
                    active={view === 'my-placeholders'}
                    onClick={() => goView('my-placeholders')}
                  />
                </div>
              </div>
            )}
            <div>
              <p className="mb-2 px-3 text-xs font-medium uppercase tracking-wider text-ink-3">
                社区互动
              </p>
              <div className="space-y-1">
                <NavItem
                  icon={<Compass className="h-4 w-4" />}
                  label="投稿广场"
                  active={view === 'gallery'}
                  onClick={() => goView('gallery')}
                />
                <NavItem
                  icon={<ScrollText className="h-4 w-4" />}
                  label="歌词请愿"
                  active={view === 'requests'}
                  onClick={() => goView('requests')}
                />
                <NavItem
                  icon={<ListMusic className="h-4 w-4" />}
                  label="歌词占位"
                  active={view === 'placeholders'}
                  onClick={() => goView('placeholders')}
                />
              </div>
            </div>
          </nav>
          {participation.data?.member && (
            <div className="mt-6 px-3">
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="outline" className="w-full" disabled={exitRecruitment.isPending}>
                    退出审核招募
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>确认退出审核招募？</AlertDialogTitle>
                    <AlertDialogDescription>
                      退出后将清除本期招募的参与进度，已提交的歌词仍会保留。再次参与将重新计数。
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>取消</AlertDialogCancel>
                    <AlertDialogAction onClick={() => exitRecruitment.mutate()}>
                      确认退出
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
              {exitRecruitment.error && (
                <p role="alert" className="mt-2 text-xs text-error">
                  {exitRecruitment.error instanceof Error
                    ? exitRecruitment.error.message
                    : '退出失败，请重试'}
                </p>
              )}
            </div>
          )}
        </aside>

        {/* 主内容区：grid 重叠布局，新旧视图交叉淡入淡出 */}
        <main className="no-scrollbar grid min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)] overflow-x-clip overflow-y-auto">
          <AnimatePresence>
            {/* 首页（依赖登录态数据，游客不渲染） */}
            {view === 'home' && user && (
              <motion.div
                key="home"
                initial={false}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, pointerEvents: 'none' }}
                transition={{ duration: 0.15 }}
                className="col-start-1 row-start-1 min-w-0 self-start"
              >
                <CreatorHome
                  onOpenSubmission={(id) => navigate(`/creator/lyrics/detail?id=${id}`)}
                  onGoSubmitTab={(tab) => {
                    setSubmitTab(tab);
                    setView('submit');
                  }}
                  onGoView={(next) => goView(next)}
                  onGoPlugins={goPlugins}
                />
              </motion.div>
            )}

            {/* 投稿广场 */}
            {view === 'gallery' && (
              <motion.div
                key="gallery"
                initial={false}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, pointerEvents: 'none' }}
                transition={{ duration: 0.15 }}
                className="col-start-1 row-start-1 min-w-0 self-start rounded-lg border border-line bg-card p-6"
              >
                <SubmissionSquareList />
              </motion.div>
            )}

            {/* 歌词请愿 */}
            {view === 'requests' && (
              <motion.div
                key="requests"
                initial={false}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, pointerEvents: 'none' }}
                transition={{ duration: 0.15 }}
                className="col-start-1 row-start-1 min-w-0 self-start rounded-lg border border-line bg-card p-6"
              >
                <RequestList
                  scope="all"
                  onCreate={() => {
                    setSubmitTab('requests');
                    setView('submit');
                  }}
                />
              </motion.div>
            )}

            {/* 编辑请愿 */}
            {view === 'request-edit' && editingId && (
              <motion.div
                key="request-edit"
                initial={false}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, pointerEvents: 'none' }}
                transition={{ duration: 0.15 }}
                className="col-start-1 row-start-1 min-w-0 self-start rounded-lg border border-line bg-card p-6 pb-[100px]"
              >
                <RequestEditPanel id={editingId} />
              </motion.div>
            )}

            {/* 歌词管理 */}
            {view === 'lyrics' && (
              <motion.div
                key="lyrics"
                initial={false}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, pointerEvents: 'none' }}
                transition={{ duration: 0.15 }}
                className="col-start-1 row-start-1 min-w-0 self-start rounded-lg border border-line bg-card p-6"
              >
                <h2 className="mb-4 text-xl font-bold tracking-tight text-foreground">歌词管理</h2>
                <LyricsList />
              </motion.div>
            )}

            {/* 每日推荐管理 */}
            {view === 'daily' && (
              <motion.div
                key="daily"
                initial={false}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, pointerEvents: 'none' }}
                transition={{ duration: 0.15 }}
                className="col-start-1 row-start-1 min-w-0 self-start rounded-lg border border-line bg-card p-6"
              >
                <h2 className="mb-4 text-xl font-bold tracking-tight text-foreground">
                  每日推荐管理
                </h2>
                <DailyRecommendList />
              </motion.div>
            )}

            {/* 搜索IP管理 */}
            {view === 'search-ip' && (
              <motion.div
                key="search-ip"
                initial={false}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, pointerEvents: 'none' }}
                transition={{ duration: 0.15 }}
                className="col-start-1 row-start-1 min-w-0 self-start rounded-lg border border-line bg-card p-6"
              >
                <h2 className="mb-4 text-xl font-bold tracking-tight text-foreground">
                  搜索IP管理
                </h2>
                <SearchIpList />
              </motion.div>
            )}

            {/* 我的请愿 */}
            {view === 'my-requests' && (
              <motion.div
                key="my-requests"
                initial={false}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, pointerEvents: 'none' }}
                transition={{ duration: 0.15 }}
                className="col-start-1 row-start-1 min-w-0 self-start rounded-lg border border-line bg-card p-6"
              >
                <h2 className="mb-4 text-xl font-bold tracking-tight text-foreground">我的请愿</h2>
                <RequestList
                  scope="mine"
                  onCreate={() => {
                    setSubmitTab('requests');
                    setView('submit');
                  }}
                />
              </motion.div>
            )}

            {/* 歌词占位 */}
            {view === 'placeholders' && (
              <motion.div
                key="placeholders"
                initial={false}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, pointerEvents: 'none' }}
                transition={{ duration: 0.15 }}
                className="col-start-1 row-start-1 min-w-0 self-start rounded-lg border border-line bg-card p-6"
              >
                <PlaceholderList
                  scope="all"
                  onCreate={() => {
                    setSubmitTab('placeholders');
                    setView('submit');
                  }}
                />
              </motion.div>
            )}

            {/* 我的占位 */}
            {view === 'my-placeholders' && (
              <motion.div
                key="my-placeholders"
                initial={false}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, pointerEvents: 'none' }}
                transition={{ duration: 0.15 }}
                className="col-start-1 row-start-1 min-w-0 self-start rounded-lg border border-line bg-card p-6"
              >
                <h2 className="mb-4 text-xl font-bold tracking-tight text-foreground">我的占位</h2>
                <PlaceholderList
                  scope="mine"
                  onCreate={() => {
                    setSubmitTab('placeholders');
                    setView('submit');
                  }}
                />
              </motion.div>
            )}

            {/* 编辑占位 */}
            {view === 'placeholder-edit' && editingPlaceholderId && (
              <motion.div
                key="placeholder-edit"
                initial={false}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, pointerEvents: 'none' }}
                transition={{ duration: 0.15 }}
                className="col-start-1 row-start-1 min-w-0 self-start rounded-lg border border-line bg-card p-6 pb-[100px]"
              >
                <PlaceholderEditPanel id={editingPlaceholderId} />
              </motion.div>
            )}

            {/* 插件管理 */}
            {view === 'plugins' && (
              <motion.div
                key="plugins"
                initial={false}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, pointerEvents: 'none' }}
                transition={{ duration: 0.15 }}
                className="col-start-1 row-start-1 min-w-0 self-start rounded-lg border border-line bg-card p-6 pb-[100px]"
              >
                <PluginSubmissionList
                  onManage={(key) =>
                    navigate(`/creator/plugins/detail?key=${encodeURIComponent(key)}`)
                  }
                />
              </motion.div>
            )}

            {/* 投稿表单 */}
            {view === 'submit' && (
              <motion.div
                key="submit"
                initial={false}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, pointerEvents: 'none' }}
                transition={{ duration: 0.15 }}
                className="col-start-1 row-start-1 min-w-0 self-start rounded-lg border border-line bg-card p-6 pb-[100px]"
              >
                {/* Tab 栏 */}
                <div className="flex border-b border-line">
                  {submitTabs.map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => setSubmitTab(t.key)}
                      className={`relative px-4 py-3 text-sm font-medium transition-colors ${
                        submitTab === t.key ? 'text-primary' : 'text-ink-2 hover:text-foreground'
                      }`}
                    >
                      {t.label}
                      {submitTab === t.key && (
                        <motion.span
                          layoutId="submit-tab-indicator"
                          className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-primary"
                          transition={{ type: 'spring', stiffness: 500, damping: 35 }}
                        />
                      )}
                    </button>
                  ))}
                </div>

                {/* Tab 内容 */}
                <div className="relative pt-6">
                  <AnimatePresence mode="popLayout">
                    <motion.div
                      key={submitTab}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, pointerEvents: 'none' }}
                      transition={{ duration: 0.18 }}
                    >
                      {submitTab === 'lyrics' && (
                        <LyricSubmitForm
                          onSuccess={() => {
                            setView('lyrics');
                          }}
                        />
                      )}
                      {submitTab === 'daily' && (
                        <DailyRecommendForm
                          onSuccess={(date) => {
                            navigate(`/daily?date=${encodeURIComponent(date)}`);
                          }}
                        />
                      )}
                      {submitTab === 'search-ip' && <SearchIpForm />}
                      {submitTab === 'plugins' && (
                        <PluginSubmitForm
                          onSuccess={() => {
                            navigate('/creator/plugins');
                            setView('plugins');
                          }}
                        />
                      )}
                      {submitTab === 'requests' && (
                        <RequestSubmitPanel
                          onSuccess={({ id, merged }) => {
                            if (merged) {
                              navigate(`/creator/requests/${id}`);
                              return;
                            }
                            setView('my-requests');
                          }}
                        />
                      )}
                      {submitTab === 'placeholders' && (
                        <PlaceholderSubmitPanel
                          onSuccess={({ id }) => {
                            navigate(`/creator/placeholders/${id}`);
                          }}
                        />
                      )}
                    </motion.div>
                  </AnimatePresence>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </main>
      </div>

      {/* 底部提示：固定在屏幕底部 */}
      <footer className="fixed inset-x-0 bottom-0 z-40 flex items-center justify-center gap-2 border-t border-line bg-card/90 py-3 backdrop-blur-xl">
        <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-500">
          测试版
        </span>
        <span className="text-xs text-ink-3">测试版本，不代表最终品质</span>
      </footer>
    </div>
  );
}
