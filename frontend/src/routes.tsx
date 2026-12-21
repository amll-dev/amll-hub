import { lazy } from 'react';

// 路由级页面统一懒加载
// 命名导出的页面在此映射为 lazy 组件；本文件只导出组件，保证 react-refresh 边界干净
const loadHome = () => import('@/pages/Home').then((m) => ({ default: m.Home }));
const loadNcmParse = () => import('@/pages/NcmParse').then((m) => ({ default: m.NcmParse }));
const loadTtmlReady = () => import('@/pages/TtmlReady').then((m) => ({ default: m.TtmlReady }));
const loadOnlineLyricSearch = () =>
  import('@/pages/OnlineLyricSearch').then((m) => ({ default: m.OnlineLyricSearch }));
const loadRanking = () => import('@/pages/Ranking').then((m) => ({ default: m.Ranking }));
const loadDailyRecommend = () =>
  import('@/pages/DailyRecommend').then((m) => ({ default: m.DailyRecommend }));
const loadViewLyricPage = () =>
  import('@/pages/ViewLyricPage').then((m) => ({ default: m.ViewLyricPage }));
const loadLyricVersionsPage = () =>
  import('@/pages/LyricVersionsPage').then((m) => ({ default: m.LyricVersionsPage }));
const loadOnlineViewLyricPage = () =>
  import('@/pages/OnlineViewLyricPage').then((m) => ({ default: m.OnlineViewLyricPage }));
const loadProfileLayout = () =>
  import('@/pages/profile/ProfileLayout').then((m) => ({ default: m.ProfileLayout }));
const loadProfileHome = () =>
  import('@/pages/profile/ProfileHome').then((m) => ({ default: m.ProfileHome }));
const loadProfileInfo = () =>
  import('@/pages/profile/ProfileInfo').then((m) => ({ default: m.ProfileInfo }));
const loadProfileSecurity = () =>
  import('@/pages/profile/ProfileSecurity').then((m) => ({ default: m.ProfileSecurity }));
const loadProfilePreferences = () =>
  import('@/pages/profile/ProfilePreferences').then((m) => ({ default: m.ProfilePreferences }));
const loadProfileMigration = () =>
  import('@/pages/profile/ProfileMigration').then((m) => ({ default: m.ProfileMigration }));
const loadBindAccount = () =>
  import('@/pages/BindAccount').then((m) => ({ default: m.BindAccount }));
const loadPluginAuthPage = () =>
  import('@/pages/PluginAuthPage').then((m) => ({ default: m.PluginAuthPage }));
const loadGithubCallback = () =>
  import('@/pages/GithubCallback').then((m) => ({ default: m.GithubCallback }));
const loadMessagesPage = () =>
  import('@/pages/MessagesPage').then((m) => ({ default: m.MessagesPage }));
const loadUserProfilePage = () =>
  import('@/pages/user/UserProfilePage').then((m) => ({ default: m.UserProfilePage }));
const loadCreatorCenter = () =>
  import('@/pages/CreatorCenter').then((m) => ({ default: m.CreatorCenter }));
const loadPluginStore = () =>
  import('@/pages/PluginStore').then((m) => ({ default: m.PluginStore }));
const loadPluginDetail = () =>
  import('@/pages/PluginDetail').then((m) => ({ default: m.PluginDetail }));
const loadPluginAdmin = () =>
  import('@/pages/PluginAdmin').then((m) => ({ default: m.PluginAdmin }));
const loadPluginManageDetailPage = () =>
  import('@/pages/PluginManageDetailPage').then((m) => ({ default: m.PluginManageDetailPage }));
const loadReviewCenter = () =>
  import('@/pages/ReviewCenter').then((m) => ({ default: m.ReviewCenter }));
const loadSubmissionDetailPage = () =>
  import('@/pages/SubmissionDetailPage').then((m) => ({ default: m.SubmissionDetailPage }));
const loadRequestDetailPage = () =>
  import('@/pages/creator/RequestDetailPage').then((m) => ({ default: m.RequestDetailPage }));
const loadPlaceholderDetailPage = () =>
  import('@/pages/creator/PlaceholderDetailPage').then((m) => ({
    default: m.PlaceholderDetailPage,
  }));
const loadLyricEditorPage = () =>
  import('@/pages/LyricEditorPage').then((m) => ({ default: m.LyricEditorPage }));
const loadRegister = () => import('@/pages/Register').then((m) => ({ default: m.Register }));
const loadResetPassword = () =>
  import('@/pages/ResetPassword').then((m) => ({ default: m.ResetPassword }));
const loadPlaceholder = () =>
  import('@/pages/Placeholder').then((m) => ({ default: m.Placeholder }));
const loadNotFound = () => import('@/pages/NotFound').then((m) => ({ default: m.NotFound }));
const loadTerms = () => import('@/pages/Terms').then((m) => ({ default: m.Terms }));
const loadPrivacy = () => import('@/pages/Privacy').then((m) => ({ default: m.Privacy }));
const loadDocsLayout = () =>
  import('@/pages/docs/DocsLayout').then((m) => ({ default: m.DocsLayout }));
const loadDocsHome = () => import('@/pages/docs/DocsHome').then((m) => ({ default: m.DocsHome }));
const loadDocDetailPage = () =>
  import('@/pages/docs/DocDetailPage').then((m) => ({ default: m.DocDetailPage }));

