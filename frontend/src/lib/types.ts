import type { RevisionDiffSnapshot } from '@/lib/review/revision-diff';

// 后端统一响应格式 { code, message, data }
export interface ApiResponse<T> {
  code: number;
  message: string;
  data?: T;
}

export interface RecruitmentConditions {
  validSubmissions: number;
  approvalsPerSubmission: number;
  revisionsPerSubmission: number;
  submissionsPerLanguage: number;
  maxAttempts: number;
}
export interface RecruitmentPayload {
  id: string;
  announcement: string;
  languages: string[];
  conditions: RecruitmentConditions;
  endsOn?: string;
  targetMembers?: number;
}
export interface ReviewerRecruitment extends RecruitmentPayload {
  startsOn: string;
  endedOn?: string;
  status: 'active' | 'ending' | 'ended';
  participantCount: number;
  completedCount: number;
}
export interface ReviewerRecruitmentMember {
  username: string;
  userInfo: UserInfo;
  validSubmissions: number;
  requiredSubmissions: number;
  attempts: number;
  status: string;
}
export interface RecruitmentSubmission {
  id: number;
  title: string;
  submitter: string;
  status: SubmissionStatus;
  approvals: number;
  requiredApprovals: number;
  revisions: number;
}
export interface RecruitmentDashboard {
  active: ReviewerRecruitment | null;
  history: ReviewerRecruitment[];
  members: ReviewerRecruitmentMember[];
  submissions: RecruitmentSubmission[];
  team: UserInfo[];
}
export interface RecruitmentProgress {
  conditions: RecruitmentConditions;
  approvals: number;
  requiredApprovals: number;
  revisions: number;
  validSubmissions: number;
  requiredSubmissions: number;
  status: string;
}

// 逐字歌词段（平台歌词 QRC/KRC）
export interface OnlineSyllable {
  /** 毫秒（绝对时间） */
  time: number;
  /** 毫秒 */
  duration?: number;
  text: string;
}

// 逐字歌词单元（对应 backend LyricViewWord，毫秒）
export interface LyricViewWord {
  startTime: number;
  endTime: number;
  /** 空白分隔渲染时按间距处理 */
  word: string;
  romanWord?: string;
  emptyBeat?: number;
}

// 歌词查看页单行（对应 backend LyricViewLine）
export interface LyricViewLine {
  startTime: number;
  endTime: number;
  text: string;
  translatedLyric?: string;
  romanLyric?: string;
  isBg: boolean;
  isDuet: boolean;
  key?: string;
  /** 逐字时间轴，仅 TTML 等带字级时间的数据源有 */
  words?: LyricViewWord[];
}

// 歌词查看页响应（对应 backend LyricViewResponse）
export interface LyricViewResponse {
  metadata: Record<string, string[]>;
  lines: LyricViewLine[];
  /** 歌曲总播放量（仅查看曲库歌词接口返回，解析接口为 0） */
  playCount?: number;
}

/** GET /api/v1/lyrics/versions/:filename 单个历史版本（对应 backend LyricVersionItem） */
export interface LyricVersionItem {
  id: number;
  rawLyricFile: string;
  musicNames: string[];
  artists: string[];
  albums: string[];
  platformIds: Record<string, string[]>;
  wordCount: number;
  lineCount: number;
  commitTimestamp?: number | null;
  commitTime?: string | null;
  ttmlAuthorGithub?: string;
  ttmlAuthorGithubLogin?: string;
  createdAt: string;
  /** 是否为最新版本 */
  isLatest: boolean;
}

/** GET /api/v1/lyrics/versions/:filename 响应（对应 backend LyricVersionsResult） */
export interface LyricVersionsResult {
  rawLyricFile: string;
  musicNames: string[];
  artists: string[];
  versions: LyricVersionItem[];
}

// GET /api/v1/stats — 对应 backend/internal/service/stats_service.go StatsResponse
export interface Stats {
  totalSongs: number;
  totalArtists: number;
  totalAlbums: number;
  totalWords: number;
  totalLines: number;
  platformDistribution: Record<string, number>;
  lastSyncAt: string;
}

// 搜索字段 — 对应 backend SearchRequest.Field
export type SearchField = 'all' | 'song' | 'artist' | 'album' | 'lyric' | 'id' | 'author';

/** 搜索结果页的 Tab：歌曲各字段 + 社区内容（投稿/占位/请愿）+ 用户 */
export type SearchTab = SearchField | 'user' | 'community';

/** 社区内容搜索命中类型 */
export type CommunityHitKind = 'submission' | 'placeholder' | 'request';

/** GET /api/v1/search?field=community 命中 — 对应 backend CommunityHit */
export interface CommunityHit {
  kind: CommunityHitKind;
  id: number;
  title: string;
  artist: string;
  album: string;
  status: string;
  /** 仅歌词占位：关闭原因 */
  closeReason?: '' | 'auto' | 'manual';
  ownerName: string;
  ownerDisplayName: string;
  ownerAvatar: string;
  /** 仅歌词占位：条目总数 / 已完成数 */
  itemCount: number;
  doneCount: number;
  /** 仅歌词请愿：支持数 / 发起次数 */
  supportCount: number;
  requestCount: number;
  createdAt: string;
}

/** GET /api/v1/search/counts 返回：各 Tab 的命中数 */
export interface SearchCounts {
  totals: Partial<Record<SearchTab, number>>;
  /** 用户匹配数是否已达统计上限（前端渲染 “N+”） */
  userMore: boolean;
}

/** GET /api/v1/users/search 结果项 */
export interface UserSearchItem {
  name: string;
  displayName: string;
  avatar: string;
  bio: string;
  approvedCount: number;
  createdTime?: string;
  isAdmin?: boolean;
  isReviewer?: boolean;
}

/** 用户公开身份标识（管理员 / 审核员） */
export interface UserRoleFlags {
  isAdmin: boolean;
  isReviewer: boolean;
}

/** GET /api/v1/users/roles?names=a,b */
export interface UserRolesResult {
  roles: Record<string, UserRoleFlags>;
}

export interface UserSearchResult {
  items: UserSearchItem[];
  /** 本次返回的条数（Casdoor 不提供命中总数） */
  total: number;
  limit: number;
  hasMore: boolean;
}

// GET /api/v1/search 命中 — 对应 backend SearchHitResult
export interface SearchHit {
  id: string;
  musicNames: string[];
  artists: string[];
  albums: string[];
  platformIds: Record<string, string[]>;
  rawLyricFile: string;
  wordCount: number;
  lineCount: number;
  commitTimestamp?: number | null;
  lyricSnippet?: string;
  ttmlAuthorGithub?: string;
  ttmlAuthorGithubLogin?: string;
  /** GitHub 已绑定站内账号时解析出的站点用户名 */
  ttmlAuthorUsername?: string;
}

export interface SearchResult {
  hits: SearchHit[];
  totalHits: number;
  limit: number;
  offset: number;
  processingTimeMs: number;
  /** field=community 时返回：投稿 / 歌词占位 / 歌词请愿混排结果 */
  communityHits?: CommunityHit[];
}

