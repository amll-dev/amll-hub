package handler

import (
	"context"
	"encoding/json"
	"errors"
	"html"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/config"
	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/service"
	"github.com/gin-gonic/gin"
	logrus "github.com/sirupsen/logrus"
)

var (
	seoTitleTagRe  = regexp.MustCompile(`(?is)<title>.*?</title>\s*`)
	seoMetaTagRe   = regexp.MustCompile(`(?is)<meta\s+[^>]*(?:name|property)\s*=\s*["'](?:description|robots|keywords|og:[a-z:_-]+|twitter:[a-z:_-]+)["'][^>]*>\s*`)
	seoCanonicalRe = regexp.MustCompile(`(?is)<link\s+[^>]*rel\s*=\s*["']canonical["'][^>]*>\s*`)
	seoRootOpenRe  = regexp.MustCompile(`(?is)<div\s+id="root"\s*>`)

	seoStaticExts = map[string]bool{
		".js": true, ".mjs": true, ".css": true, ".map": true, ".json": true,
		".png": true, ".jpg": true, ".jpeg": true, ".gif": true, ".webp": true,
		".svg": true, ".ico": true, ".avif": true, ".woff": true, ".woff2": true,
		".ttf": true, ".eot": true, ".wasm": true, ".mp3": true, ".mp4": true,
		".webm": true, ".zip": true, ".txt": true, ".xml": true,
	}
)

// SEOHandler 负责 /sitemap.xml、/robots.txt 与 SPA 页面 HTML 的服务端注入。
type SEOHandler struct {
	cfg config.SEOConfig
	svc *service.SeoService

	templateMu   sync.RWMutex
	template     string
	templateMod  time.Time
	templatePath string
	// warnNoDistOnce 只告警一次模板读取失败，避免并发 NoRoute 下裸读写 data race
	warnNoDistOnce sync.Once
}

// NewSEOHandler 创建 SEOHandler。
func NewSEOHandler(cfg *config.Config, svc *service.SeoService) *SEOHandler {
	h := &SEOHandler{cfg: cfg.SEO, svc: svc}
	if cfg.SEO.StaticDir != "" {
		h.templatePath = filepath.Join(cfg.SEO.StaticDir, "index.html")
		if cfg.SEO.Enabled {
			if _, err := os.Stat(h.templatePath); err != nil {
				logrus.WithError(err).Warnf("seo: %s not readable, page HTML injection will fall back to minimal HTML", h.templatePath)
			}
		}
	}
	return h
}

