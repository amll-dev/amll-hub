import { useEffect, useLayoutEffect } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * 站点 SEO 基础：
 * - SITE_URL / 默认标题描述 / 默认分享图
 * - 路由级默认 meta（Layout 挂载一次）
 * - 内容页 useSeo 覆写（标题、描述、canonical、OG、robots、JSON-LD）
 *
 * 后端 internal/service/seo_service.go 对同一批公开路由做了服务端注入，
 * 两边标题/描述保持同一口径，改动时请同步。
 */

export const DEFAULT_SITE_URL = 'https://amllhub.bikonoo.com';

export const SITE_URL = (import.meta.env.VITE_SITE_URL || DEFAULT_SITE_URL).replace(/\/+$/, '');

export const SITE_NAME = 'AMLL Hub';

export const DEFAULT_TITLE = 'AMLL Hub — AMLL TTML DB 歌词库';

export const DEFAULT_DESCRIPTION = 'Apple Music Like Lyrics 歌词社区 · 搜索、发现、贡献逐词歌词';

/** 品牌别名关键词：旧站 amlldb / AMLL DB 歌词站的搜索流量承接 */
export const SITE_KEYWORDS =
  'amlldb,AMLL DB,AMLL TTML DB,AMLL Hub,AMLL TTML 歌词站,Apple Music Like Lyrics,TTML 歌词,逐词歌词,歌词库';

export const DEFAULT_OG_IMAGE = '/logo.png';

export type SeoJsonLd = Record<string, unknown>;

export interface SeoMeta {
  title?: string;
  description?: string;
  /** 站内路径（/xxx）或绝对 URL；缺省用当前路径 */
  canonicalPath?: string;
  /** 站内路径或绝对 URL；缺省 /logo.png */
  image?: string;
  /** og:type，默认 website */
  type?: string;
  /** 默认 index,follow；私有/错误页传 noindex,follow */
  robots?: string;
  jsonLd?: SeoJsonLd[];
}

interface RouteSeo {
  title: string;
  description: string;
  robots?: string;
  type?: string;
  jsonLd?: SeoJsonLd[];
}

const INDEX = 'index,follow';
const NOINDEX = 'noindex,follow';

export function absoluteUrl(pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  if (!pathOrUrl.startsWith('/')) return `${SITE_URL}/${pathOrUrl}`;
  return `${SITE_URL}${pathOrUrl}`;
}