// 网易云解析结果（loose，从后端 MusicResponse 提取播放所需字段）
export interface NcmMusicInfo {
  url?: string;
  name?: string;
  /** 来自 ar_name */
  artists?: string;
  /** 来自 pic */
  cover?: string;
  /** 时长（毫秒） */
  duration?: number;
  /** 音质等级（level 回显，如 exhigh/lossless） */
  level?: string;
  /** 文件大小（字节） */
  size?: number;
  /** NCM LRC 主歌词 */
  lyric?: string;
  /** NCM LRC 翻译 */
  tlyric?: string;
}

// ===== 网易云搜索/歌单=====

// 对应 models.Song（/ncm/search 返回的 data 数组元素）
export interface NcmSong {
  id: number;
  name: string;
  fee: number;
  picUrl: string;
  artists: { id: number; name: string }[];
  album: { id: number; name: string; picUrl: string };
  /** 注意是 string */
  duration: string;
  alias?: string;
}

// 对应 models.SearchResponse（data 字段）
export interface NcmSearchResult {
  code: number;
  data: NcmSong[];
  time?: string;
  error?: string;
}

// 对应 models.Track（歌单曲目）
export interface NcmPlaylistTrack {
  id: number;
  name: string;
  ar: { id: number; name: string }[];
  al: { id: number; name: string; picUrl: string };
  /** 毫秒 */
  dt: number;
  fee: number;
}

// 对应 models.PlaylistDetail
export interface NcmPlaylistDetail {
  id: number;
  name: string;
  coverImgUrl: string;
  trackCount: number;
  creator: { userId: number; nickname: string; avatarUrl: string };
  tracks: NcmPlaylistTrack[];
}

// 对应 models.PlaylistResponse
export interface NcmPlaylistResult {
  code: number;
  playlist: NcmPlaylistDetail;
  time?: string;
  error?: string;
}

// QQ 音乐

/** 音乐来源平台 */
export type MusicPlatform = 'ncm' | 'qq';

/** qm 音质档位 */
export type QmQuality = 'hi-res' | 'lossless' | 'hq' | 'sq' | 'lq';

export const QM_QUALITY_LABEL: Record<QmQuality, string> = {
  'hi-res': 'Hi-Res 无损',
  lossless: 'SQ 无损',
  hq: 'HQ 高品质',
  sq: '标准 128k',
  lq: '流畅 AAC',
};

export const QM_QUALITY_ORDER: QmQuality[] = ['lq', 'sq', 'hq', 'lossless', 'hi-res'];

export interface QmArtist {
  id: number;
  mid: string;
  name: string;
}

export interface QmAlbum {
  id: number;
  mid: string;
  name: string;
  cover: string;
}

export interface QmSong {
  id: number;
  mid: string;
  mediaMid: string;
  name: string;
  artists: QmArtist[];
  /** "A / B" */
  artistName: string;
  album: QmAlbum;
  disc: number;
  durationMs: number;
  /** "04:12" */
  duration: string;
  cover: string;
  coverLarge: string;
  pay: { payAlbum: number; payPlay: number };
  sizes: {
    hiRes: number;
    flac: number;
    mp3_320: number;
    mp3_128: number;
    ape: number;
    ogg: number;
    hiResSampleRate: number;
    hiResBitDepth: number;
  };
}

/** 对应 qm.SearchResponse */
export interface QmSearchResult {
  code: number;
  total: number;
  data: QmSong[];
  time?: string;
}

/** 对应 /qm/parse-music 返回的 data */
export interface QmMusicInfo {
  code: number;
  id: number;
  mid: string;
  name: string;
  artistName: string;
  albumName: string;
  cover: string;
  /** 请求档位 */
  level: string;
  /** 实际命中档位（可能降级） */
  actualLevel: string;
  format: string;
  size: number;
  url: string;
  trial: boolean;
  /** LRC 主歌词 */
  lyric: string;
  /** QRC 逐字原文 */
  qrc: string;
  translation: string;
  romaji: string;
  time?: string;
  /** 结构化歌词（QRC 优先） */
  lyrics?: OnlineLyric | null;
}

/** 对应 qm.PlaylistDetail */
export interface QmPlaylistDetail {
  id: string;
  name: string;
  cover: string;
  description: string;
  creator: string;
  playCount: number;
  trackCount: number;
  songs: QmSong[];
}

/** 对应 qm.PlaylistResponse */
export interface QmPlaylistResult {
  code: number;
  playlist: QmPlaylistDetail;
  time?: string;
}

// ===== 投稿管理 =====

/** 投稿提交类型 */
export type SubmissionType = 'new' | 'revision';
// 投稿状态：对应 backend/internal/model/submission.go
export type SubmissionStatus =
  | 'draft'
  | 'pending'
  | 'reviewing'
  | 'need_revision'
  | 'missing_audio'
  | 'revised'
  | 'approved'
  | 'rejected'
  | 'closed';

// 用户信息
export interface UserInfo {
  username: string;
  displayName: string;
  avatar: string;
}

/** 身份验证方式（对应 backend service.IdentityMethodXxx；仅验证码方式） */
export type IdentityMethod = 'phone' | 'email';

/** GET /api/v1/auth/identity 身份验证状态 */
export interface IdentityStatus {
  /** 当前账号可用的验证方式（只含已绑定的手机 / 邮箱） */
  methods: IdentityMethod[];
  /** 是否已通过验证（凭证未过期） */
  verified: boolean;
  /** 已通过的验证方式 */
  verifiedMethod?: IdentityMethod;
  /** 凭证剩余有效秒数 */
  remaining: number;
}

// GET /api/v1/submissions 列表项 / 详情基础
// 对应 backend/internal/service/submission_svc.go Submission
export interface SubmissionListItem {
  id: number;
  title: string;
  artist: string;
  album: string;
  ncmId?: string;
  qqId?: string;
  amId?: string;
  spotifyId?: string;
  fileName: string;
  notes?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  language: string;
  /** 多选语言（含自定义语言名）；老投稿可能为空，此时回落到 language */
  languages?: string[];
  /** true 表示上传的是未经重排的原始歌词文件 */
  isUnrearranged?: boolean;
  /** 投稿者填写的未重排原因说明 */
  unrearrangedReason?: string;
  /** 投稿提交类型 */
  submissionType?: SubmissionType;
  /** 修正投稿指向的曲库歌曲 id */
  targetSongId?: number;
  /** 修正投稿指向的原歌词文件名 */
  targetRawLyricFile?: string;
  status: SubmissionStatus;
  /** 是否为「首篇通过审核之前」提交的投稿 */
  isFirstSubmission?: boolean;
  submitter: string;
  submitterInfo?: UserInfo;
  provider?: string;
  createdAt: string;
  updatedAt: string;
  fileUpdatedAt?: string;
  revisionRequestedAt?: string;
  closedAt?: string;
  closedBy?: string;
  closedByInfo?: UserInfo;
  reviewer?: string;
  /** 审核员信息（占用时写入，用于展示“谁在审核”） */
  reviewerInfo?: UserInfo;
  reviewedAt?: string;
  reviewComment?: string;
  /** 当前选中的歌词文件版本 id */
  currentFileVersionId?: number;
}

export interface SubmissionListResult {
  total: number;
  items: SubmissionListItem[];
}