export const Home = lazy(loadHome);
export const NcmParse = lazy(loadNcmParse);
export const TtmlReady = lazy(loadTtmlReady);
export const OnlineLyricSearch = lazy(loadOnlineLyricSearch);
export const Ranking = lazy(loadRanking);
export const DailyRecommend = lazy(loadDailyRecommend);
export const ViewLyricPage = lazy(loadViewLyricPage);
export const LyricVersionsPage = lazy(loadLyricVersionsPage);
export const OnlineViewLyricPage = lazy(loadOnlineViewLyricPage);
export const ProfileLayout = lazy(loadProfileLayout);
export const ProfileHome = lazy(loadProfileHome);
export const ProfileInfo = lazy(loadProfileInfo);
export const ProfileSecurity = lazy(loadProfileSecurity);
export const ProfilePreferences = lazy(loadProfilePreferences);
export const ProfileMigration = lazy(loadProfileMigration);
export const BindAccount = lazy(loadBindAccount);
export const PluginAuthPage = lazy(loadPluginAuthPage);
export const GithubCallback = lazy(loadGithubCallback);
export const MessagesPage = lazy(loadMessagesPage);
export const UserProfilePage = lazy(loadUserProfilePage);
export const CreatorCenter = lazy(loadCreatorCenter);
export const PluginStore = lazy(loadPluginStore);
export const PluginDetail = lazy(loadPluginDetail);
export const PluginAdmin = lazy(loadPluginAdmin);
export const PluginManageDetailPage = lazy(loadPluginManageDetailPage);
export const ReviewCenter = lazy(loadReviewCenter);
export const SubmissionDetailPage = lazy(loadSubmissionDetailPage);
export const RequestDetailPage = lazy(loadRequestDetailPage);
export const PlaceholderDetailPage = lazy(loadPlaceholderDetailPage);
export const LyricEditorPage = lazy(loadLyricEditorPage);
export const Register = lazy(loadRegister);
export const ResetPassword = lazy(loadResetPassword);
export const Placeholder = lazy(loadPlaceholder);
export const NotFound = lazy(loadNotFound);
export const Terms = lazy(loadTerms);
export const Privacy = lazy(loadPrivacy);
export const DocsLayout = lazy(loadDocsLayout);
export const DocsHome = lazy(loadDocsHome);
export const DocDetailPage = lazy(loadDocDetailPage);

/** path → 页面 chunk 加载器，供导航链接 hover/focus 时预取（Vite 对重复 import 幂等） */
export const pagePreloads: Record<string, () => Promise<unknown>> = {
  '/': loadHome,
  '/ncm': loadNcmParse,
  '/ttml-ready': loadTtmlReady,
  '/lyrics-search': loadOnlineLyricSearch,
  '/ranking': loadRanking,
  '/daily': loadDailyRecommend,
  '/lyric/:filename': loadViewLyricPage,
  '/lyric/:filename/versions': loadLyricVersionsPage,
  '/online-lyric/:platform/:songId': loadOnlineViewLyricPage,
  '/stats': loadPlaceholder,
  '/docs': loadDocsHome,
  '/docs/:slug': loadDocDetailPage,
  '/profile': loadProfileLayout,
  '/profile/info': loadProfileInfo,
  '/profile/security': loadProfileSecurity,
  '/profile/preferences': loadProfilePreferences,
  '/profile/migration': loadProfileMigration,
  '/bind-account': loadBindAccount,
  '/plugin-auth': loadPluginAuthPage,
  '/messages': loadMessagesPage,
  '/user/:name': loadUserProfilePage,
  '/creator': loadCreatorCenter,
  '/creator/plugins': loadCreatorCenter,
  '/creator/plugins/detail': loadPluginManageDetailPage,
  '/plugins': loadPluginStore,
  '/plugins/admin': loadPluginAdmin,
  '/plugins/:key': loadPluginDetail,
  '/creator/lyrics/detail': loadSubmissionDetailPage,
  '/creator/requests': loadCreatorCenter,
  '/creator/requests/:id': loadRequestDetailPage,
  '/creator/requests/:id/edit': loadCreatorCenter,
  '/creator/placeholders': loadCreatorCenter,
  '/creator/placeholders/:id': loadPlaceholderDetailPage,
  '/creator/placeholders/:id/edit': loadCreatorCenter,
  '/review': loadReviewCenter,
  '/review/plugin': loadPluginManageDetailPage,
  '/review/detail': loadSubmissionDetailPage,
  '/review/editor': loadLyricEditorPage,
  '/register': loadRegister,
  '/reset-password': loadResetPassword,
  '/terms': loadTerms,
  '/privacy': loadPrivacy,
};

/** 预取路由 chunk（幂等，可安全重复调用） */
export function preloadRoute(path: string): void {
  // 动态路由（如 /user/alice）按模板回落到 '/user/:name'
  let loader = pagePreloads[path];
  if (!loader) {
    if (/^\/lyric\/[^/]+\/versions$/.test(path)) {
      loader = pagePreloads['/lyric/:filename/versions'];
    } else if (path.startsWith('/user/')) {
      loader = pagePreloads['/user/:name'];
    } else if (/^\/creator\/requests\/\d+\/edit$/.test(path)) {
      loader = pagePreloads['/creator/requests/:id/edit'];
    } else if (/^\/creator\/requests\/\d+$/.test(path)) {
      loader = pagePreloads['/creator/requests/:id'];
    } else if (/^\/creator\/placeholders\/\d+\/edit$/.test(path)) {
      loader = pagePreloads['/creator/placeholders/:id/edit'];
    } else if (/^\/creator\/placeholders\/\d+$/.test(path)) {
      loader = pagePreloads['/creator/placeholders/:id'];
    } else if (path.startsWith('/plugins/')) {
      loader = pagePreloads['/plugins/:key'];
    } else if (path.startsWith('/docs/')) {
      loader = pagePreloads['/docs/:slug'];
    }
  }
  loader?.().catch(() => {});
}
