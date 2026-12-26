package service

import (
	"context"
	"errors"
	"fmt"
	"html"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/amll-dev/amll-hub/backend/internal/config"
	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
	logrus "github.com/sirupsen/logrus"
)

// PageSEO 服务端渲染进 index.html 的页面级 SEO 信息。
type PageSEO struct {
	Status      int
	Title       string
	Description string
	// Canonical 站内路径或绝对地址
	Canonical string
	Robots    string
	OGType    string
	Image     string
	JSONLD    []map[string]any
	// BodyHTML 注入到 #root 内的无脚本可读正文（已转义/已消毒）
	BodyHTML string

	// transient 标记故障降级页（如上游暂不可用），只做短缓存
	transient bool
}

const (
	seoRobotsIndex   = "index,follow"
	seoRobotsNoindex = "noindex,follow"

	seoDefaultImage = "/logo.png"

	seoHomeTitle = "AMLL Hub — AMLL TTML DB 歌词库"
	seoHomeDesc  = "Apple Music Like Lyrics 歌词社区 · 搜索、发现、贡献逐词歌词"

	seoPageCacheTTL = 10 * time.Minute
	// 404 与故障降级页只做短缓存，避免瞬时故障被固定 10 分钟
	seoTransientCacheTTL = time.Minute
	seoSitemapCacheTTL   = time.Hour
	// sitemap 单文件上限按协议为 50000，各数据源配额之和不得超过该值
	seoSitemapMaxURLs            = 50000
	seoSitemapMaxLyricURLs       = 30000
	seoSitemapMaxSubmissionURLs  = 2000
	seoSitemapMaxRequestURLs     = 2000
	seoSitemapMaxPlaceholderURLs = 2000
)

var (
	seoEditPathPattern = regexp.MustCompile(`^/creator/(requests|placeholders)/[^/]+/edit$`)

	seoPrivatePrefixes = []string{
		"/review", "/profile", "/messages", "/bind-account", "/register",
		"/reset-password", "/auth",
	}
)

// SeoService 负责按请求路径解析页面 SEO，并生成 sitemap。
type SeoService struct {
	cfg     *config.Config
	repo    *repository.SeoRepo
	lyrics  *LyricsService
	docs    *DocumentService
	plugins *PluginStoreService
	users   *UserProfileService
	online  *OnlineSearchService
	subs    *SubmissionService
	reqs    *LyricRequestService
	holders *LyricPlaceholderService
	daily   *DailyRecommendationService
	latest  *LatestSongService

	cacheMu   sync.RWMutex
	pageCache map[string]seoPageCacheEntry

	resolveMu       sync.Mutex
	resolveInFlight map[string]*seoResolveCall

	sitemapMu      sync.Mutex
	sitemapXML     string
	sitemapExpires time.Time
}

type seoPageCacheEntry struct {
	page    *PageSEO
	expires time.Time
}

type seoResolveCall struct {
	done chan struct{}
	page *PageSEO
}

// NewSeoService 创建 SeoService。
func NewSeoService(
	cfg *config.Config,
	repo *repository.SeoRepo,
	lyrics *LyricsService,
	docs *DocumentService,
	plugins *PluginStoreService,
	users *UserProfileService,
	online *OnlineSearchService,
	subs *SubmissionService,
	reqs *LyricRequestService,
	holders *LyricPlaceholderService,
	daily *DailyRecommendationService,
	latest *LatestSongService,
) *SeoService {
	return &SeoService{
		cfg:       cfg,
		repo:      repo,
		lyrics:    lyrics,
		docs:      docs,
		plugins:   plugins,
		users:     users,
		online:    online,
		subs:      subs,
		reqs:      reqs,
		holders:   holders,
		daily:     daily,
		latest:    latest,
		pageCache: make(map[string]seoPageCacheEntry),
	}
}

// SiteURL 返回站点公网地址
func (s *SeoService) SiteURL() string {
	if s.cfg != nil {
		if u := strings.TrimRight(strings.TrimSpace(s.cfg.SEO.SiteURL), "/"); u != "" {
			return u
		}
	}
	return "http://localhost:5173"
}