/** GET /api/v1/submissions/stats —— 各状态计数（对应后端 SubmissionStats） */
export interface SubmissionStats {
  pending: number;
  reviewing: number;
  approved: number;
  rejected: number;
  needRevision: number;
  missingAudio: number;
  closed: number;
  draft: number;
  revised: number;
}

/** 首页趋势图的单日数据点；creator 用前两列，reviewer 用后三列 */
export interface CenterTrendPoint {
  date: string;
  submitted: number;
  approved: number;
  lyric: number;
  ip: number;
  plugin: number;
}

/** GET /api/v1/submissions/stats/trend */
export interface CenterTrend {
  mode: 'creator' | 'reviewer';
  days: number;
  points: CenterTrendPoint[];
  totalSubmitted: number;
  totalApproved: number;
  totalHandled: number;
}

/** GET /api/v1/submissions/stats/reviewers */
export interface ReviewerRankItem {
  name: string;
  displayName: string;
  avatar: string;
  count: number;
  isMe: boolean;
}

export interface ReviewerRank {
  total: number;
  items: ReviewerRankItem[];
  /** 0 表示窗口内没有处理记录 */
  myRank: number;
  myCount: number;
  gapToPrev: number;
}

/** GET /api/v1/submissions/stats/quality */
export interface CenterQuality {
  mode: 'creator' | 'reviewer';
  days: number;
  /** 0~1 */
  passRate: number;
  /** 0~1 */
  firstPassRate: number;
  /** 分钟 */
  avgReviewMinutes: number;
  approved: number;
  needRevision: number;
  rejected: number;
  missingAudio: number;
  handled: number;
}

// 审核历史
export interface ReviewHistoryItem {
  id: number;
  submissionId: number;
  reviewer: string;
  reviewerInfo: UserInfo;
  status: string;
  comment: string;
  reviewedAt: string;
}

// 文件更新历史
export interface FileHistoryItem {
  id: number;
  submissionId: number;
  uploader: string;
  uploaderInfo: UserInfo;
  fileName: string;
  uploadedAt: string;
}

// 歌词文件版本类型
export type FileVersionKind = 'initial' | 'upload' | 'edit' | 'revision';

/** GET /api/v1/submissions/:id/versions */
export interface SubmissionFileVersion {
  id: number;
  submissionId: number;
  versionNo: number;
  fileName: string;
  kind: FileVersionKind;
  uploader: string;
  uploaderInfo: UserInfo;
  createdAt: string;
}

export interface SubmissionFileVersionList {
  items: SubmissionFileVersion[];
  currentVersionId: number;
}

// 评论基础结构
export interface CommentBase {
  id: number;
  author: UserInfo;
  content: string;
  createdAt: string;
}

// 投稿评论
export interface SubmissionComment extends CommentBase {
  submissionId: number;
}

// 插件评论
export interface PluginComment extends CommentBase {
  pluginKey: string;
}

// 插件评论分页结果
export interface PluginCommentListResult {
  items: PluginComment[];
  total: number;
  page: number;
  pageSize: number;
}

// 音频附件
export interface SubmissionAudio {
  id: number;
  submissionId: number;
  fileName: string;
  coverUrl?: string;
  title: string;
  artist: string;
  album: string;
  platform: string;
  platformId: string;
  uploadedBy: string;
  uploadedAt: string;
}

// GET /api/v1/submissions/:id 详情
export interface SubmissionDetail extends SubmissionListItem {
  reviewHistory: ReviewHistoryItem[];
  fileHistory: FileHistoryItem[];
  comments: SubmissionComment[];
  audio?: SubmissionAudio;
  audios?: SubmissionAudio[];
  // 审核员修订版
  hasRevision?: boolean;
  revisionFileName?: string;
  revisionMetadata?: TtmlMetadata;
  revisionAt?: string;
  revisionReviewer?: string;
  revisionReviewerInfo?: UserInfo;
  /** 修正投稿的差异快照 */
  diffSnapshot?: RevisionDiffSnapshot;
}

// ===== 审核员修订版 =====

/** 编辑器上下文里的最近一轮审核要求 */
export interface EditorReviewRequirement {
  /** report = 结构化审核报告；comment = 文字审核意见 */
  source: 'report' | 'comment';
  action?: string;
  comment?: string;
  reportMd?: string;
  structured?: Record<string, unknown>;
  reviewer?: string;
  reviewerInfo?: UserInfo;
  createdAt?: string;
}

/** GET /api/v1/submissions/:id/editor-context */
export interface EditorContext {
  /** 原始投稿 TTML 原文 */
  ttml: string;
  fileName: string;
  audios: SubmissionAudio[];
  /** 网易云歌曲 ID 列表（同一首歌可能有多个版本） */
  ncmIds?: string[];
  /** QQ 音乐歌曲 ID 列表 */
  qqIds?: string[];
  status: string;
  hasRevision: boolean;
  /** 最近一轮审核要求（没有则为空） */
  review?: EditorReviewRequirement | null;
}

/** PUT /api/v1/submissions/:id/content 入参（投稿者编辑器保存） */
export interface SaveSubmitterContentPayload {
  /** 编辑器导出的 TTML */
  ttml: string;
  /** 编辑器元数据，key → 多值 */
  metadata?: Record<string, string[]>;
  /** 自动生成并可编辑的修改摘要（Markdown） */
  reportMd?: string;
}

/** POST /api/v1/submissions/:id/revision 入参 */
export interface SaveRevisionPayload {
  uploadTtml: boolean;
  ttmlContent?: string;
  metadata?: Record<string, unknown>;
  reportMd: string;
  structured?: Record<string, unknown>;
  comment?: string;
  action?: ReviewAction;
}

// 审核操作类型
export type ReviewAction = 'approve' | 'reject' | 'revision' | 'missing_audio';

// ===== TTML 校验 =====

// ttml_processor 的 TTMLMetadata 序列化格式
export interface TtmlMetadata {
  language?: string;
  timing_mode?: string;
  songwriters?: string[];
  title?: string[];
  artist?: string[];
  album?: string[];
  isrc?: string[];
  author_ids?: string[];
  author_names?: string[];
  agents?: Record<string, unknown>;
  platform_ids?: {
    ncm_music_id?: string[];
    qq_music_id?: string[];
    spotify_id?: string[];
    apple_music_id?: string[];
  };
  raw_properties?: Record<string, string[]>;
}

// GET /api/v1/users/me/activity 返回
export interface UserActivityDay {
  /** YYYY-MM-DD */
  date: string;
  count: number;
  byType: Record<string, number>;
}

export interface UserActivity {
  year: number;
  /** 有记录的年份（供切换） */
  years: number[];
  days: UserActivityDay[];
  total: number;
  byType: Record<string, number>;
}

// POST /api/v1/submissions/validate 返回
export interface TtmlValidationResult {
  valid: boolean;
  errors: string[];
  parseError: string;
  regeneratedTtml: string;
  metadata: TtmlMetadata;
}

// GET /api/v1/search-ip/submissions 列表项
export interface SearchIpListItem {
  id: number;
  title: string; // group 名拼接
  status: string;
  submitter: string;
  createdAt: string;
}

export interface SearchIpListResult {
  total: number;
  items: SearchIpListItem[];
}