/** 压缩空白并截断，用于 description / 摘要 */
export function clampDescription(text: string, max = 160): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, Math.max(1, max - 1))}…`;
}

/** 把 Markdown / HTML 粗略转成纯文本摘要 */
export function plainExcerpt(source: string, max = 160): string {
  const text = source
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[*_~|]/g, ' ');
  return clampDescription(text, max);
}

export function breadcrumbJsonLd(items: { name: string; path?: string }[]): SeoJsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      ...(item.path ? { item: absoluteUrl(item.path) } : {}),
    })),
  };
}

export function organizationJsonLd(): SeoJsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: SITE_NAME,
    alternateName: ['amlldb', 'AMLL DB', 'AMLL TTML 歌词站'],
    url: `${SITE_URL}/`,
    logo: absoluteUrl(DEFAULT_OG_IMAGE),
    sameAs: ['https://github.com/amll-dev/amll-hub'],
  };
}

export function websiteJsonLd(): SeoJsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: SITE_NAME,
    alternateName: ['AMLL TTML 歌词库', 'amlldb', 'AMLL DB', 'AMLL TTML 歌词站'],
    url: `${SITE_URL}/`,
    description: DEFAULT_DESCRIPTION,
    inLanguage: 'zh-CN',
    publisher: { '@type': 'Organization', name: SITE_NAME, url: `${SITE_URL}/` },
  };
}

const STATIC_ROUTES: Record<string, RouteSeo> = {
  '/': {
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    jsonLd: [websiteJsonLd(), organizationJsonLd()],
  },
  '/ncm': {
    title: '音乐获取 · AMLL Hub',
    description: '搜索音乐歌曲 / 获取歌单，查看歌曲信息、歌词并播放或下载音乐文件',
  },
  '/ttml-ready': {
    title: 'AMLL TTML Ready · AMLL Hub',
    description: 'AMLL TTML Ready 词库网易云歌单',
  },
  '/ranking': {
    title: '排行榜 - 歌词播放排行与无歌词排行 · AMLL Hub',
    description:
      'AMLL Hub 排行榜：查看歌词播放日榜、周榜、月榜、总榜，以及按请求次数排序的无歌词排行，发现热门逐词歌词与待补歌词',
  },
  '/daily': {
    title: '每日推荐 - 社区每日歌曲分享 · AMLL Hub',
    description:
      'AMLL Hub 每日推荐：由社区投稿分享歌曲与推荐语，支持播放、点赞，并可按日期回看往期推荐',
  },
  '/plugins': {
    title: '插件商店 - Tool 插件、主题包与 Player 扩展 · AMLL Hub',
    description:
      'AMLL Hub 插件商店：切换浏览、下载适用于 AMLL TTML Tool 的功能插件与主题包，以及适用于 AMLL Player 的 .js 扩展程序；查看版本记录、评分、下载量与使用说明',
  },
  '/docs': {
    title: '文档 - 歌词库格式规范、投稿审核与 API 接入 · AMLL Hub',
    description:
      'AMLL TTML 歌词库与站内功能文档：歌词格式规范、投稿与审核说明，以及 AMLL Hub API 接口与接入说明',
  },
  '/creator/gallery': {
    title: '投稿广场 - 公开歌词投稿与审核进度 · AMLL Hub',
    description:
      '浏览 AMLL Hub 全站公开的歌词投稿，按状态筛选并查看审核进度、歌词预览与评论，登录后可参与评论或投稿',
  },
  '/terms': {
    title: '用户协议 · AMLL Hub',
    description:
      'AMLL Hub 用户服务协议：平台服务内容、账号使用规范、歌词投稿与内容规则，以及网站、Android 客户端与 QQ 机器人的使用条款',
  },
  '/privacy': {
    title: '隐私政策 · AMLL Hub',
    description:
      'AMLL Hub 隐私政策：说明在使用网站、公开只读接口、Android 客户端与 QQ 机器人时，如何收集、使用、存储和共享个人信息及用户权利',
  },
};

const PRIVATE_PREFIXES = [
  '/review',
  '/profile',
  '/messages',
  '/bind-account',
  '/plugin-auth',
  '/register',
  '/reset-password',
  '/auth',
];

const PRIVATE_EXACT = [
  '/creator',
  '/creator/plugins',
  '/creator/requests',
  '/creator/placeholders',
];

const PRIVATE_PATTERNS = [
  /^\/creator\/lyrics\/editor(\/|$)/,
  /^\/creator\/requests\/[^/]+\/edit$/,
  /^\/creator\/placeholders\/[^/]+\/edit$/,
  /^\/creator\/plugins\/detail$/,
];

const PRIVATE_ROUTE_SEO: Record<string, RouteSeo> = {
  '/review': {
    title: '审核中心 · AMLL Hub',
    description: 'AMLL Hub 账号管理',
    robots: NOINDEX,
  },
  '/profile': { title: '个人中心 · AMLL Hub', description: 'AMLL Hub 账号管理', robots: NOINDEX },
  '/messages': {
    title: '消息中心 · AMLL Hub',
    description: 'AMLL Hub 账号管理',
    robots: NOINDEX,
  },
  '/bind-account': {
    title: '绑定账号 · AMLL Hub',
    description: 'AMLL Hub 账号管理',
    robots: NOINDEX,
  },
  '/plugin-auth': {
    title: '插件授权 · AMLL Hub',
    description: '授权插件访问你的 AMLL Hub 账号',
    robots: NOINDEX,
  },
  '/register': { title: '注册 · AMLL Hub', description: 'AMLL Hub 账号管理', robots: NOINDEX },
  '/reset-password': {
    title: '重置密码 · AMLL Hub',
    description: 'AMLL Hub 账号管理',
    robots: NOINDEX,
  },
  '/creator': {
    title: '创作中心 · AMLL Hub',
    description: 'AMLL Hub 账号管理',
    robots: NOINDEX,
  },
  '/auth': { title: '登录 · AMLL Hub', description: 'AMLL Hub 账号管理', robots: NOINDEX },
};

const PRIVATE_DEFAULT: RouteSeo = {
  title: '创作中心 · AMLL Hub',
  description: 'AMLL Hub 账号管理',
  robots: NOINDEX,
};

function matchPrivate(pathname: string): RouteSeo | null {
  if (PRIVATE_EXACT.includes(pathname)) return PRIVATE_ROUTE_SEO[pathname] ?? PRIVATE_DEFAULT;
  for (const prefix of PRIVATE_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      return PRIVATE_ROUTE_SEO[prefix] ?? PRIVATE_DEFAULT;
    }
  }
  for (const pattern of PRIVATE_PATTERNS) {
    if (pattern.test(pathname)) return PRIVATE_DEFAULT;
  }
  return null;
}

/** 按路径解析默认 meta（服务端注入与前端路由默认保持同一套口径） */
export function resolveRouteMeta(pathname: string): SeoMeta {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;

  const staticMeta = STATIC_ROUTES[normalized];
  if (staticMeta) return { ...staticMeta, robots: staticMeta.robots ?? INDEX };

  // 平台歌词搜索 / 在线歌词查看保留为站内工具页，但不显示在搜索引擎
  if (normalized === '/lyrics-search') {
    return {
      title: '平台歌词搜索 · AMLL Hub',
      description: '搜索网易云、QQ 音乐、酷狗音乐平台歌词',
      robots: NOINDEX,
    };
  }
  if (/^\/online-lyric\/[^/]+\/[^/]+$/.test(normalized)) {
    return {
      title: '在线歌词查看 · AMLL Hub',
      description: '站内工具页面：查看平台歌曲歌词。',
      robots: NOINDEX,
    };
  }
  if (normalized === '/stats') {
    return { title: '统计 · AMLL Hub', description: 'AMLL Hub 账号管理', robots: NOINDEX };
  }

  const priv = matchPrivate(normalized);
  if (priv) return { ...priv, robots: NOINDEX };

  if (/^\/lyric\/[^/]+\/versions$/.test(normalized)) {
    return {
      title: '歌词历史版本 · AMLL Hub',
      description: '查看该歌词的历史版本记录，浏览各版本信息并下载对应版本的 TTML 文件。',
      robots: INDEX,
    };
  }
  if (/^\/lyric\/[^/]+$/.test(normalized)) {
    return {
      title: '歌词详情 - 逐词歌词查看 · AMLL Hub',
      description:
        '查看收录于 AMLL TTML 歌词库的逐词歌词，支持逐字高亮、背景歌词、翻译与音译显示，可查看历史版本并下载原始 TTML 文件。',
      robots: INDEX,
    };
  }
  if (normalized === '/docs' || /^\/docs\/[^/]+$/.test(normalized)) {
    return {
      title: '文档 · AMLL Hub',
      description: STATIC_ROUTES['/docs']!.description,
      robots: INDEX,
    };
  }
  if (/^\/plugins\/[^/]+$/.test(normalized)) {
    return {
      title: '插件详情 · AMLL Hub',
      description: '查看 AMLL 插件（Tool 插件与 Player 插件）的版本记录、功能介绍、评分与下载量。',
      robots: INDEX,
    };
  }
  if (/^\/user\/[^/]+$/.test(normalized)) {
    return {
      title: '用户主页 · AMLL Hub',
      description: '查看 AMLL Hub 用户的公开资料、歌词投稿与贡献记录。',
      robots: INDEX,
    };
  }
  if (normalized === '/creator/gallery/detail' || normalized === '/creator/lyrics/detail') {
    return {
      title: '投稿详情 · AMLL Hub',
      description: '查看 AMLL Hub 公开的歌词投稿详情、审核进度与逐词歌词预览。',
      robots: INDEX,
    };
  }
  if (/^\/creator\/requests\/[^/]+$/.test(normalized)) {
    return {
      title: '歌词请愿详情 · AMLL Hub',
      description: '查看歌词请愿详情、支持人数与评论，了解词库缺失歌曲的求词进度。',
      robots: INDEX,
    };
  }
  if (/^\/creator\/placeholders\/[^/]+$/.test(normalized)) {
    return {
      title: '歌词制作占位详情 · AMLL Hub',
      description: '查看歌词制作占位清单与制作进度，了解待补全歌词的歌曲列表。',
      robots: INDEX,
    };
  }

  return {
    title: '页面不存在 · AMLL Hub',
    description: '你访问的页面可能已被移除，或链接地址有误',
    robots: NOINDEX,
  };
}

function setMetaTag(attr: 'name' | 'property', key: string, content: string | null): void {
  const selector = `meta[${attr}="${key}"]`;
  let el = document.head.querySelector<HTMLMetaElement>(selector);
  if (content === null || content === '') {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function setCanonical(href: string): void {
  let el = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', 'canonical');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

function setJsonLd(items: SeoJsonLd[]): void {
  document.head.querySelectorAll('script[data-seo-jsonld]').forEach((node) => node.remove());
  for (const item of items) {
    const script = document.createElement('script');
    script.type = 'application/ld+json';
    script.setAttribute('data-seo-jsonld', '');
    script.textContent = JSON.stringify(item).replace(/</g, '\\u003c');
    document.head.appendChild(script);
  }
}

/** 应用一份 meta 到 document.head */
export function applySeo(meta: SeoMeta, currentPath: string): void {
  const title = meta.title || DEFAULT_TITLE;
  const description = meta.description || DEFAULT_DESCRIPTION;
  const canonical = absoluteUrl(meta.canonicalPath || currentPath || '/');
  const image = absoluteUrl(meta.image || DEFAULT_OG_IMAGE);
  const robots = meta.robots || INDEX;
  const type = meta.type || 'website';

  document.title = title;
  setMetaTag('name', 'description', description);
  setMetaTag('name', 'keywords', SITE_KEYWORDS);
  setMetaTag('name', 'robots', robots);
  setCanonical(canonical);

  setMetaTag('property', 'og:site_name', SITE_NAME);
  setMetaTag('property', 'og:locale', 'zh_CN');
  setMetaTag('property', 'og:type', type);
  setMetaTag('property', 'og:title', title);
  setMetaTag('property', 'og:description', description);
  setMetaTag('property', 'og:url', canonical);
  setMetaTag('property', 'og:image', image);

  setMetaTag('name', 'twitter:card', 'summary');
  setMetaTag('name', 'twitter:title', title);
  setMetaTag('name', 'twitter:description', description);
  setMetaTag('name', 'twitter:image', image);

  setJsonLd(meta.jsonLd ?? []);
}

/** 当前路径是否有页面级覆写（内容页数据到达后会注册） */
let activeOverrideKey: string | null = null;

/** Layout 挂载：为每个路由应用默认 meta（页面级 useSeo 优先） */
export function useRouteSeo(): void {
  const location = useLocation();
  const key = location.pathname + location.search;
  useLayoutEffect(() => {
    if (activeOverrideKey === key) return;
    applySeo(resolveRouteMeta(location.pathname), key);
  }, [location.pathname, location.search, key]);
}

/**
 * 内容页 SEO 覆写：传入 null/undefined 表示数据未就绪，回退到路由默认。
 * 用 JSON 序列化做依赖，避免调用方每次渲染新建对象导致重复写入 head。
 */
export function useSeo(meta: SeoMeta | null | undefined): void {
  const location = useLocation();
  const key = location.pathname + location.search;
  const serialized = meta ? JSON.stringify(meta) : '';
  useEffect(() => {
    if (!serialized) return;
    activeOverrideKey = key;
    applySeo(JSON.parse(serialized) as SeoMeta, key);
    return () => {
      if (activeOverrideKey === key) activeOverrideKey = null;
    };
  }, [serialized, key]);
}