// Sitemap GET /sitemap.xml
func (h *SEOHandler) Sitemap(c *gin.Context) {
	if h == nil || h.svc == nil || !h.cfg.Enabled {
		pkg.Fail(c, http.StatusNotFound, http.StatusNotFound, "not found")
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
	defer cancel()
	xmlBody, err := h.svc.Sitemap(ctx)
	if err != nil {
		c.Header("Cache-Control", "no-store")
		pkg.Fail(c, http.StatusServiceUnavailable, http.StatusServiceUnavailable, "sitemap 暂时不可用，请稍后重试")
		return
	}
	c.Header("Cache-Control", "public, max-age=3600")
	c.Data(http.StatusOK, "application/xml; charset=utf-8", []byte(xmlBody))
}

// Robots GET /robots.txt
func (h *SEOHandler) Robots(c *gin.Context) {
	if h == nil || h.svc == nil || !h.cfg.Enabled {
		pkg.Fail(c, http.StatusNotFound, http.StatusNotFound, "not found")
		return
	}
	c.Header("Cache-Control", "public, max-age=3600")
	c.Data(http.StatusOK, "text/plain; charset=utf-8", []byte(h.svc.RobotsTxt()))
}

// IndexNowKey 返回配置的 IndexNow 密钥（为空表示未启用）。
func (h *SEOHandler) IndexNowKey() string {
	if h == nil {
		return ""
	}
	return strings.TrimSpace(h.cfg.IndexNowKey)
}

// IndexNowKeyFile GET /<key>.txt：IndexNow 协议要求站点在根目录提供密钥文件。
func (h *SEOHandler) IndexNowKeyFile(c *gin.Context) {
	if h == nil || !h.cfg.Enabled || h.cfg.IndexNowKey == "" {
		pkg.Fail(c, http.StatusNotFound, http.StatusNotFound, "not found")
		return
	}
	c.Header("Cache-Control", "public, max-age=3600")
	c.Data(http.StatusOK, "text/plain; charset=utf-8", []byte(h.cfg.IndexNowKey))
}

// Render NoRoute 兜底：非 API / 静态资源请求返回注入 SEO 信息与预渲染正文的 index.html。
func (h *SEOHandler) Render(c *gin.Context) {
	if h == nil || h.svc == nil || !h.cfg.Enabled {
		pkg.Fail(c, http.StatusNotFound, http.StatusNotFound, "not found")
		return
	}
	if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead {
		pkg.Fail(c, http.StatusNotFound, http.StatusNotFound, "not found")
		return
	}
	reqPath := c.Request.URL.Path
	if isBackendPath(reqPath) || isStaticAssetPath(reqPath) {
		pkg.Fail(c, http.StatusNotFound, http.StatusNotFound, "not found")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	page := h.svc.Resolve(ctx, reqPath, c.Request.URL.RawQuery)

	tpl, err := h.loadTemplate()
	if err != nil {
		h.warnNoDistOnce.Do(func() {
			logrus.WithError(err).Warnf("seo: load frontend index.html failed (SEO_STATIC_DIR=%s)", h.cfg.StaticDir)
		})
		body := h.renderStandalone(page)
		h.writeHTML(c, page, body)
		return
	}
	h.writeHTML(c, page, h.inject(tpl, page))
}

func (h *SEOHandler) writeHTML(c *gin.Context, page *service.PageSEO, body string) {
	status := page.Status
	if status == 0 {
		status = http.StatusOK
	}
	if status == http.StatusOK {
		c.Header("Cache-Control", "public, max-age=300")
	} else {
		c.Header("Cache-Control", "no-store")
	}
	c.Data(status, "text/html; charset=utf-8", []byte(body))
}

func isBackendPath(p string) bool {
	return p == "/health" ||
		p == "/api" || strings.HasPrefix(p, "/api/") ||
		p == "/v1" || strings.HasPrefix(p, "/v1/") ||
		p == "/ws" || strings.HasPrefix(p, "/ws/")
}

func isStaticAssetPath(p string) bool {
	if strings.HasPrefix(p, "/lyric/") || strings.HasPrefix(p, "/online-lyric/") {
		return false
	}
	ext := strings.ToLower(path.Ext(p))
	if ext == "" {
		return false
	}
	return seoStaticExts[ext]
}

func (h *SEOHandler) loadTemplate() (string, error) {
	if h.templatePath == "" {
		return "", errors.New("SEO_STATIC_DIR is empty")
	}
	info, err := os.Stat(h.templatePath)
	if err != nil {
		return "", err
	}
	h.templateMu.RLock()
	if h.template != "" && h.templateMod.Equal(info.ModTime()) {
		tpl := h.template
		h.templateMu.RUnlock()
		return tpl, nil
	}
	h.templateMu.RUnlock()

	data, err := os.ReadFile(h.templatePath)
	if err != nil {
		return "", err
	}
	cleaned := cleanIndexTemplate(string(data))

	h.templateMu.Lock()
	h.template = cleaned
	h.templateMod = info.ModTime()
	h.templateMu.Unlock()
	return cleaned, nil
}

// cleanIndexTemplate 移除 index.html 里写死的标题与 meta，交由注入逻辑统一输出，避免重复标签。
func cleanIndexTemplate(tpl string) string {
	tpl = seoTitleTagRe.ReplaceAllString(tpl, "")
	tpl = seoMetaTagRe.ReplaceAllString(tpl, "")
	tpl = seoCanonicalRe.ReplaceAllString(tpl, "")
	return tpl
}

func seoAbsolute(siteURL, p string) string {
	if strings.HasPrefix(p, "http://") || strings.HasPrefix(p, "https://") {
		return p
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return siteURL + p
}

func seoJSONForScript(v any) string {
	raw, err := json.Marshal(v)
	if err != nil {
		return ""
	}
	// 防止 </script> 截断与 JS 行分隔符问题
	s := strings.ReplaceAll(string(raw), "</", "<\\/")
	s = strings.ReplaceAll(s, "\u2028", "\\u2028")
	s = strings.ReplaceAll(s, "\u2029", "\\u2029")
	return s
}

func (h *SEOHandler) verificationTags() string {
	var b strings.Builder
	add := func(name, content string) {
		if content == "" {
			return
		}
		b.WriteString(`<meta name="`)
		b.WriteString(name)
		b.WriteString(`" content="`)
		b.WriteString(html.EscapeString(content))
		b.WriteString(`" />`)
		b.WriteString("\n    ")
	}
	add("google-site-verification", h.cfg.GoogleVerification)
	add("msvalidate.01", h.cfg.BingVerification)
	add("baidu-site-verification", h.cfg.BaiduVerification)
	return b.String()
}

func (h *SEOHandler) buildHeadTags(page *service.PageSEO) string {
	siteURL := h.svc.SiteURL()
	title := page.Title
	if title == "" {
		title = "AMLL Hub"
	}
	description := page.Description
	robots := page.Robots
	if robots == "" {
		robots = "index,follow"
	}
	ogType := page.OGType
	if ogType == "" {
		ogType = "website"
	}
	canonicalPath := page.Canonical
	if canonicalPath == "" {
		canonicalPath = "/"
	}
	canonical := seoAbsolute(siteURL, canonicalPath)
	image := page.Image
	if image == "" {
		image = "/logo.png"
	}
	image = seoAbsolute(siteURL, image)

	var b strings.Builder
	b.WriteString("<title>")
	b.WriteString(html.EscapeString(title))
	b.WriteString("</title>\n    ")
	b.WriteString(`<meta name="description" content="`)
	b.WriteString(html.EscapeString(description))
	b.WriteString("\" />\n    ")
	b.WriteString(`<meta name="keywords" content="amlldb,AMLL DB,AMLL TTML DB,AMLL Hub,AMLL TTML 歌词站,Apple Music Like Lyrics,TTML 歌词,逐词歌词,歌词库" />` + "\n    ")
	b.WriteString(`<meta name="robots" content="`)
	b.WriteString(html.EscapeString(robots))
	b.WriteString("\" />\n    ")
	b.WriteString(`<link rel="canonical" href="`)
	b.WriteString(html.EscapeString(canonical))
	b.WriteString("\" />\n    ")
	b.WriteString(`<meta property="og:type" content="`)
	b.WriteString(html.EscapeString(ogType))
	b.WriteString("\" />\n    ")
	b.WriteString(`<meta property="og:site_name" content="AMLL Hub" />` + "\n    ")
	b.WriteString(`<meta property="og:locale" content="zh_CN" />` + "\n    ")
	b.WriteString(`<meta property="og:title" content="`)
	b.WriteString(html.EscapeString(title))
	b.WriteString("\" />\n    ")
	b.WriteString(`<meta property="og:description" content="`)
	b.WriteString(html.EscapeString(description))
	b.WriteString("\" />\n    ")
	b.WriteString(`<meta property="og:url" content="`)
	b.WriteString(html.EscapeString(canonical))
	b.WriteString("\" />\n    ")
	b.WriteString(`<meta property="og:image" content="`)
	b.WriteString(html.EscapeString(image))
	b.WriteString("\" />\n    ")
	b.WriteString(`<meta name="twitter:card" content="summary" />` + "\n    ")
	b.WriteString(`<meta name="twitter:title" content="`)
	b.WriteString(html.EscapeString(title))
	b.WriteString("\" />\n    ")
	b.WriteString(`<meta name="twitter:description" content="`)
	b.WriteString(html.EscapeString(description))
	b.WriteString("\" />\n    ")
	b.WriteString(`<meta name="twitter:image" content="`)
	b.WriteString(html.EscapeString(image))
	b.WriteString("\" />\n    ")
	if v := h.verificationTags(); v != "" {
		b.WriteString(v)
	}
	for _, item := range page.JSONLD {
		raw := seoJSONForScript(item)
		if raw == "" {
			continue
		}
		b.WriteString(`<script type="application/ld+json">`)
		b.WriteString(raw)
		b.WriteString("</script>\n    ")
	}
	return b.String()
}

// inject 把 SEO head 与预渲染正文注入 index.html。
func (h *SEOHandler) inject(tpl string, page *service.PageSEO) string {
	head := h.buildHeadTags(page) + "</head>"
	out := tpl
	if idx := strings.Index(strings.ToLower(out), "</head>"); idx >= 0 {
		out = out[:idx] + head + out[idx+len("</head>"):]
	} else {
		out = head + out
	}
	if body := strings.TrimSpace(page.BodyHTML); body != "" {
		if loc := seoRootOpenRe.FindStringIndex(out); loc != nil {
			prerender := `<div class="seo-prerender">` + body + "</div>"
			out = out[:loc[1]] + prerender + out[loc[1]:]
		}
	}
	return out
}

// renderStandalone 在 dist/index.html 缺失时输出最小可用页面，保证爬虫仍能拿到 meta 与正文。
func (h *SEOHandler) renderStandalone(page *service.PageSEO) string {
	head := h.buildHeadTags(page)
	var b strings.Builder
	b.WriteString("<!doctype html>\n<html lang=\"zh-CN\">\n<head>\n<meta charset=\"UTF-8\" />\n")
	b.WriteString(`<meta name="viewport" content="width=device-width, initial-scale=1.0" />` + "\n")
	b.WriteString(head)
	b.WriteString("</head>\n<body>\n<div id=\"root\">")
	if strings.TrimSpace(page.BodyHTML) != "" {
		b.WriteString(`<div class="seo-prerender">`)
		b.WriteString(page.BodyHTML)
		b.WriteString("</div>")
	}
	b.WriteString("</div>\n</body>\n</html>\n")
	return b.String()
}