// GET /api/v1/search-ip/submissions/:id 详情
// 对应 backend/internal/service/search_ip_svc.go SearchIpDetail
export interface SearchIpSubmissionMember {
  authors: string[];
  pictures: string;
  pictures_big?: string;
  color: string;
}
export interface SearchIpSubmissionGroup {
  aliases: string[];
  album?: string;
  pictures: string;
  pictures_big?: string;
  color: string;
  members?: SearchIpSubmissionMember[];
}
export interface SearchIpSubmissionData {
  groups: Record<string, SearchIpSubmissionGroup>;
}
export interface SearchIpSubmissionDetail {
  id: number;
  title: string;
  data: SearchIpSubmissionData;
  imageKeys: Record<string, string>;
  submitter: string;
  submitterInfo: Record<string, unknown>;
  status: string;
  createdAt: string;
  updatedAt: string;
}

// ===== 无歌词排行榜 =====

// GET /api/v1/not-found-ranking 返回的单条项
// 对应 backend/internal/service/not_found_service.go RankingItem
export interface NotFoundRankingItem {
  id: number;
  platform: string;
  platformId: string;
  songName: string;
  artists: string[];
  cover: string;
  album: string;
  requestCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  category: string;
}

export interface NotFoundRankingResult {
  total: number;
  returned: number;
  requestedLimit: string;
  /** 服务端分页：本页偏移量与实际 limit（后端新增字段，可选以兼容旧缓存） */
  offset?: number;
  limit?: number;
  days: number;
  items: NotFoundRankingItem[];
}

// ===== 歌词播放量与排行榜 =====

export type LyricPlayPeriod = 'day' | 'week' | 'month' | 'total';

/** GET /api/v1/lyric-plays/ranking 单条排行项 */
export interface LyricPlayRankingItem {
  rank: number;
  groupId: number;
  songId: number;
  rawLyricFile: string;
  musicNames: string[];
  artists: string[];
  albums: string[];
  platformIds: Record<string, string[]>;
  playCount: number;
  wordCount: number;
  lineCount: number;
  commitTimestamp?: number | null;
  ttmlAuthorGithub?: string;
  ttmlAuthorGithubLogin?: string;
  ttmlAuthorUsername?: string;
}

/** GET /api/v1/lyric-plays/ranking 响应 */
export interface LyricPlayRankingResult {
  period: LyricPlayPeriod;
  rangeStart?: string;
  rangeEnd?: string;
  page: number;
  pageSize: number;
  /** 前 100 名内的歌曲总数（最大 100） */
  total: number;
  generatedAt: string;
  items: LyricPlayRankingItem[];
}

/** GET /api/v1/lyric-plays/counts 响应 */
export interface LyricPlayCountsResult {
  counts: Record<string, number>;
}

// ===== 搜索IP显示投稿 =====

export interface SearchIpMember {
  authors: string[];
  pictures: string;
  pictures_big: string;
  color: string;
}

export interface SearchIpGroup {
  aliases: string[];
  album: string;
  pictures: string;
  pictures_big: string;
  color: string;
  members: SearchIpMember[];
}

export interface SearchIpData {
  groups: Record<string, SearchIpGroup>;
}

export interface SearchIpMatchTeam {
  name: string;
  logoKey: string;
  color: string;
}

export interface SearchIpMatchMember {
  name: string;
  avatarKey: string;
  color: string;
  team: string;
}

export interface SearchIpMatchResult {
  teams: Record<string, SearchIpMatchTeam>;
  members: Record<string, SearchIpMatchMember>;
}

// ===== 每日推荐 =====

// GET /api/v1/daily-recommendations 公开列表项 / 详情
// 对应 backend/internal/model/daily_recommendation.go
export interface DailyRecommendation {
  id: number;
  date: string; // YYYY-MM-DD
  songName: string;
  artist: string;
  coverKey: string; // MinIO key
  ncmId: string;
  qqId: string;
  comment: string;
  submitter: string;
  submitterInfo: Record<string, unknown>;
  status: string;
  likeCount: number;
  createdAt: string;
  updatedAt: string;
}

// GET/POST /api/v1/daily-recommendations/like/:id 点赞状态
export interface DailyLikeStatus {
  liked: boolean;
  likeCount: number;
}

// GET /api/v1/latest-songs 最新收录列表项
export interface LatestSongItem {
  id: number;
  songId: number;
  ncmId: string;
  /** QQ 音乐歌曲 ID */
  qqId?: string;
  title: string;
  artist: string;
  coverUrl: string;
  rawLyricFile?: string;
}

// GET /api/v1/daily-recommendations/submissions 列表项
// 对应 backend/internal/service/daily_recommendation_svc.go DailyRecListItem
export interface DailyRecListItem {
  id: number;
  date: string;
  songName: string;
  artist: string;
  status: string;
  createdAt: string;
}

export interface DailyRecListResult {
  total: number;
  items: DailyRecListItem[];
}

// ===== 在线搜索（多平台歌词搜索） =====

export type OnlinePlatform = 'ncm' | 'qq' | 'kugou';

// GET /api/v1/online/search 单条结果（对应 backend OnlineSearchHit）
export interface OnlineSearchHit {
  songName: string;
  artists: string[];
  albumName: string;
  platform: OnlinePlatform;
  platformId: string;
  /** 时长（秒） */
  duration: number;
  coverUrl: string;
}

// GET /api/v1/online/search 返回（对应 backend OnlineSearchResult）
export interface OnlineSearchResult {
  hits: OnlineSearchHit[];
  total: number;
}

// GET /api/v1/online/songs/:platform/:songId（对应 backend OnlineSongDetail）
export interface OnlineSongDetail {
  songName: string;
  artists: string[];
  albumName: string;
  albumId: string;
  platform: OnlinePlatform;
  platformId: string;
  /** 时长（秒） */
  duration: number;
  coverUrl: string;
  payStatus: string;
  platformExtra: Record<string, unknown>;
}

// GET /api/v1/online/lyrics/:platform/:songId 歌词行
export interface OnlineLyricLine {
  /** 毫秒 */
  time: number;
  /** 毫秒 */
  duration: number;
  text: string;
  /** 逐字时间轴（QRC/KRC） */
  syllables?: OnlineSyllable[];
}

// GET /api/v1/online/lyrics/:platform/:songId 返回（对应 backend OnlineLyric）
export interface OnlineLyric {
  raw: string;
  lines: OnlineLyricLine[] | null;
  translation: OnlineLyricLine[] | null;
  romanization: OnlineLyricLine[] | null;
}

// ===== 消息中心 =====

/** 消息类型（对应 backend notifications.type） */
export type MessageType = 'system' | 'review' | 'submission' | 'comment';

/** 审核结果细分（对应 backend notifications.result，仅 type=review 有值） */
export type ReviewResult =
  | 'approved'
  | 'rejected'
  | 'need_revision'
  | 'missing_audio'
  // 审核员已提交修订版 TTML，等投稿者确认（后端 model.NotifyResultRevised）
  | 'revised'
  // 已完成本期审核招募（后端 model.NotifyResultRecruitmentCompleted）
  | 'recruitment_completed'
  // 登录安全提醒：新设备/异地登录（后端 model.NotifyResultLoginSecurity）
  | 'login_security'
  | 'closed';

