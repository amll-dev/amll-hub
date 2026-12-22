import type { ReactNode } from 'react';
import { Navigate, createBrowserRouter } from 'react-router-dom';
import { Layout } from '@/App';
import { RouteErrorBoundary } from '@/components/ErrorBoundary';
import { RouteGuard, type RouteRequirement } from '@/components/RouteGuard';
import { LyricEditorShell } from '@/components/review/LyricEditorShell';
import {
  BindAccount,
  CreatorCenter,
  DailyRecommend,
  DocDetailPage,
  DocsHome,
  DocsLayout,
  GithubCallback,
  Home,
  LyricEditorPage,
  LyricVersionsPage,
  MessagesPage,
  NcmParse,
  NotFound,
  OnlineLyricSearch,
  OnlineViewLyricPage,
  Placeholder,
  PlaceholderDetailPage,
  PluginAdmin,
  PluginAuthPage,
  PluginDetail,
  PluginManageDetailPage,
  PluginStore,
  ProfileHome,
  ProfileInfo,
  ProfileLayout,
  ProfileMigration,
  ProfilePreferences,
  ProfileSecurity,
  Ranking,
  Register,
  RequestDetailPage,
  ResetPassword,
  ReviewCenter,
  SubmissionDetailPage,
  Terms,
  Privacy,
  TtmlReady,
  UserProfilePage,
  ViewLyricPage,
} from '@/routes';

/** 需要登录 / 权限的页面统一套这层，避免每个页面各写一遍判断 */
const guard = (require: RouteRequirement, element: ReactNode) => (
  <RouteGuard require={require}>{element}</RouteGuard>
);

export const router = createBrowserRouter([
  {
    path: '/review/editor/:id',
    element: <LyricEditorShell>{guard('reviewer', <LyricEditorPage />)}</LyricEditorShell>,
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: '/creator/lyrics/editor/:id',
    element: (
      <LyricEditorShell>{guard('auth', <LyricEditorPage mode="creator" />)}</LyricEditorShell>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  // GitHub OAuth 回调落地页：不套站点布局，写入 token 后立即跳转
  {
    path: '/auth/github/callback',
    element: <GithubCallback />,
    errorElement: <RouteErrorBoundary />,
  },
  {
    element: <Layout />,
    // 懒加载页面抛错 / chunk 加载失败时整树兜底，避免白屏
    errorElement: <RouteErrorBoundary />,
    children: [
      { path: '/', element: <Home /> },
      { path: '/ncm', element: <NcmParse /> },
      { path: '/ttml-ready', element: <TtmlReady /> },
      { path: '/lyrics-search', element: <OnlineLyricSearch /> },
      { path: '/ranking', element: <Ranking /> },
      { path: '/daily', element: <DailyRecommend /> },
      { path: '/lyric/:filename', element: <ViewLyricPage /> },
      { path: '/lyric/:filename/versions', element: <LyricVersionsPage /> },
      { path: '/online-lyric/:platform/:songId', element: <OnlineViewLyricPage /> },
      { path: '/stats', element: <Placeholder title="统计" /> },
      {
        path: '/docs',
        element: <DocsLayout />,
        children: [
          { index: true, element: <DocsHome /> },
          { path: ':slug', element: <DocDetailPage /> },
        ],
      },
      {
        path: '/profile',
        element: <ProfileLayout />,
        children: [
          { index: true, element: <ProfileHome /> },
          { path: 'info', element: <ProfileInfo /> },
          { path: 'security', element: <ProfileSecurity /> },
          { path: 'preferences', element: <ProfilePreferences /> },
          { path: 'migration', element: <ProfileMigration /> },
        ],
      },
      { path: '/user/:name', element: <UserProfilePage /> },
      { path: '/bind-account', element: <BindAccount /> },
      { path: '/plugin-auth', element: <PluginAuthPage /> },
      { path: '/messages', element: <MessagesPage /> },
      { path: '/creator', element: guard('auth', <CreatorCenter />) },
      // 投稿广场与详情公开可读（支持游客浏览），登录后可评论
      { path: '/creator/gallery', element: <CreatorCenter /> },
      {
        path: '/creator/gallery/detail',
        element: (
          <SubmissionDetailPage
            isReviewer={false}
            backPath="/creator/gallery"
            backLabel="返回投稿广场"
          />
        ),
      },
      { path: '/creator/plugins', element: guard('auth', <CreatorCenter />) },
      { path: '/creator/plugins/detail', element: guard('auth', <PluginManageDetailPage />) },
      { path: '/plugins', element: <PluginStore /> },
      { path: '/plugins/player', element: <Navigate to="/plugins?store=player" replace /> },
      { path: '/plugins/submit', element: <Navigate to="/creator?tab=plugins" replace /> },
      {
        path: '/plugins/player/submit',
        element: <Navigate to="/creator?tab=plugins" replace />,
      },
      { path: '/plugins/admin', element: guard('admin', <PluginAdmin />) },
      { path: '/plugins/:key', element: <PluginDetail /> },
      { path: '/creator/requests', element: guard('auth', <CreatorCenter />) },
      { path: '/creator/requests/:id/edit', element: guard('auth', <CreatorCenter />) },
      // 请愿详情对外公开（支持/评论需要游客可读），只有编辑入口需要登录
      { path: '/creator/requests/:id', element: <RequestDetailPage /> },
      // 歌词制作占位：列表与详情公开，只有创建/编辑需要登录
      { path: '/creator/placeholders', element: <CreatorCenter /> },
      { path: '/creator/placeholders/:id/edit', element: guard('auth', <CreatorCenter />) },
      { path: '/creator/placeholders/:id', element: <PlaceholderDetailPage /> },
      {
        path: '/creator/lyrics/detail',
        // 非草稿投稿详情公开可读；未登录用户仅查看，编辑/审核操作仍需要对应权限
        element: (
          <SubmissionDetailPage
            isReviewer={false}
            backPath="/creator?view=lyrics"
            backLabel="返回歌词管理"
          />
        ),
      },
      { path: '/review', element: guard('reviewer', <ReviewCenter />) },
      { path: '/review/plugin', element: guard('reviewer', <PluginManageDetailPage reviewMode />) },
      {
        path: '/review/detail',
        element: guard(
          'reviewer',
          <SubmissionDetailPage
            isReviewer={true}
            backPath="/review?view=content"
            backLabel="返回歌词审核"
          />
        ),
      },
      { path: '/register', element: <Register /> },
      { path: '/reset-password', element: <ResetPassword /> },
      { path: '/terms', element: <Terms /> },
      { path: '/privacy', element: <Privacy /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]);
