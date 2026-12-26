/**
 * API 文档页「在线测试」配置与纯函数工具。
 *
 * 文档正文里用独立一行的 `[[api:actionId]]` 标记需要插入调试卡片的位置，
 * 渲染前由 injectApiTesterTriggers 转成与 amll.dev 一致的接口卡片，
 * DocDetailPage 点击后打开 ApiTester 并定位到对应端点。
 */

export type ApiHttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

export interface ApiDocParam {
  name: string;
  /** 参数位置：path 会替换路径中的 `{name}`，query 拼到查询串 */
  in: 'query' | 'path';
  type?: 'string' | 'number' | 'boolean';
  required?: boolean;
  placeholder?: string;
  description?: string;
}

export interface ApiDocEndpoint {
  id: string;
  group: 'amll' | 'hub';
  method: ApiHttpMethod;
  path: string;
  summary: string;
  authRequired?: boolean;
  pathParams?: ApiDocParam[];
  params?: ApiDocParam[];
  body?: {
    format: 'json' | 'text';
    template: string;
  };
}

/** 调试器可选端点（与迁移里的 API 文档保持同一套路径/参数） */
export const API_DOC_ENDPOINTS: ApiDocEndpoint[] = [
  // ---------------- AMLL TTML 兼容接口 ----------------
  {
    id: 'searchLyrics',
    group: 'amll',
    method: 'GET',
    path: '/v1/lyrics/search',
    summary: '搜索歌词',
    params: [
      {
        name: 'q',
        in: 'query',
        placeholder: 'ME!',
        description: '全局模糊搜索关键词',
      },
      { name: 'musicName', in: 'query', placeholder: 'ME!', description: '歌曲名' },
      {
        name: 'artistName',
        in: 'query',
        placeholder: 'Taylor Swift',
        description: '歌手名',
      },
      { name: 'albumName', in: 'query', placeholder: 'Lover', description: '专辑名' },
      {
        name: 'lyricText',
        in: 'query',
        placeholder: 'handful',
        description: '歌词正文',
      },
      {
        name: 'authorId',
        in: 'query',
        placeholder: '50747104',
        description: '歌词贡献者 GitHub ID',
      },
      {
        name: 'authorUsername',
        in: 'query',
        placeholder: 'Xionghaizi001',
        description: '歌词贡献者 GitHub 用户名',
      },
      {
        name: 'page',
        in: 'query',
        type: 'number',
        placeholder: '1',
        description: '页码（从 1 起算）',
      },
      {
        name: 'pageSize',
        in: 'query',
        type: 'number',
        placeholder: '50',
        description: '每页条目数（1-100）',
      },
    ],
  },
  {
    id: 'getLyric',
    group: 'amll',
    method: 'GET',
    path: '/v1/lyrics/get',
    summary: '获取歌词',
    params: [
      {
        name: 'id',
        in: 'query',
        placeholder: '269710089745311',
        description: '歌词 ID（由歌词文件名生成的 53 位整数）',
      },
      {
        name: 'filename',
        in: 'query',
        placeholder: '1768754400682-250306205-r6IrpmBd.ttml',
        description: '歌词文件名，必须以 .ttml 结尾',
      },
      {
        name: 'ncmMusicId',
        in: 'query',
        placeholder: '1361348080',
        description: '网易云音乐歌曲 ID',
      },
      {
        name: 'qqMusicId',
        in: 'query',
        placeholder: '0032UZe62rZk9K',
        description: 'QQ 音乐歌曲 ID',
      },
      {
        name: 'appleMusicId',
        in: 'query',
        placeholder: '1468058706',
        description: 'Apple Music 歌曲 ID',
      },
      {
        name: 'spotifyId',
        in: 'query',
        placeholder: '2Rk4JlNc2TPmZe2af99d45',
        description: 'Spotify 歌曲 ID',
      },
      {
        name: 'isrc',
        in: 'query',
        placeholder: 'USUG11901494',
        description: '国际标准音像制品编码 (ISRC)',
      },
      {
        name: 'format',
        in: 'query',
        placeholder: 'ttml',
        description: '歌词格式，目前仅支持 ttml',
      },
    ],
  },
  {
    id: 'lrcLibSearch',
    group: 'amll',
    method: 'GET',
    path: '/v1/lrclib/search',
    summary: 'LrcLib 搜索歌词',
    params: [
      {
        name: 'q',
        in: 'query',
        placeholder: 'ME!',
        description: '全局模糊搜索关键词',
      },
      { name: 'track_name', in: 'query', placeholder: 'ME!', description: '歌曲名' },
      {
        name: 'artist_name',
        in: 'query',
        placeholder: 'Taylor Swift',
        description: '歌手名',
      },
      { name: 'album_name', in: 'query', placeholder: 'Lover', description: '专辑名' },
      {
        name: 'page',
        in: 'query',
        type: 'number',
        placeholder: '1',
        description: '页码（从 1 起算）',
      },
      {
        name: 'pageSize',
        in: 'query',
        type: 'number',
        placeholder: '50',
        description: '每页条目数（1-100）',
      },
    ],
  },
  {
    id: 'lrcLibGet',
    group: 'amll',
    method: 'GET',
    path: '/v1/lrclib/get',
    summary: 'LrcLib 模糊匹配',
    params: [
      {
        name: 'track_name',
        in: 'query',
        required: true,
        placeholder: 'ME!',
        description: '歌曲名',
      },
      {
        name: 'artist_name',
        in: 'query',
        required: true,
        placeholder: 'Taylor Swift',
        description: '歌手名',
      },
      { name: 'album_name', in: 'query', placeholder: 'Lover', description: '专辑名' },
    ],
  },
  {
    id: 'lrcLibGetById',
    group: 'amll',
    method: 'GET',
    path: '/v1/lrclib/get/{id}',
    summary: 'LrcLib 按 ID 获取',
    pathParams: [
      {
        name: 'id',
        in: 'path',
        type: 'number',
        required: true,
        placeholder: '269710089745311',
        description: '歌词 ID（由歌词文件名生成的 53 位整数）',
      },
    ],
  },

  // ---------------- AMLL Hub 业务接口 ----------------
  {
    id: 'hubSearch',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/search',
    summary: '搜索词库',
    params: [
      { name: 'q', in: 'query', placeholder: 'ME!', description: '搜索关键词' },
      {
        name: 'field',
        in: 'query',
        placeholder: 'all',
        description: '搜索字段：all / song / artist / album / id / lyric / author / community',
      },
      {
        name: 'limit',
        in: 'query',
        type: 'number',
        placeholder: '20',
        description: '每页条目数（1-100，默认 20）',
      },
      {
        name: 'offset',
        in: 'query',
        type: 'number',
        placeholder: '0',
        description: '偏移量（0-10000）',
      },
      {
        name: 'all',
        in: 'query',
        placeholder: 'true',
        description: '设为 true 时忽略 limit，最多返回 10000 条',
      },
    ],
  },
  {
    id: 'hubSearchCounts',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/search/counts',
    summary: '搜索页各 Tab 命中数',
    params: [{ name: 'q', in: 'query', placeholder: 'ME!', description: '搜索关键词' }],
  },
  {
    id: 'hubLegacySearch',
    group: 'hub',
    method: 'POST',
    path: '/api/v1/search-lyrics',
    summary: '旧歌词站搜索兼容',
    body: {
      format: 'json',
      template: '{\n  "query": "ME!",\n  "type": "all"\n}',
    },
  },
  {
    id: 'hubStats',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/stats',
    summary: '词库统计',
  },
  {
    id: 'hubLatestSongs',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/latest-songs',
    summary: '最新收录',
  },
  {
    id: 'hubBatch',
    group: 'hub',
    method: 'POST',
    path: '/api/v1/songs/batch',
    summary: '按平台 ID 批量查询',
    body: {
      format: 'json',
      template: '{\n  "platform": "ncm",\n  "ids": ["1361348080"]\n}',
    },
  },
  {
    id: 'hubLyricFile',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/lyrics/{folder}/{filename}',
    summary: '获取歌词文件（TTML）',
    pathParams: [
      {
        name: 'folder',
        in: 'path',
        required: true,
        placeholder: 'raw-lyrics',
        description: '歌词目录：raw-lyrics / ncm-lyrics / qq-lyrics / spotify-lyrics / am-lyrics',
      },
      {
        name: 'filename',
        in: 'path',
        required: true,
        placeholder: '1768754400682-250306205-r6IrpmBd.ttml',
        description: 'raw-lyrics 传文件名（含 .ttml），其他目录传平台歌曲 ID',
      },
    ],
  },
  {
    id: 'hubLyricView',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/lyrics/view/{filename}',
    summary: '解析歌词并返回结构化预览',
    pathParams: [
      {
        name: 'filename',
        in: 'path',
        required: true,
        placeholder: '1768754400682-250306205-r6IrpmBd.ttml',
        description: 'raw-lyrics 目录下的歌词文件名（含 .ttml）',
      },
    ],
  },
  {
    id: 'hubLyricVersions',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/lyrics/versions/{filename}',
    summary: '查询歌词历史版本',
    pathParams: [
      {
        name: 'filename',
        in: 'path',
        required: true,
        placeholder: '1768754400682-250306205-r6IrpmBd.ttml',
        description: 'raw-lyrics 目录下的歌词文件名（含 .ttml）',
      },
    ],
  },
  {
    id: 'hubLyricParse',
    group: 'hub',
    method: 'POST',
    path: '/api/v1/lyrics/parse',
    summary: '解析任意 TTML 文本',
    body: {
      format: 'text',
      template:
        '<tt xmlns="http://www.w3.org/ns/ttml">\n  <body>\n    <div>\n      <p begin="00:00.000" end="00:03.000">Hello world</p>\n    </div>\n  </body>\n</tt>',
    },
  },
  {
    id: 'hubNotFoundRanking',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/not-found-ranking',
    summary: '无歌词排行榜',
    params: [
      {
        name: 'limit',
        in: 'query',
        placeholder: 'all',
        description: '返回条数，默认 all（全部）',
      },
      {
        name: 'offset',
        in: 'query',
        type: 'number',
        placeholder: '0',
        description: '分页偏移量',
      },
      {
        name: 'days',
        in: 'query',
        type: 'number',
        placeholder: '7',
        description: '统计最近天数（默认 7）',
      },
      { name: 'platform', in: 'query', placeholder: 'ncm', description: '限定平台，如 ncm' },
    ],
  },
  {
    id: 'hubNotFoundStats',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/not-found-stats',
    summary: '无歌词统计',
  },
  {
    id: 'lyricPlayRanking',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/lyric-plays/ranking',
    summary: '歌词播放排行榜',
    params: [
      {
        name: 'period',
        in: 'query',
        placeholder: 'week',
        description: '榜单周期：day / week / month / total（默认 week）',
      },
      {
        name: 'page',
        in: 'query',
        type: 'number',
        placeholder: '1',
        description: '页码（默认 1，仅展示前 100 名）',
      },
      {
        name: 'pageSize',
        in: 'query',
        type: 'number',
        placeholder: '20',
        description: '每页条数（1-100，默认 20）',
      },
    ],
  },
  {
    id: 'lyricPlayCounts',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/lyric-plays/counts',
    summary: '批量查询歌词播放量',
    params: [
      {
        name: 'files',
        in: 'query',
        placeholder: '1768754400682-250306205-r6IrpmBd.ttml',
        description: '歌词文件名（可重复传 files 参数，最多 100 个）',
      },
    ],
  },
  {
    id: 'hubDocs',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/docs',
    summary: '公开文档列表',
    params: [
      {
        name: 'group',
        in: 'query',
        placeholder: 'api',
        description: '文档分组：lyrics / api',
      },
      { name: 'q', in: 'query', placeholder: 'API', description: '按标题或 slug 搜索' },
      {
        name: 'page',
        in: 'query',
        type: 'number',
        placeholder: '1',
        description: '页码（不传 page 时自动聚合全部已发布文档）',
      },
      {
        name: 'pageSize',
        in: 'query',
        type: 'number',
        placeholder: '20',
        description: '每页条目数（最大 50）',
      },
    ],
  },
  {
    id: 'hubDocNav',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/docs/nav',
    summary: '文档精简导航',
  },
  {
    id: 'hubDocDetail',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/docs/{slug}',
    summary: '公开文档详情',
    pathParams: [
      {
        name: 'slug',
        in: 'path',
        required: true,
        placeholder: 'api-overview',
        description: '文档 slug',
      },
    ],
  },
  {
    id: 'hubSubmissions',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/submissions',
    summary: '投稿列表（广场公开）',
    params: [
      {
        name: 'mode',
        in: 'query',
        placeholder: 'square',
        description:
          '列表模式：square / creator / review / reviewer（默认 creator，匿名需 square）',
      },
      {
        name: 'status',
        in: 'query',
        placeholder: 'all',
        description: '按状态过滤，默认 all',
      },
      { name: 'language', in: 'query', placeholder: 'zh', description: '按语言过滤' },
      { name: 'search', in: 'query', placeholder: 'ME!', description: '搜索关键词' },
      {
        name: 'page',
        in: 'query',
        type: 'number',
        placeholder: '1',
        description: '页码（默认 1）',
      },
      {
        name: 'limit',
        in: 'query',
        type: 'number',
        placeholder: '50',
        description: '每页条数（1-200，默认 50）',
      },
    ],
  },
  {
    id: 'hubSubmissionDetail',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/submissions/{id}',
    summary: '投稿详情',
    pathParams: [
      {
        name: 'id',
        in: 'path',
        type: 'number',
        required: true,
        placeholder: '1',
        description: '投稿 ID',
      },
    ],
  },
  {
    id: 'hubSubmissionTtml',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/submissions/{id}/ttml',
    summary: '投稿 TTML 文本',
    pathParams: [
      {
        name: 'id',
        in: 'path',
        type: 'number',
        required: true,
        placeholder: '1',
        description: '投稿 ID',
      },
    ],
  },
  {
    id: 'hubLyricRequests',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/lyric-requests',
    summary: '歌词请愿列表',
    params: [
      {
        name: 'status',
        in: 'query',
        placeholder: 'pending',
        description: '按状态过滤，如 pending / completed',
      },
      { name: 'q', in: 'query', placeholder: 'ME!', description: '搜索歌名或歌手' },
      { name: 'sort', in: 'query', placeholder: 'hot', description: '排序方式，hot 为热门' },
      {
        name: 'page',
        in: 'query',
        type: 'number',
        placeholder: '1',
        description: '页码（默认 1）',
      },
      {
        name: 'pageSize',
        in: 'query',
        type: 'number',
        placeholder: '12',
        description: '每页条数（默认 12）',
      },
    ],
  },
  {
    id: 'hubLyricRequestHot',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/lyric-requests/hot',
    summary: '热门歌词请愿',
    params: [
      {
        name: 'limit',
        in: 'query',
        type: 'number',
        placeholder: '6',
        description: '返回条数（1-20，默认 6）',
      },
    ],
  },
  {
    id: 'hubPlaceholders',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/lyric-placeholders',
    summary: '歌词制作占位列表',
    params: [
      { name: 'status', in: 'query', placeholder: 'open', description: '按状态过滤' },
      { name: 'q', in: 'query', placeholder: 'ME!', description: '搜索歌名或歌手' },
      {
        name: 'page',
        in: 'query',
        type: 'number',
        placeholder: '1',
        description: '页码（默认 1）',
      },
      {
        name: 'pageSize',
        in: 'query',
        type: 'number',
        placeholder: '12',
        description: '每页条数（默认 12）',
      },
    ],
  },
  {
    id: 'hubDailyRecs',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/daily-recommendations',
    summary: '每日推荐列表',
  },
  {
    id: 'hubDailyRecToday',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/daily-recommendations/today',
    summary: '今日推荐',
  },
  {
    id: 'hubUsersSearch',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/users/search',
    summary: '搜索用户',
    params: [
      {
        name: 'q',
        in: 'query',
        placeholder: 'Xionghaizi001',
        description: '用户名 / 昵称关键词',
      },
      {
        name: 'limit',
        in: 'query',
        type: 'number',
        placeholder: '20',
        description: '返回条数（1-50，默认 20）',
      },
    ],
  },
  {
    id: 'hubUserProfile',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/users/{name}',
    summary: '公开用户主页',
    pathParams: [
      {
        name: 'name',
        in: 'path',
        required: true,
        placeholder: 'Xionghaizi001',
        description: '用户名',
      },
    ],
  },
  {
    id: 'hubStorePlugins',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/store/plugins',
    summary: '插件列表',
    params: [
      {
        name: 'page',
        in: 'query',
        type: 'number',
        placeholder: '1',
        description: '页码（默认 1）',
      },
      {
        name: 'page_size',
        in: 'query',
        type: 'number',
        placeholder: '20',
        description: '每页条数（默认 20）',
      },
      { name: 'q', in: 'query', placeholder: '歌词', description: '搜索插件' },
      {
        name: 'channel',
        in: 'query',
        placeholder: 'trusted-js,theme',
        description:
          '渠道（单个或英文逗号分隔多个，留空返回全部）：trusted-js 功能插件 / theme 主题包 / amll-player AMLL Player 插件。Tool 商店传 trusted-js,theme，Player 商店传 amll-player',
      },
      {
        name: 'sort',
        in: 'query',
        placeholder: 'recent',
        description: '排序：recent / downloads / name',
      },
    ],
  },
  {
    id: 'hubStorePlugin',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/store/plugins/{key}',
    summary: '插件详情',
    pathParams: [
      {
        name: 'key',
        in: 'path',
        required: true,
        placeholder: 'amll-plugin-demo',
        description: '插件标识（pluginKey）',
      },
    ],
  },
  {
    id: 'hubStoreCatalog',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/store/catalog.json',
    summary: '插件目录 JSON',
  },
  {
    id: 'hubSyncStatus',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/sync/status',
    summary: '同步状态',
  },
  {
    id: 'hubHealth',
    group: 'hub',
    method: 'GET',
    path: '/health',
    summary: '健康检查',
  },
  {
    id: 'hubAuthLogin',
    group: 'hub',
    method: 'POST',
    path: '/api/v1/auth/login',
    summary: '账号密码登录',
    body: {
      format: 'json',
      template: '{\n  "username": "demo_user",\n  "password": "your-password"\n}',
    },
  },
  {
    id: 'hubAuthProfile',
    group: 'hub',
    method: 'GET',
    path: '/api/v1/auth/profile',
    summary: '当前登录用户资料',
    authRequired: true,
  },
  {
    id: 'hubLyricRequestCreate',
    group: 'hub',
    method: 'POST',
    path: '/api/v1/lyric-requests',
    summary: '发起歌词请愿',
    authRequired: true,
    body: {
      format: 'json',
      template:
        '{\n  "songName": "ME!",\n  "artist": "Taylor Swift",\n  "album": "Lover",\n  "ncmId": "",\n  "qqId": "",\n  "spotifyId": "",\n  "appleMusicId": "",\n  "hasAppleTtml": false,\n  "extraInfo": "",\n  "note": ""\n}',
    },
  },
];