/** 跳转动作 */
export interface MessageAction {
  path: string;
  label: string;
}

/** 单条站内消息（对应 backend service.NotificationDTO） */
export interface Message {
  id: number;
  type: MessageType;
  /** 审核结果细分，仅 type=review 时后端返回（用于区分图标） */
  result?: ReviewResult;
  title: string;
  content: string;
  read: boolean;
  /** RFC3339 */
  createdAt: string;
  action?: MessageAction;
}

/** 消息列表结果（对应 backend service.NotificationListDTO） */
export interface NotificationListResult {
  items: Message[];
  total: number;
  unread: number;
}

// 系统公告

/** 公告邮件发送状态 */
export type AnnouncementMailStatus = 'none' | 'sending' | 'done';

/** 公告发布记录 */
export interface Announcement {
  id: number;
  title: string;
  content: string;
  /** 站内信跳转路径，空串表示不跳转 */
  actionPath: string;
  actionLabel: string;
  /** 发布人用户名 */
  sender: string;
  /** 本次发布是否勾选了发送邮件 */
  mailEnabled: boolean;
  /** 站内信收件人总数 */
  audienceCount: number;
  mailSent: number;
  mailFailed: number;
  /** Casdoor 查不到邮箱而跳过的用户数 */
  mailSkipped: number;
  mailStatus: AnnouncementMailStatus;
  createdAt: string;
  mailFinishedAt?: string;
}

/** 公告历史列表 */
export interface AnnouncementListResult {
  items: Announcement[];
  total: number;
}

/** 发布前预览 */
export interface AnnouncementAudience {
  count: number;
  /** 全局 EMAIL_ENABLED + SMTP 配置齐全时为 true */
  mailAvailable: boolean;
}

// 审核员管理

/** 审核员展示信息 */
export interface ReviewerItem {
  name: string;
  displayName: string;
  avatar: string;
}

/** 审核员名单 */
export interface ReviewerListResult {
  items: ReviewerItem[];
  total: number;
}

// ===== GitHub 投稿数据迁移 =====

/** 迁移任务/关闭 PR 状态 */
export type MigrationStatus = 'pending' | 'running' | 'completed' | 'failed';