func (s *SeoService) abs(p string) string {
	if strings.HasPrefix(p, "http://") || strings.HasPrefix(p, "https://") {
		return p
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return s.SiteURL() + p
}

type seoCrumb struct {
	name string
	path string
}

func (s *SeoService) breadcrumb(items ...seoCrumb) map[string]any {
	list := make([]map[string]any, 0, len(items))
	for i, it := range items {
		entry := map[string]any{
			"@type":    "ListItem",
			"position": i + 1,
			"name":     it.name,
		}
		if it.path != "" {
			entry["item"] = s.abs(it.path)
		}
		list = append(list, entry)
	}
	return map[string]any{
		"@context":        "https://schema.org",
		"@type":           "BreadcrumbList",
		"itemListElement": list,
	}
}

func (s *SeoService) simplePage(title, desc string) *PageSEO {
	return &PageSEO{
		Status:      200,
		Title:       title,
		Description: desc,
		Robots:      seoRobotsIndex,
		OGType:      "website",
	}
}

func (s *SeoService) notFoundPage() *PageSEO {
	return &PageSEO{
		Status:      404,
		Title:       "页面不存在 · AMLL Hub",
		Description: "你访问的页面可能已被移除，或链接地址有误",
		Robots:      seoRobotsNoindex,
		OGType:      "website",
	}
}

func (s *SeoService) privatePage(title string) *PageSEO {
	return &PageSEO{
		Status:      200,
		Title:       title,
		Description: "AMLL Hub 账号管理",
		Robots:      seoRobotsNoindex,
		OGType:      "website",
	}
}

// temporaryUnavailablePage 上游故障时的临时不可用页（503 + noindex，只做短缓存）
func (s *SeoService) temporaryUnavailablePage(canonical, heading, message string) *PageSEO {
	page := s.simplePage("暂时无法加载 · AMLL Hub", message)
	page.Status = 503
	page.Canonical = canonical
	page.Robots = seoRobotsNoindex
	page.transient = true
	page.BodyHTML = `<h1>` + html.EscapeString(heading) + `</h1><p>` + html.EscapeString(message) + `</p>`
	return page
}

// Resolve 解析页面 SEO（带进程内短缓存）。
func (s *SeoService) Resolve(ctx context.Context, rawPath, rawQuery string) *PageSEO {
	p := normalizeSEOPath(rawPath)
	// 只把影响页面内容的查询参数纳入缓存键，避免任意 query 撑爆进程内缓存
	key := p
	switch p {
	case "/creator/gallery/detail", "/creator/lyrics/detail":
		q, _ := url.ParseQuery(rawQuery)
		key += "?id=" + q.Get("id")
	case "/daily":
		q, _ := url.ParseQuery(rawQuery)
		if d := q.Get("date"); d != "" {
			key += "?date=" + d
		}
	}

	now := time.Now()
	s.cacheMu.RLock()
	entry, ok := s.pageCache[key]
	s.cacheMu.RUnlock()
	if ok && entry.expires.After(now) {
		return entry.page
	}

	// 同 key 并发请求合并：只解析一次，其他请求等待同一结果
	s.resolveMu.Lock()
	if s.resolveInFlight == nil {
		s.resolveInFlight = make(map[string]*seoResolveCall)
	}
	if call, ok := s.resolveInFlight[key]; ok {
		s.resolveMu.Unlock()
		select {
		case <-call.done:
			return call.page
		case <-ctx.Done():
			fallback := s.notFoundPage()
			fallback.Canonical = p
			fallback.transient = true
			return fallback
		}
	}
	call := &seoResolveCall{done: make(chan struct{})}
	s.resolveInFlight[key] = call
	s.resolveMu.Unlock()

	page := s.resolveUncached(ctx, p, rawQuery)
	if page == nil {
		page = s.notFoundPage()
	}
	if page.Canonical == "" {
		page.Canonical = p
	}

	ttl := seoPageCacheTTL
	if page.Status == 404 || page.transient {
		ttl = seoTransientCacheTTL
	}
	s.cacheMu.Lock()
	if len(s.pageCache) > 2000 {
		s.pageCache = make(map[string]seoPageCacheEntry)
	}
	s.pageCache[key] = seoPageCacheEntry{page: page, expires: now.Add(ttl)}
	s.cacheMu.Unlock()

	s.resolveMu.Lock()
	call.page = page
	delete(s.resolveInFlight, key)
	close(call.done)
	s.resolveMu.Unlock()
	return page
}

func normalizeSEOPath(raw string) string {
	if raw == "" {
		return "/"
	}
	if !strings.HasPrefix(raw, "/") {
		raw = "/" + raw
	}
	p := raw
	for len(p) > 1 && strings.HasSuffix(p, "/") {
		p = strings.TrimSuffix(p, "/")
	}
	return p
}

func (s *SeoService) resolveUncached(ctx context.Context, p, rawQuery string) *PageSEO {
	switch {
	case p == "/":
		return s.homePage(ctx)
	case p == "/lyrics-search":
		page := s.privatePage("平台歌词搜索 · AMLL Hub")
		page.Description = "搜索网易云、QQ 音乐、酷狗音乐平台歌词"
		page.Canonical = "/lyrics-search"
		page.BodyHTML = `<h1>平台歌词搜索</h1><p>搜索并查看各平台歌词</p>`
		return page
	case p == "/plugin-auth":
		return s.privatePage("插件授权 · AMLL Hub")
	case p == "/ncm":
		return s.toolPage(
			"音乐获取 · AMLL Hub",
			"搜索音乐歌曲 / 获取歌单，查看歌曲信息、歌词并播放或下载音乐文件",
			"音乐获取",
			"搜索音乐歌曲 / 获取歌单，查看歌曲信息与歌词，并播放或下载音乐文件",
			[]seoLink{{"/", "词库歌词搜索"}, {"/ranking", "无歌词排行榜"}, {"/docs", "使用文档"}},
		)
	case p == "/ttml-ready":
		return s.toolPage(
			"AMLL TTML Ready · AMLL Hub",
			"AMLL TTML Ready 词库网易云歌单",
			"AMLL TTML Ready",
			"词库网易云歌单",
			[]seoLink{{"/ncm", "音乐获取"}, {"/", "词库歌词搜索"}, {"/docs", "使用文档"}},
		)
	case p == "/ranking":
		return s.toolPage(
			"排行榜 - 歌词播放排行与无歌词排行 · AMLL Hub",
			"AMLL Hub 排行榜：查看歌词播放日榜、周榜、月榜、总榜，以及按请求次数排序的无歌词排行，发现热门逐词歌词与待补歌词",
			"排行榜",
			"歌词播放排行（日榜 / 周榜 / 月榜 / 总榜，按播放次数排序与无歌词排行",
			[]seoLink{{"/", "词库歌词搜索"}, {"/creator/gallery", "投稿广场"}, {"/docs", "文档"}},
		)
	case p == "/daily":
		return s.dailyPage(ctx)
	case p == "/plugins":
		return s.toolPage(
			"AMLL TTML Tool 插件广场 - 功能插件与主题包 · AMLL Hub",
			"AMLL TTML Tool 插件广场：浏览、下载适用于 AMLL TTML Tool 的功能插件与编辑器主题包，查看版本记录、评分、下载量与使用说明",
			"AMLL TTML Tool 插件广场",
			"浏览并下载适用于 AMLL TTML Tool 的功能插件与编辑器主题包，查看版本记录、评分、下载量与使用说明",
			[]seoLink{{"/docs", "文档"}, {"/", "词库歌词搜索"}},
		)
	case p == "/docs":
		return s.docsIndexPage()
	case p == "/creator/gallery":
		return s.toolPage(
			"投稿广场 - 公开歌词投稿与审核进度 · AMLL Hub",
			"浏览 AMLL Hub 全站公开的歌词投稿，按状态筛选并查看审核进度、歌词预览与评论，登录后可参与评论或投稿",
			"投稿广场",
			"浏览全站公开的歌词投稿，按状态筛选查看审核进度与逐词歌词预览，登录后可评论或投稿",
			[]seoLink{{"/", "词库歌词搜索"}, {"/ranking", "无歌词排行榜"}, {"/docs", "文档"}},
		)
	case p == "/terms":
		return s.toolPage(
			"用户协议 · AMLL Hub",
			"AMLL Hub 用户服务协议：平台服务内容、账号使用规范、歌词投稿与内容规则，以及网站、Android 客户端与 QQ 机器人的使用条款",
			"用户协议",
			"使用 AMLL Hub 网站、Android 客户端与 QQ 机器人前，请阅读并遵守本协议",
			nil,
		)
	case p == "/privacy":
		return s.toolPage(
			"隐私政策 · AMLL Hub",
			"AMLL Hub 隐私政策：说明在使用网站、公开只读接口、Android 客户端与 QQ 机器人时，如何收集、使用、存储和共享个人信息及用户权利",
			"隐私政策",
			"本政策说明在使用 AMLL Hub 网站、公开只读接口、Android 客户端与 QQ 机器人时，个人信息的收集、使用、存储与共享方式",
			nil,
		)
	case p == "/creator/gallery/detail" || p == "/creator/lyrics/detail":
		return s.submissionPage(ctx, rawQuery)
	case strings.HasPrefix(p, "/lyric/"):
		rest := strings.TrimPrefix(p, "/lyric/")
		parts := strings.Split(rest, "/")
		if len(parts) == 1 && parts[0] != "" {
			return s.lyricPage(ctx, parts[0])
		}
		if len(parts) == 2 && parts[0] != "" && parts[1] == "versions" {
			return s.lyricVersionsPage(ctx, parts[0])
		}
		return s.notFoundPage()
	case strings.HasPrefix(p, "/online-lyric/"):
		rest := strings.TrimPrefix(p, "/online-lyric/")
		parts := strings.Split(rest, "/")
		if len(parts) == 2 && parts[0] != "" && parts[1] != "" {
			return s.onlineLyricPage(parts[0], parts[1])
		}
		return s.notFoundPage()
	case strings.HasPrefix(p, "/docs/"):
		slug := strings.TrimPrefix(p, "/docs/")
		if slug == "" || strings.Contains(slug, "/") {
			return s.notFoundPage()
		}
		return s.docDetailPage(ctx, slug)
	case strings.HasPrefix(p, "/plugins/"):
		key := strings.TrimPrefix(p, "/plugins/")
		if key == "" || strings.Contains(key, "/") {
			return s.notFoundPage()
		}
		return s.pluginDetailPage(ctx, key)
	case strings.HasPrefix(p, "/user/"):
		name := strings.TrimPrefix(p, "/user/")
		if name == "" || strings.Contains(name, "/") {
			return s.notFoundPage()
		}
		return s.userPage(ctx, name)
	case strings.HasPrefix(p, "/creator/requests/"):
		rest := strings.TrimPrefix(p, "/creator/requests/")
		parts := strings.Split(rest, "/")
		if len(parts) == 1 && parts[0] != "" {
			return s.requestPage(ctx, parts[0])
		}
		if len(parts) == 2 && parts[1] == "edit" {
			return s.privatePage("创作中心 · AMLL Hub")
		}
		return s.notFoundPage()
	case strings.HasPrefix(p, "/creator/placeholders/"):
		rest := strings.TrimPrefix(p, "/creator/placeholders/")
		parts := strings.Split(rest, "/")
		if len(parts) == 1 && parts[0] != "" {
			return s.placeholderPage(ctx, parts[0])
		}
		if len(parts) == 2 && parts[1] == "edit" {
			return s.privatePage("创作中心 · AMLL Hub")
		}
		return s.notFoundPage()
	}

	if title, ok := privateRouteTitle(p); ok {
		return s.privatePage(title)
	}
	return s.notFoundPage()
}

func privateRouteTitle(p string) (string, bool) {
	switch p {
	case "/creator", "/creator/requests", "/creator/placeholders", "/creator/plugins", "/creator/plugins/detail":
		return "创作中心 · AMLL Hub", true
	case "/review":
		return "审核中心 · AMLL Hub", true
	case "/profile":
		return "个人中心 · AMLL Hub", true
	case "/messages":
		return "消息中心 · AMLL Hub", true
	case "/bind-account":
		return "绑定账号 · AMLL Hub", true
	case "/register":
		return "注册 · AMLL Hub", true
	case "/reset-password":
		return "重置密码 · AMLL Hub", true
	case "/stats":
		return "统计 · AMLL Hub", true
	}
	for _, prefix := range seoPrivatePrefixes {
		if p == prefix || strings.HasPrefix(p, prefix+"/") {
			switch prefix {
			case "/review":
				return "审核中心 · AMLL Hub", true
			case "/profile":
				return "个人中心 · AMLL Hub", true
			case "/messages":
				return "消息中心 · AMLL Hub", true
			case "/bind-account":
				return "绑定账号 · AMLL Hub", true
			case "/register":
				return "注册 · AMLL Hub", true
			case "/reset-password":
				return "重置密码 · AMLL Hub", true
			default:
				return "登录 · AMLL Hub", true
			}
		}
	}
	if strings.HasPrefix(p, "/creator/plugins/") || strings.HasPrefix(p, "/creator/lyrics/editor/") {
		return "创作中心 · AMLL Hub", true
	}
	if seoEditPathPattern.MatchString(p) {
		return "创作中心 · AMLL Hub", true
	}
	return "", false
}

type seoLink struct {
	path  string
	label string
}

func seoLinkListHTML(links []seoLink) string {
	if len(links) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString("<ul>")
	for _, l := range links {
		b.WriteString(`<li><a href="`)
		b.WriteString(html.EscapeString(l.path))
		b.WriteString(`">`)
		b.WriteString(html.EscapeString(l.label))
		b.WriteString("</a></li>")
	}
	b.WriteString("</ul>")
	return b.String()
}

func (s *SeoService) toolPage(title, desc, heading, intro string, links []seoLink) *PageSEO {
	page := s.simplePage(title, desc)
	var b strings.Builder
	b.WriteString("<h1>")
	b.WriteString(html.EscapeString(heading))
	b.WriteString("</h1><p>")
	b.WriteString(html.EscapeString(intro))
	b.WriteString("</p>")
	if linksHTML := seoLinkListHTML(links); linksHTML != "" {
		b.WriteString("<h2>相关页面</h2>")
		b.WriteString(linksHTML)
	}
	page.BodyHTML = b.String()
	return page
}

func (s *SeoService) homePage(ctx context.Context) *PageSEO {
	page := s.simplePage(seoHomeTitle, seoHomeDesc)
	page.JSONLD = []map[string]any{
		{
			"@context":      "https://schema.org",
			"@type":         "WebSite",
			"name":          "AMLL Hub",
			"alternateName": []string{"AMLL TTML 歌词库", "amlldb", "AMLL DB", "AMLL TTML 歌词站"},
			"url":           s.abs("/"),
			"description":   seoHomeDesc,
			"inLanguage":    "zh-CN",
			"publisher":     map[string]any{"@type": "Organization", "name": "AMLL Hub", "url": s.abs("/")},
		},
		{
			"@context":      "https://schema.org",
			"@type":         "Organization",
			"name":          "AMLL Hub",
			"alternateName": []string{"amlldb", "AMLL DB", "AMLL TTML 歌词站"},
			"url":           s.abs("/"),
			"logo":          s.abs(seoDefaultImage),
			"sameAs":        []string{"https://github.com/amll-dev/amll-hub"},
		},
	}

	var b strings.Builder
	b.WriteString("<h1>AMLL Hub — AMLL 逐词歌词库 · TTML 歌词检索与投稿</h1>")
	b.WriteString("<p>Apple Music Like Lyrics 歌词社区 · 搜索、发现、贡献逐词歌词</p>")
	b.WriteString("<p>AMLL Hub 是原 AMLL DB（amlldb）歌词站的重构版。</p>")
	b.WriteString("<h2>站内功能</h2><ul>")
	b.WriteString(`<li><a href="/">词库歌词搜索</a>：按歌名、歌手、专辑、歌词、作者等检索已收录的 TTML 逐词歌词，也可搜索用户与社区内容</li>`)
	b.WriteString(`<li>歌词查看：逐字高亮、背景歌词、翻译与音译显示，支持查看历史版本与下载 TTML 文件</li>`)
	b.WriteString(`<li><a href="/ranking">排行榜</a>：歌词播放日榜 / 周榜 / 月榜 / 总榜，以及未找到歌词的歌曲请求排行</li>`)
	b.WriteString(`<li><a href="/daily">每日推荐</a>：社区成员每日分享的歌曲与推荐语</li>`)
	b.WriteString(`<li><a href="/plugins">插件广场</a>：AMLL TTML Tool 的功能插件与主题包</li>`)
	b.WriteString(`<li><a href="/docs">文档</a>：歌词库格式规范、投稿与审核说明、AMLL Hub API 接口与接入说明</li>`)
	b.WriteString(`<li><a href="/creator/gallery">投稿广场</a>：浏览全站公开的非草稿歌词投稿与审核进度</li>`)
	b.WriteString(`<li><a href="/ncm">音乐获取</a>：解析网易云 / QQ 音乐歌曲与歌单，播放或下载音乐文件</li>`)
	b.WriteString(`<li><a href="/ttml-ready">AMLL TTML Ready</a>：词库网易云歌单</li>`)
	b.WriteString("</ul>")

	if s.latest != nil {
		if items, err := s.latest.List(ctx); err == nil && len(items) > 0 {
			b.WriteString("<h2>最新收录歌词</h2><ul>")
			limit := len(items)
			if limit > 12 {
				limit = 12
			}
			for _, item := range items[:limit] {
				if item.RawLyricFile == "" {
					continue
				}
				href := "/lyric/" + url.PathEscape(item.RawLyricFile)
				b.WriteString(`<li><a href="`)
				b.WriteString(html.EscapeString(href))
				b.WriteString(`">`)
				b.WriteString(html.EscapeString(strings.TrimSpace(item.Title + " - " + item.Artist)))
				b.WriteString("</a></li>")
			}
			b.WriteString("</ul>")
		}
	}
	page.BodyHTML = b.String()
	return page
}

func (s *SeoService) dailyPage(ctx context.Context) *PageSEO {
	page := s.toolPage(
		"每日推荐 - 社区每日歌曲分享 · AMLL Hub",
		"AMLL Hub 每日推荐：由社区投稿分享歌曲与推荐语，支持播放、点赞，并可按日期回看往期推荐",
		"每日推荐",
		"由社区投稿分享一首歌曲与推荐语",
		nil,
	)
	if s.daily == nil {
		return page
	}
	recs, err := s.daily.ListAll(ctx)
	if err != nil {
		logrus.WithError(err).Warn("seo: list daily recommendations failed")
		return page
	}
	if len(recs) == 0 {
		return page
	}
	var b strings.Builder
	b.WriteString("<h1>每日推荐</h1><p>由社区投稿分享一首歌曲与推荐语</p>")
	if today, err := s.daily.GetToday(ctx); err == nil && today != nil {
		date := time.Time(today.Date).Format("2006-01-02")
		b.WriteString("<h2>今日推荐</h2><p><strong>")
		b.WriteString(html.EscapeString(today.SongName + " - " + today.Artist))
		b.WriteString("</strong>（")
		b.WriteString(html.EscapeString(date))
		b.WriteString("）</p>")
		if today.Comment != "" {
			b.WriteString("<p>")
			b.WriteString(html.EscapeString(today.Comment))
			b.WriteString("</p>")
		}
	}
	b.WriteString("<h2>往期推荐</h2><ul>")
	for i, rec := range recs {
		if i >= 30 {
			break
		}
		date := time.Time(rec.Date).Format("2006-01-02")
		b.WriteString(`<li><a href="/daily?date=`)
		b.WriteString(html.EscapeString(date))
		b.WriteString(`">`)
		b.WriteString(html.EscapeString(date + " · " + rec.SongName + " - " + rec.Artist))
		b.WriteString("</a></li>")
	}
	b.WriteString("</ul>")
	page.BodyHTML = b.String()
	return page
}

func (s *SeoService) docsIndexPage() *PageSEO {
	const desc = "AMLL TTML 歌词库与站内功能文档：歌词格式规范、投稿与审核说明，以及 AMLL Hub API 接口与接入说明"
	page := s.simplePage("文档 - 歌词库格式规范、投稿审核与 API 接入 · AMLL Hub", desc)
	page.JSONLD = []map[string]any{
		{
			"@context":    "https://schema.org",
			"@type":       "CollectionPage",
			"name":        "文档",
			"description": desc,
			"url":         s.abs("/docs"),
			"inLanguage":  "zh-CN",
			"isPartOf":    map[string]any{"@type": "WebSite", "name": "AMLL Hub", "url": s.abs("/")},
		},
		s.breadcrumb(
			seoCrumb{name: "AMLL Hub", path: "/"},
			seoCrumb{name: "文档"},
		),
	}
	var b strings.Builder
	b.WriteString("<h1>文档</h1><p>AMLL TTML 歌词库的使用、投稿、审核与格式规范，以及 AMLL Hub API 接口与接入说明</p>")
	if s.docs != nil {
		if items, err := s.docs.ListNav(bgCtx()); err == nil && len(items) > 0 {
			b.WriteString("<ul>")
			for _, item := range items {
				b.WriteString(`<li><a href="/docs/`)
				b.WriteString(html.EscapeString(item.Slug))
				b.WriteString(`">`)
				b.WriteString(html.EscapeString(item.Title))
				b.WriteString("</a></li>")
			}
			b.WriteString("</ul>")
		}
	}
	page.BodyHTML = b.String()
	return page
}

// bgCtx 返回带超时的后台上下文，避免 SEO 预渲染因单个依赖慢查询拖垮页面响应。
func bgCtx() context.Context {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	// 不 cancel：调用方只读一次，交给 GC；超时后 context 自动失效
	_ = cancel
	return ctx
}

func seoTruncateRunes(s string, max int) string {
	s = strings.TrimSpace(s)
	if max <= 0 || utf8.RuneCountInString(s) <= max {
		return s
	}
	r := []rune(s)
	return strings.TrimSpace(string(r[:max])) + "…"
}

func seoClamp(s string, max int) string {
	collapsed := strings.Join(strings.Fields(s), " ")
	return seoTruncateRunes(collapsed, max)
}

func seoMetadataNames(md map[string][]string, key string) []string {
	if md == nil {
		return nil
	}
	return md[key]
}

func joinArtists(artists []string) string {
	if len(artists) == 0 {
		return "未知歌手"
	}
	return strings.Join(artists, " / ")
}

func (s *SeoService) lyricPage(ctx context.Context, filename string) *PageSEO {
	if s.lyrics == nil {
		return s.notFoundPage()
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	resp, err := s.lyrics.ViewLyric(ctx, filename)
	if err != nil {
		if errors.Is(err, ErrLyricNotFound) || errors.Is(err, ErrLyricTooLarge) {
			return s.notFoundPage()
		}
		logrus.WithError(err).Warnf("seo: view lyric %s failed", filename)
		return s.temporaryUnavailablePage("/lyric/"+url.PathEscape(filename), "歌词暂时无法加载", "歌词服务暂时不可用，请稍后重试。")
	}

	titles := seoMetadataNames(resp.Metadata, "musicName")
	songTitle := "未知歌曲"
	if len(titles) > 0 && strings.TrimSpace(titles[0]) != "" {
		songTitle = strings.TrimSpace(titles[0])
	}
	artists := seoMetadataNames(resp.Metadata, "artists")
	artistText := joinArtists(artists)
	albums := seoMetadataNames(resp.Metadata, "album")
	albumText := ""
	if len(albums) > 0 {
		albumText = strings.TrimSpace(albums[0])
	}
	heading := fmt.Sprintf("%s - %s", songTitle, artistText)
	canonicalPath := "/lyric/" + url.PathEscape(filename)

	plainLines := make([]string, 0, len(resp.Lines))
	for _, line := range resp.Lines {
		if line.IsBG {
			continue
		}
		if t := strings.TrimSpace(line.Text); t != "" {
			plainLines = append(plainLines, t)
		}
	}
	excerpt := strings.Join(plainLines, " / ")
	if utf8.RuneCountInString(excerpt) > 90 {
		excerpt = seoTruncateRunes(excerpt, 90)
	}

	albumNote := ""
	if albumText != "" {
		albumNote = "，收录于专辑《" + albumText + "》"
	}
	desc := seoClamp(fmt.Sprintf("%s 的逐词歌词（TTML）%s，收录于 AMLL TTML 歌词库，支持逐字高亮、翻译与音译查看，可下载原始 TTML 文件。", heading, albumNote), 160)
	if excerpt != "" && utf8.RuneCountInString(desc) < 120 {
		desc = seoClamp(desc+"歌词节选："+excerpt, 160)
	}

	page := s.simplePage(fmt.Sprintf("%s 歌词（TTML 逐词歌词） · AMLL Hub", heading), desc)
	page.Canonical = canonicalPath
	page.OGType = "music.song"
	page.JSONLD = []map[string]any{
		{
			"@context":       "https://schema.org",
			"@type":          "MusicComposition",
			"name":           songTitle,
			"byArtist":       map[string]any{"@type": "MusicGroup", "name": artistText},
			"url":            s.abs(canonicalPath),
			"inLanguage":     "zh-CN",
			"encodingFormat": "application/ttml+xml",
		},
		s.breadcrumb(
			seoCrumb{name: "AMLL Hub", path: "/"},
			seoCrumb{name: songTitle + " 歌词"},
		),
	}
	music := page.JSONLD[0]
	if albumText != "" {
		music["inAlbum"] = map[string]any{"@type": "MusicAlbum", "name": albumText}
	}

	var b strings.Builder
	b.WriteString("<h1>")
	b.WriteString(html.EscapeString(fmt.Sprintf("%s 歌词（%s）", songTitle, artistText)))
	b.WriteString("</h1>")
	b.WriteString("<p>")
	b.WriteString(html.EscapeString(fmt.Sprintf("这是 %s 的逐词歌词（TTML 格式）%s，收录于 AMLL TTML 歌词库，支持逐字高亮、背景歌词、翻译与音译查看。", heading, albumNote)))
	b.WriteString("</p>")
	maxLines := len(plainLines)
	if maxLines > 150 {
		maxLines = 150
	}
	if maxLines > 0 {
		b.WriteString("<h2>歌词</h2>")
		for _, line := range plainLines[:maxLines] {
			b.WriteString("<p>")
			b.WriteString(html.EscapeString(line))
			b.WriteString("</p>")
		}
	}
	b.WriteString("<p><a href=\"/lyric/")
	b.WriteString(html.EscapeString(url.PathEscape(filename)))
	b.WriteString("/versions\">查看历史版本</a> · <a href=\"/\">搜索更多词库歌词</a> · <a href=\"/docs\">文档</a></p>")
	page.BodyHTML = b.String()
	return page
}

func (s *SeoService) lyricVersionsPage(ctx context.Context, filename string) *PageSEO {
	if s.lyrics == nil {
		return s.notFoundPage()
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	res, err := s.lyrics.ListVersions(ctx, filename)
	if err != nil {
		if errors.Is(err, ErrLyricNotFound) {
			return s.notFoundPage()
		}
		logrus.WithError(err).Warnf("seo: list lyric versions %s failed", filename)
		return s.temporaryUnavailablePage("/lyric/"+url.PathEscape(filename)+"/versions", "歌词历史版本暂时无法加载", "歌词服务暂时不可用，请稍后重试。")
	}
	songTitle := "未知歌曲"
	if len(res.MusicNames) > 0 && strings.TrimSpace(res.MusicNames[0]) != "" {
		songTitle = strings.TrimSpace(res.MusicNames[0])
	}
	artistText := joinArtists(res.Artists)
	heading := fmt.Sprintf("%s - %s", songTitle, artistText)
	canonicalPath := "/lyric/" + url.PathEscape(filename) + "/versions"

	page := s.simplePage(
		fmt.Sprintf("%s 歌词历史版本（%d 个版本） · AMLL Hub", heading, len(res.Versions)),
		seoClamp(fmt.Sprintf("%s 的歌词历史版本，共 %d 个版本，可查看各版本信息并下载对应版本的 TTML 文件。", heading, len(res.Versions)), 160),
	)
	page.Canonical = canonicalPath
	page.JSONLD = []map[string]any{
		s.breadcrumb(
			seoCrumb{name: "AMLL Hub", path: "/"},
			seoCrumb{name: heading + " 歌词", path: "/lyric/" + url.PathEscape(filename)},
			seoCrumb{name: "历史版本"},
		),
	}

	var b strings.Builder
	b.WriteString("<h1>")
	b.WriteString(html.EscapeString(heading + " 歌词历史版本"))
	b.WriteString("</h1><p>")
	b.WriteString(html.EscapeString(fmt.Sprintf("共 %d 个历史版本，按提交时间倒序显示。", len(res.Versions))))
	b.WriteString("</p><ul>")
	for i, v := range res.Versions {
		if i >= 30 {
			break
		}
		b.WriteString("<li>")
		b.WriteString(html.EscapeString(fmt.Sprintf("版本 %d · %d 行 · %d 字", v.ID, v.LineCount, v.WordCount)))
		b.WriteString("</li>")
	}
	b.WriteString("</ul><p><a href=\"/lyric/")
	b.WriteString(html.EscapeString(url.PathEscape(filename)))
	b.WriteString("\">查看当前歌词</a></p>")
	page.BodyHTML = b.String()
	return page
}

// onlineLyricPage 平台歌词查看保留为站内工具页，输出 noindex，不显示在搜索引擎。
func (s *SeoService) onlineLyricPage(platform, songID string) *PageSEO {
	page := s.privatePage("在线歌词查看 · AMLL Hub")
	page.Description = "站内工具页面：查看平台歌曲歌词。"
	page.Canonical = "/online-lyric/" + url.PathEscape(platform) + "/" + url.PathEscape(songID)
	page.BodyHTML = `<h1>在线歌词查看</h1><p>站内工具页面，查看平台歌曲歌词。</p>`
	return page
}

func (s *SeoService) docDetailPage(ctx context.Context, slug string) *PageSEO {
	if s.docs == nil {
		return s.notFoundPage()
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	doc, _, err := s.docs.GetPublic(ctx, slug, false)
	if err != nil || doc == nil {
		return s.notFoundPage()
	}
	plain := announcementPlainText(doc.Content)
	desc := seoClamp(fmt.Sprintf("%s - AMLL TTML 歌词库文档。%s", doc.Title, plain), 160)
	canonicalPath := "/docs/" + url.PathEscape(doc.Slug)

	page := s.simplePage(doc.Title+" · 文档 · AMLL Hub", desc)
	page.Canonical = canonicalPath
	page.OGType = "article"
	article := map[string]any{
		"@context":     "https://schema.org",
		"@type":        "TechArticle",
		"headline":     doc.Title,
		"description":  desc,
		"url":          s.abs(canonicalPath),
		"dateModified": doc.UpdatedAt.Format(time.RFC3339),
		"inLanguage":   "zh-CN",
		"author":       map[string]any{"@type": "Organization", "name": "AMLL Hub", "url": s.abs("/")},
	}
	if doc.PublishedAt != nil {
		article["datePublished"] = doc.PublishedAt.Format(time.RFC3339)
	}
	page.JSONLD = []map[string]any{
		article,
		s.breadcrumb(
			seoCrumb{name: "AMLL Hub", path: "/"},
			seoCrumb{name: "文档", path: "/docs"},
			seoCrumb{name: doc.Title},
		),
	}

	contentHTML := renderAnnouncementHTML(doc.Content)
	if len(contentHTML) > 120*1024 {
		contentHTML = contentHTML[:120*1024]
	}
	var b strings.Builder
	b.WriteString("<article><h1>")
	b.WriteString(html.EscapeString(doc.Title))
	b.WriteString("</h1>")
	if contentHTML != "" {
		b.WriteString(contentHTML)
	} else if desc != "" {
		b.WriteString("<p>")
		b.WriteString(html.EscapeString(desc))
		b.WriteString("</p>")
	}
	b.WriteString(`<p><a href="/docs">返回文档中心</a></p></article>`)
	page.BodyHTML = b.String()
	return page
}

func (s *SeoService) pluginDetailPage(ctx context.Context, key string) *PageSEO {
	if s.plugins == nil {
		return s.notFoundPage()
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	detail, err := s.plugins.GetPublic(ctx, key, "")
	if err != nil || detail == nil {
		return s.notFoundPage()
	}
	name := strings.TrimSpace(detail.Plugin.Name)
	if name == "" {
		name = detail.Plugin.PluginKey
	}
	plain := announcementPlainText(detail.Version.ReadmeMD)
	if plain == "" {
		plain = announcementPlainText(detail.Plugin.DescriptionMD)
	}
	descSource := detail.Plugin.Summary
	if strings.TrimSpace(descSource) == "" {
		descSource = plain
	}
	if strings.TrimSpace(descSource) == "" {
		descSource = name + " - AMLL TTML Tool 插件"
	}
	desc := seoClamp(descSource, 160)
	canonicalPath := "/plugins/" + url.PathEscape(detail.Plugin.PluginKey)

	page := s.simplePage(name+" · 插件 · AMLL Hub", desc)
	page.Canonical = canonicalPath
	page.OGType = "article"
	app := map[string]any{
		"@context":            "https://schema.org",
		"@type":               "SoftwareApplication",
		"name":                name,
		"description":         desc,
		"url":                 s.abs(canonicalPath),
		"applicationCategory": "DeveloperApplication",
		"operatingSystem":     "Web",
		"softwareVersion":     detail.Version.Version,
	}
	if detail.Plugin.Author != "" {
		app["author"] = map[string]any{"@type": "Person", "name": detail.Plugin.Author}
	}
	if detail.Plugin.License != "" {
		app["license"] = detail.Plugin.License
	}
	if detail.Rating.Count > 0 {
		app["aggregateRating"] = map[string]any{
			"@type":       "AggregateRating",
			"ratingValue": detail.Rating.Score,
			"ratingCount": detail.Rating.Count,
		}
	}
	if detail.TotalDownloads > 0 {
		app["interactionStatistic"] = map[string]any{
			"@type":                "InteractionCounter",
			"interactionType":      "https://schema.org/DownloadAction",
			"userInteractionCount": detail.TotalDownloads,
		}
	}
	page.JSONLD = []map[string]any{
		app,
		s.breadcrumb(
			seoCrumb{name: "AMLL Hub", path: "/"},
			seoCrumb{name: "插件广场", path: "/plugins"},
			seoCrumb{name: name},
		),
	}

	readmeHTML := renderAnnouncementHTML(detail.Version.ReadmeMD)
	if readmeHTML == "" {
		readmeHTML = renderAnnouncementHTML(detail.Plugin.DescriptionMD)
	}
	if len(readmeHTML) > 80*1024 {
		readmeHTML = readmeHTML[:80*1024]
	}
	var b strings.Builder
	b.WriteString("<h1>")
	b.WriteString(html.EscapeString(name))
	b.WriteString("</h1><p>")
	b.WriteString(html.EscapeString(desc))
	b.WriteString("</p><p>版本 ")
	b.WriteString(html.EscapeString(detail.Version.Version))
	if detail.Plugin.Author != "" {
		b.WriteString(" · 作者 ")
		b.WriteString(html.EscapeString(detail.Plugin.Author))
	}
	if detail.TotalDownloads > 0 {
		b.WriteString(fmt.Sprintf(" · 下载 %d 次", detail.TotalDownloads))
	}
	b.WriteString("</p>")
	if readmeHTML != "" {
		b.WriteString(readmeHTML)
	}
	b.WriteString(`<p><a href="/plugins">返回插件广场</a></p>`)
	page.BodyHTML = b.String()
	return page
}

func (s *SeoService) userPage(ctx context.Context, name string) *PageSEO {
	if s.users == nil {
		return s.notFoundPage()
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	profile, err := s.users.GetPublicProfile(ctx, name, "")
	if err != nil {
		if errors.Is(err, ErrUserNotFound) {
			return s.notFoundPage()
		}
		logrus.WithError(err).Warnf("seo: get user profile %s failed", name)
		// 上游（Casdoor）短暂不可用时返回可重试页面，不把真实用户打成 404
		page := s.simplePage(name+" 的个人主页 · AMLL Hub", "查看 AMLL Hub 用户的公开资料、歌词投稿与社区贡献记录。")
		page.Canonical = "/user/" + url.PathEscape(name)
		page.Robots = seoRobotsNoindex
		page.transient = true
		page.BodyHTML = `<h1>` + html.EscapeString(name) + ` 的个人主页</h1><p>暂时无法加载用户资料，请稍后重试。</p>`
		return page
	}
	displayName := strings.TrimSpace(profile.DisplayName)
	if displayName == "" {
		displayName = profile.Name
	}
	heading := displayName
	if profile.DisplayName != "" && profile.DisplayName != profile.Name {
		heading = fmt.Sprintf("%s（@%s）", displayName, profile.Name)
	}
	desc := profile.Bio
	if strings.TrimSpace(desc) == "" {
		desc = fmt.Sprintf("%s 在 AMLL Hub 的公开主页：查看歌词投稿与贡献记录。", heading)
	}
	desc = seoClamp(desc, 160)
	canonicalPath := "/user/" + url.PathEscape(profile.Name)

	page := s.simplePage(heading+" 的个人主页 · AMLL Hub", desc)
	page.Canonical = canonicalPath
	page.OGType = "profile"
	if profile.Avatar != "" {
		page.Image = profile.Avatar
	}
	person := map[string]any{
		"@type":         "Person",
		"name":          displayName,
		"alternateName": profile.Name,
	}
	if profile.Bio != "" {
		person["description"] = profile.Bio
	}
	if profile.Avatar != "" {
		person["image"] = profile.Avatar
	}
	page.JSONLD = []map[string]any{
		{
			"@context":   "https://schema.org",
			"@type":      "ProfilePage",
			"url":        s.abs(canonicalPath),
			"mainEntity": person,
		},
		s.breadcrumb(
			seoCrumb{name: "AMLL Hub", path: "/"},
			seoCrumb{name: displayName, path: canonicalPath},
		),
	}

	var b strings.Builder
	b.WriteString("<h1>")
	b.WriteString(html.EscapeString(heading))
	b.WriteString("</h1><p>")
	b.WriteString(html.EscapeString(desc))
	b.WriteString("</p>")
	if len(profile.Stats) > 0 {
		b.WriteString("<ul>")
		for k, v := range profile.Stats {
			b.WriteString("<li>")
			b.WriteString(html.EscapeString(fmt.Sprintf("%s：%d", k, v)))
			b.WriteString("</li>")
		}
		b.WriteString("</ul>")
	}
	b.WriteString(`<p><a href="/creator/gallery">浏览投稿广场</a> · <a href="/">搜索词库歌词</a></p>`)
	page.BodyHTML = b.String()
	return page
}

func parseIDParam(raw string) (int64, bool) {
	id, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
	if err != nil || id <= 0 {
		return 0, false
	}
	return id, true
}

func (s *SeoService) submissionPage(ctx context.Context, rawQuery string) *PageSEO {
	q, _ := url.ParseQuery(rawQuery)
	id, ok := parseIDParam(q.Get("id"))
	if !ok || s.subs == nil {
		return s.notFoundPage()
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	detail, err := s.subs.GetDetail(ctx, "", id, false)
	if err != nil {
		return s.notFoundPage()
	}
	title := strings.TrimSpace(detail.Title)
	if title == "" {
		title = "未命名投稿"
	}
	artist := strings.TrimSpace(detail.Artist)
	if artist == "" {
		artist = "未知歌手"
	}
	heading := fmt.Sprintf("%s - %s", title, artist)
	notes := strings.TrimSpace(detail.Notes)
	desc := ""
	if notes != "" {
		desc = seoClamp(fmt.Sprintf("%s 歌词投稿：%s", heading, notes), 160)
	} else {
		desc = seoClamp(fmt.Sprintf("%s 的逐词歌词投稿，包含歌词预览与审核进度。", heading), 160)
	}
	canonicalPath := fmt.Sprintf("/creator/gallery/detail?id=%d", detail.ID)

	page := s.simplePage(heading+" 歌词投稿 · AMLL Hub", desc)
	page.Canonical = canonicalPath
	page.OGType = "article"
	robots := seoRobotsIndex
	if detail.Status == model.StatusRejected {
		robots = seoRobotsNoindex
	}
	page.Robots = robots

	authorName := detail.Submitter
	if detail.SubmitterInfo.DisplayName != "" {
		authorName = detail.SubmitterInfo.DisplayName
	}
	work := map[string]any{
		"@context":     "https://schema.org",
		"@type":        "CreativeWork",
		"name":         heading,
		"description":  desc,
		"url":          s.abs(canonicalPath),
		"dateCreated":  detail.CreatedAt.Format(time.RFC3339),
		"dateModified": detail.UpdatedAt.Format(time.RFC3339),
		"inLanguage":   "zh-CN",
		"author":       map[string]any{"@type": "Person", "name": authorName},
	}
	page.JSONLD = []map[string]any{
		work,
		s.breadcrumb(
			seoCrumb{name: "AMLL Hub", path: "/"},
			seoCrumb{name: "投稿广场", path: "/creator/gallery"},
			seoCrumb{name: heading},
		),
	}

	var b strings.Builder
	b.WriteString("<h1>")
	b.WriteString(html.EscapeString(heading + " 歌词投稿"))
	b.WriteString("</h1><p>")
	b.WriteString(html.EscapeString(desc))
	b.WriteString("</p><ul><li>投稿者：")
	b.WriteString(html.EscapeString(authorName))
	b.WriteString("</li>")
	if detail.Album != "" {
		b.WriteString("<li>专辑：")
		b.WriteString(html.EscapeString(detail.Album))
		b.WriteString("</li>")
	}
	b.WriteString("</ul><p><a href=\"/creator/gallery\">浏览更多投稿</a> · ")
	if detail.TargetRawLyricFile != "" {
		b.WriteString(`<a href="/lyric/`)
		b.WriteString(html.EscapeString(url.PathEscape(detail.TargetRawLyricFile)))
		b.WriteString(`">查看对应歌词</a>`)
	} else {
		b.WriteString(`<a href="/">搜索词库歌词</a>`)
	}
	b.WriteString("</p>")
	page.BodyHTML = b.String()
	return page
}

func (s *SeoService) requestPage(ctx context.Context, rawID string) *PageSEO {
	id, ok := parseIDParam(rawID)
	if !ok || s.reqs == nil {
		return s.notFoundPage()
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	item, err := s.reqs.Get(ctx, id, "")
	if err != nil || item.MergedIntoID != nil {
		return s.notFoundPage()
	}
	songTitle := strings.TrimSpace(item.SongName)
	if songTitle == "" {
		songTitle = "未知歌曲"
	}
	artist := strings.TrimSpace(item.Artist)
	if artist == "" {
		artist = "未知歌手"
	}
	heading := fmt.Sprintf("%s - %s", songTitle, artist)
	desc := ""
	if strings.TrimSpace(item.Note) != "" {
		desc = seoClamp(fmt.Sprintf("%s 歌词请愿：%s", heading, item.Note), 160)
	} else {
		desc = seoClamp(fmt.Sprintf("%s 的逐词歌词请愿，已有 %d 人支持，查看请愿进度与评论。", heading, item.SupportCount), 160)
	}
	canonicalPath := fmt.Sprintf("/creator/requests/%d", item.ID)

	page := s.simplePage(heading+" 歌词请愿 · AMLL Hub", desc)
	page.Canonical = canonicalPath
	page.OGType = "article"
	page.JSONLD = []map[string]any{
		{
			"@context":     "https://schema.org",
			"@type":        "CreativeWork",
			"name":         heading + " 歌词请愿",
			"description":  desc,
			"url":          s.abs(canonicalPath),
			"dateCreated":  item.CreatedAt.Format(time.RFC3339),
			"dateModified": item.UpdatedAt.Format(time.RFC3339),
			"inLanguage":   "zh-CN",
		},
		s.breadcrumb(
			seoCrumb{name: "AMLL Hub", path: "/"},
			seoCrumb{name: "歌词请愿", path: "/creator/requests"},
			seoCrumb{name: heading},
		),
	}

	var b strings.Builder
	b.WriteString("<h1>")
	b.WriteString(html.EscapeString(heading + " 歌词请愿"))
	b.WriteString("</h1><p>")
	b.WriteString(html.EscapeString(desc))
	b.WriteString("</p><ul><li>支持人数：")
	b.WriteString(strconv.Itoa(item.SupportCount))
	b.WriteString("</li><li>状态：")
	if item.Status == model.LyricRequestCompleted {
		b.WriteString("已完成")
	} else {
		b.WriteString("进行中")
	}
	b.WriteString("</li></ul><p><a href=\"/ranking\">查看排行榜</a> · <a href=\"/\">搜索词库歌词</a></p>")
	page.BodyHTML = b.String()
	return page
}

func (s *SeoService) placeholderPage(ctx context.Context, rawID string) *PageSEO {
	id, ok := parseIDParam(rawID)
	if !ok || s.holders == nil {
		return s.notFoundPage()
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	view, err := s.holders.Get(ctx, id)
	if err != nil || view == nil {
		return s.notFoundPage()
	}
	title := strings.TrimSpace(view.Title)
	if title == "" {
		title = "歌词制作占位"
	}
	desc := ""
	if strings.TrimSpace(view.Note) != "" {
		desc = seoClamp(fmt.Sprintf("%s：%s", title, view.Note), 160)
	} else {
		desc = seoClamp(fmt.Sprintf("%s - 歌词制作占位清单，共 %d 首歌曲，已完成 %d 首，欢迎一起补充逐词歌词。", title, view.ItemCount, view.DoneCount), 160)
	}
	canonicalPath := fmt.Sprintf("/creator/placeholders/%d", view.ID)

	page := s.simplePage(title+" · 歌词制作占位 · AMLL Hub", desc)
	page.Canonical = canonicalPath
	page.OGType = "article"
	items := make([]map[string]any, 0, min(len(view.Items), 50))
	for i, it := range view.Items {
		if i >= 50 {
			break
		}
		items = append(items, map[string]any{
			"@type":    "ListItem",
			"position": i + 1,
			"name":     fmt.Sprintf("%s - %s", it.SongName, it.Artist),
		})
	}
	page.JSONLD = []map[string]any{
		{
			"@context":        "https://schema.org",
			"@type":           "ItemList",
			"name":            title,
			"description":     desc,
			"url":             s.abs(canonicalPath),
			"numberOfItems":   view.ItemCount,
			"itemListElement": items,
		},
		s.breadcrumb(
			seoCrumb{name: "AMLL Hub", path: "/"},
			seoCrumb{name: title},
		),
	}

	var b strings.Builder
	b.WriteString("<h1>")
	b.WriteString(html.EscapeString(title + " · 歌词制作占位"))
	b.WriteString("</h1><p>")
	b.WriteString(html.EscapeString(desc))
	b.WriteString("</p>")
	if len(view.Items) > 0 {
		b.WriteString("<h2>待制作歌曲</h2><ul>")
		for i, it := range view.Items {
			if i >= 50 {
				break
			}
			b.WriteString("<li>")
			b.WriteString(html.EscapeString(it.SongName + " - " + it.Artist))
			b.WriteString("</li>")
		}
		b.WriteString("</ul>")
	}
	b.WriteString(`<p><a href="/creator/gallery">浏览投稿广场</a> · <a href="/">搜索词库歌词</a></p>`)
	page.BodyHTML = b.String()
	return page
}

// RobotsTxt 生成 robots.txt 内容（Sitemap 地址跟随 SITE_URL）。
func (s *SeoService) RobotsTxt() string {
	var b strings.Builder
	b.WriteString("User-agent: *\nAllow: /\n")
	disallow := []string{
		"/api/", "/v1/", "/review", "/profile", "/messages", "/bind-account",
		"/register", "/reset-password", "/auth/", "/creator/lyrics/editor",
		"/creator/plugins", "/creator/requests/*/edit", "/creator/placeholders/*/edit",
		"/plugin-auth", "/stats",
	}
	for _, p := range disallow {
		b.WriteString("Disallow: ")
		b.WriteString(p)
		b.WriteString("\n")
	}
	b.WriteString("\nSitemap: ")
	b.WriteString(s.abs("/sitemap.xml"))
	b.WriteString("\n")
	return b.String()
}

type seoSitemapURL struct {
	loc        string
	lastmod    string
	changefreq string
	priority   string
}

func seoXMLEscape(s string) string {
	return strings.NewReplacer(
		"&", "&amp;",
		"<", "&lt;",
		">", "&gt;",
		`"`, "&quot;",
		"'", "&apos;",
	).Replace(s)
}

func seoISO(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

// Sitemap 生成 sitemap.xml（进程内缓存 1 小时）。
// 任一数据源查询失败时返回错误且不刷新缓存，避免把残缺结果缓存 1 小时。
func (s *SeoService) Sitemap(ctx context.Context) (string, error) {
	s.sitemapMu.Lock()
	defer s.sitemapMu.Unlock()
	now := time.Now()
	if s.sitemapXML != "" && s.sitemapExpires.After(now) {
		return s.sitemapXML, nil
	}

	urls := make([]seoSitemapURL, 0, 256)
	add := func(path string, lastmod time.Time, freq string, priority string) {
		if len(urls) >= seoSitemapMaxURLs {
			return
		}
		u := seoSitemapURL{
			loc:        s.abs(path),
			lastmod:    seoISO(lastmod),
			changefreq: freq,
			priority:   priority,
		}
		urls = append(urls, u)
	}

	// 静态栏目页
	add("/", now, "daily", "1.0")
	add("/ncm", now, "monthly", "0.8")
	add("/ttml-ready", now, "weekly", "0.8")
	add("/ranking", now, "daily", "0.8")
	add("/daily", now, "daily", "0.7")
	add("/plugins", now, "weekly", "0.8")
	add("/docs", now, "weekly", "0.8")
	add("/creator/gallery", now, "daily", "0.7")
	add("/terms", now, "yearly", "0.2")
	add("/privacy", now, "yearly", "0.2")

	// 文档
	if s.docs != nil {
		items, err := s.docs.ListNav(ctx)
		if err != nil {
			logrus.WithError(err).Warn("seo: sitemap list docs failed")
			return "", fmt.Errorf("sitemap docs: %w", err)
		}
		for _, item := range items {
			add("/docs/"+url.PathEscape(item.Slug), item.UpdatedAt, "weekly", "0.7")
		}
	}

	// 插件（ListPublic 分页上限 50，循环拉取）
	if s.plugins != nil {
		const pageSize = 50
		for page := 1; page <= 40; page++ {
			items, total, err := s.plugins.ListPublic(ctx, repository.PluginListQuery{Page: page, PageSize: pageSize, Sort: "downloads"})
			if err != nil {
				logrus.WithError(err).Warn("seo: sitemap list plugins failed")
				return "", fmt.Errorf("sitemap plugins: %w", err)
			}
			for _, item := range items {
				if item.Plugin.PluginKey == "" {
					continue
				}
				add("/plugins/"+url.PathEscape(item.Plugin.PluginKey), item.Plugin.UpdatedAt, "weekly", "0.6")
			}
			if len(items) == 0 || page*pageSize >= int(total) {
				break
			}
		}
	}

	if s.repo != nil {
		// 歌词详情
		lyricRows, err := s.repo.ListLyricFiles(ctx, seoSitemapMaxLyricURLs)
		if err != nil {
			logrus.WithError(err).Warn("seo: sitemap list lyrics failed")
			return "", fmt.Errorf("sitemap lyrics: %w", err)
		}
		for _, row := range lyricRows {
			if strings.TrimSpace(row.RawLyricFile) == "" {
				continue
			}
			add("/lyric/"+url.PathEscape(row.RawLyricFile), row.UpdatedAt, "weekly", "0.6")
		}
		// 投稿详情
		submissionRows, err := s.repo.ListSubmissionIDs(ctx, seoSitemapMaxSubmissionURLs)
		if err != nil {
			logrus.WithError(err).Warn("seo: sitemap list submissions failed")
			return "", fmt.Errorf("sitemap submissions: %w", err)
		}
		for _, row := range submissionRows {
			add(fmt.Sprintf("/creator/gallery/detail?id=%d", row.ID), row.UpdatedAt, "weekly", "0.5")
		}
		// 歌词请愿
		requestRows, err := s.repo.ListRequestIDs(ctx, seoSitemapMaxRequestURLs)
		if err != nil {
			logrus.WithError(err).Warn("seo: sitemap list requests failed")
			return "", fmt.Errorf("sitemap requests: %w", err)
		}
		for _, row := range requestRows {
			add(fmt.Sprintf("/creator/requests/%d", row.ID), row.UpdatedAt, "weekly", "0.5")
		}
		// 歌词制作占位
		placeholderRows, err := s.repo.ListPlaceholderIDs(ctx, seoSitemapMaxPlaceholderURLs)
		if err != nil {
			logrus.WithError(err).Warn("seo: sitemap list placeholders failed")
			return "", fmt.Errorf("sitemap placeholders: %w", err)
		}
		for _, row := range placeholderRows {
			add(fmt.Sprintf("/creator/placeholders/%d", row.ID), row.UpdatedAt, "weekly", "0.5")
		}
	}

	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>`)
	b.WriteString("\n")
	b.WriteString(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`)
	b.WriteString("\n")
	for _, u := range urls {
		b.WriteString("  <url>\n    <loc>")
		b.WriteString(seoXMLEscape(u.loc))
		b.WriteString("</loc>\n")
		if u.lastmod != "" {
			b.WriteString("    <lastmod>")
			b.WriteString(seoXMLEscape(u.lastmod))
			b.WriteString("</lastmod>\n")
		}
		if u.changefreq != "" {
			b.WriteString("    <changefreq>")
			b.WriteString(u.changefreq)
			b.WriteString("</changefreq>\n")
		}
		if u.priority != "" {
			b.WriteString("    <priority>")
			b.WriteString(u.priority)
			b.WriteString("</priority>\n")
		}
		b.WriteString("  </url>\n")
	}
	b.WriteString("</urlset>\n")

	s.sitemapXML = b.String()
	s.sitemapExpires = now.Add(seoSitemapCacheTTL)
	return s.sitemapXML, nil
}