const ENDPOINT_MAP = new Map(API_DOC_ENDPOINTS.map((endpoint) => [endpoint.id, endpoint]));

export function getApiDocEndpoint(id: string): ApiDocEndpoint | undefined {
  return ENDPOINT_MAP.get(id);
}

/** 用路径参数替换路径占位符，未填写的保留 `{name}` */
export function formatEndpointPath(
  endpoint: ApiDocEndpoint,
  pathParams: Record<string, string>
): string {
  let path = endpoint.path;
  for (const param of endpoint.pathParams ?? []) {
    const raw = (pathParams[param.name] ?? '').trim();
    path = path.replace(`{${param.name}}`, raw ? encodeURIComponent(raw) : `{${param.name}}`);
  }
  return path;
}

/** 根据占位符生成路径参数的初始值（与 amll.dev 调试器一致，默认填入示例值） */
export function initialPathParams(endpoint: ApiDocEndpoint): Record<string, string> {
  const values: Record<string, string> = {};
  for (const param of endpoint.pathParams ?? []) {
    values[param.name] = param.placeholder?.replace('例如: ', '') ?? '';
  }
  return values;
}

/** 文档正文里的 `[[api:actionId]]` → 与 amll.dev 一致的调试卡片（交给 marked 作为 HTML 渲染） */
export function injectApiTesterTriggers(markdown: string): string {
  if (!markdown) return markdown;
  return markdown.replace(/^\[\[api:([A-Za-z0-9_-]+)\]\][ \t]*$/gm, (match, id: string) => {
    const endpoint = ENDPOINT_MAP.get(id);
    if (!endpoint) return match;
    const method = endpoint.method.toLowerCase();
    return [
      '<div class="amll-api-card">',
      '<div class="card-address-bar">',
      `<span class="method ${method}">${endpoint.method}</span>`,
      `<span class="card-path">${endpoint.path}</span>`,
      '</div>',
      `<button type="button" class="card-debug-btn" data-api-trigger="${endpoint.id}">调 试</button>`,
      '</div>',
    ].join('');
  });
}