/** 迁移任务（对应 backend model.GithubMigrationTask） */
export interface GithubMigrationTask {
  id: number;
  username: string;
  githubLogin: string;
  status: MigrationStatus;
  totalPrs: number;
  processedPrs: number;
  createdCount: number;
  skippedCount: number;
  failedCount: number;
  cursor?: string;
  error?: string;
  closePrStatus: MigrationStatus;
  closedPrCount: number;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

/** 迁移页状态概览（对应 backend service.MigrationStatus） */
export interface GithubMigrationStatus {
  bound: boolean;
  githubLogin?: string;
  githubEmail?: string;
  githubAvatar?: string;
  boundAt?: string;
  hasActive: boolean;
  activeTask?: GithubMigrationTask;
  latestTask?: GithubMigrationTask;
  /** 迁移起始 PR 号（数据截止点） */
  startPrNumber: number;
}

/** 已迁移的单个 PR（迁移页展示） */
export interface GithubMigratedPr {
  prNumber: number;
  /** GitHub PR 标题 */
  prTitle: string;
  submissionId?: number;
  /** 站点稿件标题（取自 TTML 元数据） */
  submissionTitle: string;
  fileName: string;
  migratedAt: string;
}

/** 已迁移 PR 列表结果（对应 backend service.MigrationList） */
export interface GithubMigratedList {
  total: number;
  items: GithubMigratedPr[];
}

// ---------- 公开用户主页 ----------

/** 性别（与后端 user_profiles.gender CHECK 约束一致） */
export type Gender = 'male' | 'female' | 'other' | 'unknown';

/** GET /api/v1/users/:name 返回的聚合资料 */
export interface PublicUserProfile {
  name: string;
  displayName: string;
  avatar: string;
  /** Casdoor 注册时间（原样字符串，可能为空） */
  createdTime?: string;
  bio: string;
  /** MinIO 对象 key；空串表示未设置 */
  bannerKey: string;
  /** YYYY-MM-DD；未填写为 null */
  birthday: string | null;
  gender: Gender;
  /** 当前查看者是否为本人 */
  isSelf: boolean;
  /** 访客只有 approved；本人含全部状态 */
  stats: Partial<Record<SubmissionStatus, number>>;
  /** 公开身份：管理员 / 审核员（用于蓝闪电与身份标识展示） */
  isAdmin?: boolean;
  isReviewer?: boolean;
  /** 已绑定 GitHub 账号时返回，用于展示 GitHub 投稿歌词 */
  githubLogin?: string;
}

/** GET /api/v1/users/:name/github-lyrics */
export interface GithubLyricList {
  total: number;
  items: SearchHit[];
}

/** 公开主页的投稿列表项（后端裁剪过，不含评审信息） */
export interface PublicSubmissionItem {
  id: number;
  title: string;
  artist: string;
  album: string;
  language: string;
  languages?: string[];
  status: SubmissionStatus;
  createdAt: string;
  updatedAt: string;
  fileUpdatedAt?: string;
}

export interface PublicSubmissionList {
  total: number;
  items: PublicSubmissionItem[];
}

/** 公开主页「各类投稿」的类型 */
export type PublicHighlightType =
  'lyric' | 'daily' | 'search_ip' | 'request' | 'placeholder' | 'plugin';

/** 各类投稿列表项（后端只返回已通过 / 已公开内容） */
export interface PublicHighlightItem {
  id: number;
  title: string;
  subtitle: string;
  /** 仅插件：plugin_key，用于详情页链接 */
  slug?: string;
  createdAt: string;
  /** 以下仅歌词投稿且曲库中存在对应歌曲时返回（用于与 GitHub 歌词统一的富卡片展示） */
  rawLyricFile?: string;
  musicNames?: string[];
  artists?: string[];
  albums?: string[];
  platformIds?: Record<string, string[]>;
  wordCount?: number;
  lineCount?: number;
  commitTimestamp?: number | null;
  ttmlAuthorGithub?: string;
  ttmlAuthorGithubLogin?: string;
  ttmlAuthorUsername?: string;
}

export interface PublicHighlightGroup {
  type: PublicHighlightType;
  total: number;
  items: PublicHighlightItem[];
}

export interface PublicHighlights {
  groups: PublicHighlightGroup[];
}

/** 主页「投稿」页的统一列表项（各类型共用） */
export interface PublicFeedItem {
  type: PublicHighlightType;
  id: number;
  title: string;
  subtitle: string;
  /** 仅插件：plugin_key */
  slug?: string;
  status: string;
  createdAt: string;
  updatedAt?: string;
  /** 以下仅歌词投稿且曲库中存在对应歌曲时返回 */
  rawLyricFile?: string;
  musicNames?: string[];
  artists?: string[];
  albums?: string[];
  platformIds?: Record<string, string[]>;
  wordCount?: number;
  lineCount?: number;
  commitTimestamp?: number | null;
  ttmlAuthorGithub?: string;
  ttmlAuthorGithubLogin?: string;
  ttmlAuthorUsername?: string;
}

export interface PublicFeedList {
  total: number;
  items: PublicFeedItem[];
}

export type UserSubmissionSort = 'newest' | 'oldest' | 'updated';

/** PUT /api/v1/users/me/profile 的入参与回执 */
export interface MyProfileFields {
  bio: string;
  bannerKey: string;
  birthday: string | null;
  gender: Gender;
}

export interface UpdateMyProfilePayload {
  bio: string;
  birthday: string | null;
  gender: Gender;
}

// ===== 个性化配置（AMLL 样式 / 编辑器背景） =====

/** AMLL 自带的背景渲染器标识（与 react-full BACKGROUND_RENDERERS 一致） */
export type AmllBackgroundRendererId = 'mesh' | 'pixi' | 'isolation' | 'titanium';

/** AMLL 歌词字号预设 */
export type AmllLyricSizePreset =
  'tiny' | 'extra-small' | 'small' | 'medium' | 'large' | 'extra-large' | 'huge';

/** 背景取色算法（Isolation / Titanium 渲染器共用） */
export type AmllPaletteAlgorithm = 'auto' | 'kmeans' | 'octtree';

/** 弹簧动画参数 */
export interface AmllSpringParams {
  /** 质量 */
  mass: number;
  /** 阻力 */
  damping: number;
  /** 弹性 */
  stiffness: number;
  /** 强制软弹簧 */
  soft: boolean;
}

/** Titanium 渲染器专属选项 */
export interface AmllTitaniumOptions {
  /** 颗粒强度 */
  grain: number;
  /** 闪粉强度 */
  sparkle: number;
  /** 金属高光 */
  sheen: number;
  /** 金属化 */
  metalness: number;
  /** 换封面时锋线迁移时长（毫秒） */
  crestShiftMs: number;
  /** 抖动 */
  dithering: boolean;
}

/** Isolation 渲染器专属选项 */
export interface AmllIsolationOptions {
  /** 光波效果 */
  lightWave: boolean;
  /** 抖动 */
  dithering: boolean;
}

/** AMLL 歌词页偏好 */
export interface AmllPreferences {
  /** 背景渲染器 */
  renderer: AmllBackgroundRendererId;
  /** 背景动画流动速度 */
  flowSpeed: number;
  /** 背景静态模式 */
  staticMode: boolean;
  /** 背景渲染帧率 */
  fps: number;
  /** 背景渲染倍率 */
  renderScale: number;
  /** 背景取色算法（仅 Isolation / Titanium 生效） */
  paletteAlgorithm: AmllPaletteAlgorithm;
  /** Titanium 渲染器专属选项 */
  titanium: AmllTitaniumOptions;
  /** Isolation 渲染器专属选项 */
  isolation: AmllIsolationOptions;
  /** 歌词字号预设 */
  sizePreset: AmllLyricSizePreset;
  /** 歌词字体（CSS font-family） */
  fontFamily: string;
  /** 歌词字重 */
  fontWeight: number;
  /** 歌词字间距（CSS letter-spacing） */
  letterSpacing: string;
  /** 歌词行模糊效果 */
  enableBlur: boolean;
  /** 歌词行缩放效果 */
  enableScale: boolean;
  /** 物理弹簧动画 */
  enableSpring: boolean;
  /** 歌词纵向滚动的弹簧参数 */
  posYSpring: AmllSpringParams;
  /** 歌词缩放的弹簧参数 */
  scaleSpring: AmllSpringParams;
  /** 逐词渐变宽度 */
  wordFadeWidth: number;
  /** 显示翻译行 */
  showTranslation: boolean;
  /** 显示音译行 */
  showRoman: boolean;
  /** 交换音译行与翻译行的位置 */
  swapTransRoman: boolean;
  /**
   * 歌词翻译语言：空串未设置（播放时默认显示第一个翻译）、
   * `auto` 跟随系统语言、其他为 BCP-47 标签
   */
  translationLanguage: string;
  /** 播放多语言翻译歌词时不再弹窗询问（默认 false，即每次都问） */
  translationAskDisabled: boolean;
}

/** 歌词编辑器背景偏好 */
export interface EditorBackgroundPreferences {
  /** MinIO 对象 key；空串表示未设置 */
  backgroundKey: string;
  /** 背景图不透明度 */
  opacity: number;
  /** 遮罩强度 */
  mask: number;
  /** 模糊半径（px） */
  blur: number;
  /** 亮度倍率 */
  brightness: number;
}

/** GET /api/v1/users/me/preferences 的返回 */
export interface UserPreferences {
  amll: AmllPreferences;
  editor: EditorBackgroundPreferences;
}

/** PUT /api/v1/users/me/preferences 的局部更新：只提交出现过的分组 */
export interface UpdateUserPreferencesPayload {
  amll?: AmllPreferences;
  /** 背景图 key 只能通过上传/删除接口修改 */
  editor?: Omit<EditorBackgroundPreferences, 'backgroundKey'>;
}

// ===== 歌词请愿 =====

/** 请愿状态：待处理 / 已完成 */
export type LyricRequestStatus = 'pending' | 'completed';

export interface LyricRequestSupporter {
  name: string;
  displayName: string;
  avatar: string;
}

export interface LyricRequest {
  id: number;
  songName: string;
  artist: string;
  album: string;
  ncmId: string;
  qqId: string;
  spotifyId: string;
  appleMusicId: string;
  hasAppleTtml: boolean;
  extraInfo: string;
  note: string;
  status: LyricRequestStatus;
  requesterName: string;
  requesterInfo?: Record<string, unknown>;
  supportCount: number;
  requestCount: number;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** 关联投稿的审核状态（pending/reviewing/need_revision/...），无关联时为空 */
  submissionStatus?: string;
  /** 当前用户是否已支持 */
  supported: boolean;
  commentCount: number;
  supporters: LyricRequestSupporter[];
  /** 详情页时间线（后端由现有数据合成） */
  timeline?: TimelineEvent[];
  /** 详情接口才返回：评论列表 */
  comments?: LyricRequestComment[];
}

export interface LyricRequestListResult {
  items: LyricRequest[];
  total: number;
  page: number;
  pageSize: number;
}

export interface LyricRequestComment {
  id: number;
  userName: string;
  displayName: string;
  avatar: string;
  content: string;
  createdAt: string;
}

/** 发起 / 编辑请愿入参 */
export interface LyricRequestPayload {
  songName: string;
  artist: string;
  album: string;
  ncmId: string;
  qqId: string;
  spotifyId: string;
  appleMusicId: string;
  hasAppleTtml: boolean;
  note: string;
}

/** 发起请愿返回 */
export interface CreateLyricRequestResult {
  id: number;
  merged: boolean;
  status: LyricRequestStatus;
}

/** 投稿详情里展示的关联请愿 */
export interface PetitionLinkItem {
  requestId: number;
  songName: string;
  artist: string;
  status: LyricRequestStatus;
  linkedAt: string;
}

// ===== 歌词制作占位 =====

/** 占位状态：进行中 / 已关闭 */
export type LyricPlaceholderStatus = 'open' | 'closed';
/** 关闭原因：空 / 全部完成自动关闭 / 创建者手动关闭 */
export type LyricPlaceholderCloseReason = '' | 'auto' | 'manual';

export interface LyricPlaceholderItem {
  id: number;
  placeholderId: number;
  songName: string;
  artist: string;
  position: number;
  createdAt: string;
  /** 是否已有通过审核的投稿 */
  completed: boolean;
  /** 关联投稿数 */
  linkCount: number;
  /** 最近一条关联投稿的审核状态 */
  submissionStatus?: string;
}

export interface LyricPlaceholderLink {
  itemId: number;
  placeholderId: number;
  placeholderTitle: string;
  songName: string;
  artist: string;
  submissionId: number;
  submissionTitle: string;
  submitter: string;
  status: string;
  linkedAt: string;
}

export interface LyricPlaceholder {
  id: number;
  title: string;
  note: string;
  status: LyricPlaceholderStatus;
  closeReason: LyricPlaceholderCloseReason;
  ownerName: string;
  ownerInfo?: Record<string, unknown>;
  itemCount: number;
  doneCount: number;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
  items: LyricPlaceholderItem[];
  /** 详情接口才返回：全部关联投稿 */
  links?: LyricPlaceholderLink[];
  /** 详情接口才返回：关键节点时间线 */
  timeline?: TimelineEvent[];
  /** 详情接口才返回：评论列表 */
  comments?: LyricPlaceholderComment[];
}

/** 详情页时间线事件（后端由现有数据合成，不单独落库） */
export interface TimelineActor {
  username: string;
  displayName: string;
  avatar: string;
}

export interface TimelineEvent {
  type: string;
  at: string;
  title: string;
  description?: string;
  actor?: TimelineActor;
}

/** 占位评论 */
export interface LyricPlaceholderComment {
  id: number;
  userName: string;
  displayName: string;
  avatar: string;
  content: string;
  createdAt: string;
}

export interface LyricPlaceholderListResult {
  items: LyricPlaceholder[];
  total: number;
  page: number;
  pageSize: number;
}

export interface LyricPlaceholderItemInput {
  id?: number;
  songName: string;
  artist: string;
}

/** 创建 / 编辑占位入参 */
export interface LyricPlaceholderPayload {
  title: string;
  note: string;
  items: LyricPlaceholderItemInput[];
}

/** 投稿时匹配到的占位条目 */
export interface PlaceholderMatchItem {
  placeholderId: number;
  placeholderTitle: string;
  itemId: number;
  songName: string;
  artist: string;
}

/** 投稿详情里展示的关联占位 */
export interface SubmissionPlaceholderLink {
  itemId: number;
  placeholderId: number;
  placeholderTitle: string;
  songName: string;
  artist: string;
  status: LyricPlaceholderStatus;
  linkedAt: string;
}

// ===== 插件广场 =====

export type PluginChannel = 'trusted-js' | 'theme' | 'amll-player';
export type PluginReviewStatus = 'pending' | 'approved' | 'rejected';
export type PluginListingStatus = 'unlisted' | 'listed' | 'yanked';
export type PluginStatus = 'active' | 'hidden' | 'blocked';
export type PluginPlatform = 'web' | 'desktop';

export interface PluginIssue {
  path: string;
  message: string;
}

export interface Plugin {
  id: number;
  pluginKey: string;
  name: string;
  summary: string;
  descriptionMd: string;
  author: string;
  homepage: string;
  repoUrl: string;
  license: string;
  tags: string[];
  ownerUsername: string;
  status: PluginStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PluginVersionFull {
  id: number;
  pluginId: number;
  version: string;
  channel: PluginChannel;
  apiVersion: number;
  minAppVersion: string;
  platforms: PluginPlatform[];
  entry: string;
  sha256: string;
  sizeBytes: number;
  manifest: Record<string, unknown>;
  readmeMd: string;
  changelogMd: string;
  reviewStatus: PluginReviewStatus;
  listingStatus: PluginListingStatus;
  submittedBy: string;
  submitterInfo: UserInfo;
  reviewer: string;
  reviewerInfo: UserInfo;
  reviewComment: string;
  downloadCount: number;
  submittedAt: string;
  reviewedAt?: string;
  listedAt?: string;
  yankedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PluginVersionItem {
  version: string;
  channel: PluginChannel;
  apiVersion: number;
  platforms: PluginPlatform[];
  listedAt?: string;
  yankedAt?: string;
}

export interface PluginVersionSummary {
  id: number;
  version: string;
  channel: PluginChannel;
  apiVersion: number;
  platforms: PluginPlatform[];
  sha256: string;
  sizeBytes: number;
  downloadCount: number;
  minAppVersion: string;
  listedAt?: string;
}

export interface PluginRatingSummary {
  /** 平均分，一位小数 */
  score: number;
  count: number;
  /** 1-5 星各档人数，键为 "1"…"5" */
  distribution: Record<string, number>;
}

export interface PluginStoreListItem {
  plugin: Plugin;
  version: PluginVersionSummary;
  versions: PluginVersionItem[];
  iconUrl?: string;
  rating: PluginRatingSummary;
}

export interface PluginStoreListResult {
  items: PluginStoreListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PluginDetailResult {
  plugin: Plugin;
  version: PluginVersionFull;
  versions: PluginVersionItem[];
  iconUrl?: string;
  rating: PluginRatingSummary;
  /** 当前用户评分，0 表示未评分 */
  myScore: number;
  /** 全部历史版本的下载总数 */
  totalDownloads: number;
}

export interface PluginSubmissionResult {
  id: number;
  pluginKey: string;
  version: string;
  channel: PluginChannel;
  reviewStatus: PluginReviewStatus;
  listingStatus: PluginListingStatus;
  sha256: string;
  issues: PluginIssue[];
  iconUploadFailed?: boolean;
}

export interface PluginReviewHistoryItem {
  id: number;
  versionId: number;
  reviewer: string;
  reviewerInfo: UserInfo;
  action: 'approve' | 'reject';
  comment: string;
  reviewedAt: string;
}

export interface PluginValidateResult {
  ok: boolean;
  kind: PluginChannel | '';
  manifest: Record<string, unknown> | null;
  issues: PluginIssue[];
  entry?: string;
  iconDetected?: boolean;
  /** 包内图标的 data URL，仅用于投稿页预览 */
  iconPreview?: string;
  /** 校验通过后后端缓存的包 sha256，提交时可直接复用不再上传 */
  sha256?: string;
}

/** 审核队列只返回版本摘要，不含 manifest / README / changelog */
export interface PluginReviewVersionSummary {
  id: number;
  pluginId: number;
  version: string;
  channel: PluginChannel;
  apiVersion: number;
  platforms: PluginPlatform[];
  sha256: string;
  sizeBytes: number;
  reviewStatus: PluginReviewStatus;
  listingStatus: PluginListingStatus;
  reviewComment: string;
  downloadCount: number;
  submittedBy: string;
  submitterInfo: UserInfo;
  reviewer: string;
  reviewerInfo: UserInfo;
  submittedAt: string;
  reviewedAt?: string;
  listedAt?: string;
}

export interface PluginReviewQueueItem {
  version: PluginReviewVersionSummary;
  pluginKey: string;
  pluginName: string;
  pluginSummary: string;
}

export interface PluginReviewQueueResult {
  items: PluginReviewQueueItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PluginReviewDetailResult {
  plugin: Plugin;
  version: PluginVersionFull;
  history: PluginReviewHistoryItem[];
}

export interface PluginAuditItem {
  id: number;
  operator: string;
  operatorInfo: UserInfo;
  action: string;
  targetType: string;
  targetId: number;
  reason: string;
  createdAt: string;
}

export interface PluginAuditListResult {
  items: PluginAuditItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PluginAdminListResult {
  items: Plugin[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PluginAdminDetailResult {
  plugin: Plugin;
  versions: PluginVersionFull[];
}

export interface PluginManagementVersion {
  id: number;
  version: string;
  channel: PluginChannel;
  apiVersion: number;
  platforms: PluginPlatform[];
  sha256: string;
  sizeBytes: number;
  reviewStatus: PluginReviewStatus;
  listingStatus: PluginListingStatus;
  reviewComment: string;
  downloadCount: number;
  submitterInfo?: UserInfo;
  reviewer?: string;
  reviewerInfo?: UserInfo;
  submittedAt: string;
  reviewedAt?: string;
  listedAt?: string;
}

export interface PluginManagementItem {
  plugin: Plugin;
  versions: PluginManagementVersion[];
  latestVersion?: PluginManagementVersion;
  listedCount: number;
  pendingCount: number;
  totalDownloads: number;
  iconUrl?: string;
}

export interface PluginManagementListResult {
  items: PluginManagementItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PluginManagementUpdatePayload {
  summary: string;
  descriptionMd: string;
  homepage: string;
  repoUrl: string;
  license: string;
  tags: string[];
}

// 文档

export type DocGroup = 'lyrics' | 'api';
export type DocStatus = 'draft' | 'published';

/** 文档列表项 */
export interface DocListItem {
  id: number;
  slug: string;
  title: string;
  group: DocGroup;
  status: DocStatus;
  sortOrder: number;
  sizeBytes: number;
  updatedBy: string;
  updatedAt: string;
  publishedAt?: string;
}

export interface DocListResult {
  items: DocListItem[];
  total: number;
}

/** GET /api/v1/docs/nav：首页 / 侧栏 / 上一篇下一篇用的精简导航项（不分页，上限 1000） */
export interface DocNavItem {
  id: number;
  slug: string;
  title: string;
  group: DocGroup;
  updatedBy: string;
  updatedAt: string;
}

export interface DocNavResult {
  items: DocNavItem[];
}

export interface DocDetail {
  id: number;
  slug: string;
  title: string;
  group: DocGroup;
  status: DocStatus;
  sortOrder: number;
  content: string;
  createdBy: string;
  updatedBy: string;
  createdByInfo: UserInfo;
  updatedByInfo: UserInfo;
  publishedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocDetailResult {
  document: DocDetail;
  canEdit: boolean;
  revisionCount: number;
}

export interface DocPayload {
  slug?: string;
  title?: string;
  group?: DocGroup;
  status?: DocStatus;
  sortOrder?: number;
  content?: string;
  note?: string;
}

export interface DocRevisionItem {
  id: number;
  documentId: number;
  title: string;
  note: string;
  author: string;
  authorInfo: UserInfo;
  sizeBytes: number;
  createdAt: string;
}

export interface DocRevisionListResult {
  items: DocRevisionItem[];
  total: number;
}

export interface DocRevisionDetail extends DocRevisionItem {
  content: string;
}

/** 词库同步进度（GET /api/v1/manage/lexicon/status） */
export interface LexiconSyncProgress {
  total: number;
  downloaded: number;
  failed: number;
  currentFile: string;
  updatedAt?: string;
}

/** 单次词库同步历史 */
export interface LexiconSyncHistory {
  id: number;
  status: 'running' | 'success' | 'failed' | string;
  previousCommit: string;
  targetCommit: string;
  startedAt: string;
  completedAt?: string;
  addedCount: number;
  updatedCount: number;
  deletedCount: number;
  errorMessage: string;
  triggeredBy: string;
  progress?: LexiconSyncProgress;
}

/** 审核中心词库状态 */
export interface LexiconStatus {
  syncing: boolean;
  startedAt?: string;
  progress?: LexiconSyncProgress;
  lastSyncedAt?: string;
  lastSyncedCommit?: string;
  remoteCommit?: string;
  remoteError?: string;
  upToDate: boolean;
  latestHistory?: LexiconSyncHistory;
  histories: LexiconSyncHistory[];
}

/** 手动触发词库同步的返回 */
export interface LexiconTriggerResult {
  status: 'syncing' | 'queued' | 'up_to_date' | string;
  message: string;
  requestId?: string;
  previousCommit?: string;
  targetCommit?: string;
  startedAt?: string;
  queuePosition?: number;
  currentSyncRequestId?: string;
  currentSyncStartedAt?: string;
  lastSyncedCommit?: string;
  lastSyncedAt?: string;
}

/** 词库 API 调用统计（GET /api/v1/manage/lexicon/api-stats） */
export interface APIStatsOverview {
  todayCalls: number;
  totalCalls: number;
  successRate: number;
  avgDurationMs: number;
  noLyricsCalls: number;
  noLyricsRate: number;
}

export interface APIStatsTrendPoint {
  date: string;
  calls: number;
  success: number;
  clientErrors: number;
  serverErrors: number;
  avgDurationMs: number;
}

export interface APIStatsEndpointStat {
  method: string;
  endpoint: string;
  calls: number;
  successRate: number;
  avgDurationMs: number;
  noLyricsCalls: number;
  noLyricsRate: number;
}

export type APIStatsGranularity = 'day' | 'week' | 'month' | 'year';

export interface APIStatsResponse {
  granularity: APIStatsGranularity;
  rangeStart: string;
  rangeEnd: string;
  generatedAt: string;
  overview: APIStatsOverview;
  trend: APIStatsTrendPoint[];
  endpoints: APIStatsEndpointStat[];
}

/** 音源账号平台（与后端 platform 参数一致） */
export type MusicAccountPlatform = 'netease' | 'qqmusic';

/** QQ 音乐扫码登录方式 */
export type QQMusicLoginType = 'qq' | 'wx';

/** 音源账号资料 */
export interface MusicAccountProfile {
  userId: string;
  nickname: string;
  avatarUrl: string;
  isVip: boolean;
  vipLevel?: number;
  vipType?: number;
}

/** 单个音源账号状态 */
export interface MusicAccountStatus {
  platform: MusicAccountPlatform;
  loggedIn: boolean;
  hasCredential: boolean;
  profile?: MusicAccountProfile;
  message?: string;
}

/** 音源账号状态（GET /api/v1/admin/music-accounts/status） */
export interface MusicAccountsStatus {
  netease: MusicAccountStatus;
  qqmusic: MusicAccountStatus;
}

/** 扫码登录二维码 */
export interface MusicAccountQRCode {
  key: string;
  content: string;
  loginType?: QQMusicLoginType;
}

/** 扫码登录轮询状态 */
export type MusicQRState = 'waiting' | 'scanned' | 'success' | 'expired';

/** 扫码登录轮询结果 */
export interface MusicAccountQRCheckResult {
  state: MusicQRState;
  nickname?: string;
  avatarUrl?: string;
  profile?: MusicAccountProfile;
}
