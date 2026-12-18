package router

import (
	"net/http"
	"regexp"
	"strings"

	"github.com/gin-gonic/gin"
)

// 公开只读接口的跨域白名单（均为文档中标注「公开」的接口）。
// 只有这些路径 + 方法允许任意 Origin 读取响应；其余 /api/* 继续走 CORS_ALLOWED_ORIGINS。

var (
	publicSubmissionDetailRe = regexp.MustCompile(
		`^/api/v1/submissions/[0-9]+(?:/ttml|/versions(?:/[0-9]+/ttml)?|/comments|/petitions|/placeholders)?$`,
	)
	publicLyricRequestRe = regexp.MustCompile(
		`^/api/v1/lyric-requests(?:/hot|/[0-9]+(?:/comments)?)?$`,
	)
	publicLyricPlaceholderRe = regexp.MustCompile(
		`^/api/v1/lyric-placeholders(?:/[0-9]+(?:/comments)?)?$`,
	)
	publicUserRe = regexp.MustCompile(
		`^/api/v1/users/([^/]+)(?:/(?:submissions|feed|github-lyrics|highlights|activity))?$`,
	)
	publicStorePluginRe = regexp.MustCompile(
		`^/api/v1/store/plugins/[^/]+(?:/(?:icon|comments))?$`,
	)
	publicDocDetailRe = regexp.MustCompile(`^/api/v1/docs/[^/]+$`)
)

// isPublicHubCORSRequest 判断是否属于文档公开的业务只读接口。
// 预检请求（OPTIONS）按 Access-Control-Request-Method 判断目标方法，
// 避免第三方借 OPTIONS 探测或放行受保护写接口。
func isPublicHubCORSRequest(c *gin.Context) bool {
	method := c.Request.Method
	if method == http.MethodOptions {
		method = strings.ToUpper(strings.TrimSpace(c.GetHeader("Access-Control-Request-Method")))
		if method == "" {
			method = http.MethodGet
		}
	}
	return isPublicHubEndpoint(method, c.Request.URL.Path)
}

func isPublicHubEndpoint(method, path string) bool {
	switch method {
	case http.MethodGet, http.MethodHead:
		return isPublicHubReadPath(path)
	case http.MethodPost:
		// 文档中公开的只读型 POST（批量查询 / TTML 解析 / 旧站搜索 / 搜索 IP 匹配）
		switch path {
		case "/api/v1/search-lyrics",
			"/api/v1/songs/batch",
			"/api/v1/lyrics/parse",
			"/api/v1/search-ip/match":
			return true
		}
		return false
	default:
		return false
	}
}

func isPublicHubReadPath(path string) bool {
	switch path {
	case "/health",
		"/api/v1/search",
		"/api/v1/search/counts",
		"/api/v1/stats",
		"/api/v1/latest-songs",
		"/api/v1/sync/status",
		"/api/v1/not-found-ranking",
		"/api/v1/not-found-stats",
		"/api/v1/pure-music-whitelist",
		"/api/v1/cloud-music-whitelist",
		"/api/v1/submissions",
		"/api/v1/lyric-requests",
		"/api/v1/lyric-requests/hot",
		"/api/v1/lyric-placeholders",
		"/api/v1/daily-recommendations",
		"/api/v1/daily-recommendations/today",
		"/api/v1/users/search",
		"/api/v1/users/roles",
		"/api/v1/reviewer-recruitment/active",
		"/api/v1/store/catalog.json",
		"/api/v1/store/plugins",
		"/api/v1/store/stats",
		"/api/v1/docs",
		"/api/v1/docs/nav":
		return true
	}

	// 前缀类公开资源（歌词文件 / 索引 / 上传文件流 / 公开文档与商店资源 / 封面图）
	for _, prefix := range []string{
		"/api/v1/lyrics/",
		"/api/v1/lyric-plays/",
		"/api/v1/index/",
		"/api/v1/uploads/file/",
		"/api/v1/daily-recommendations/image/",
		"/api/v1/store/artifacts/",
		"/api/v1/search-ip/image/",
	} {
		if strings.HasPrefix(path, prefix) {
			return true
		}
	}

	switch {
	case publicSubmissionDetailRe.MatchString(path):
		return true
	case publicLyricRequestRe.MatchString(path):
		return true
	case publicLyricPlaceholderRe.MatchString(path):
		return true
	case strings.HasPrefix(path, "/api/v1/daily-recommendations/date/"):
		return true
	case publicUserRe.MatchString(path):
		name := publicUserRe.FindStringSubmatch(path)[1]
		// /users/me/* 是个人资料 / 偏好 / 活动等私有接口
		return name != "me"
	case publicStorePluginRe.MatchString(path):
		return true
	case publicDocDetailRe.MatchString(path):
		return true
	}
	return false
}
