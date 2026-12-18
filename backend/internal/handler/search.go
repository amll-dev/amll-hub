package handler

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/service"
	"github.com/gin-gonic/gin"
	logrus "github.com/sirupsen/logrus"
)

// SearchHandler 搜索 handler
type SearchHandler struct {
	svc *service.SearchService
	// users 仅用于统计「用户」Tab 的命中数
	users *service.UserSearchService
	// community 投稿 / 歌词占位 / 歌词请愿的统一搜索
	community *service.CommunitySearchService
}

func NewSearchHandler(
	svc *service.SearchService,
	users *service.UserSearchService,
	community *service.CommunitySearchService,
) *SearchHandler {
	return &SearchHandler{svc: svc, users: users, community: community}
}

// Search GET /api/v1/search?q=&field=&limit=&offset=&all=
func (h *SearchHandler) Search(c *gin.Context) {
	q := strings.TrimSpace(c.Query("q"))
	field := strings.TrimSpace(c.DefaultQuery("field", "all"))
	limit := pkg.Clamp(pkg.ParseInt(c.Query("limit"), 20), 1, 100)
	offset := pkg.Clamp(pkg.ParseInt(c.Query("offset"), 0), 0, 10000)
	// all=true 时返回全部命中；上限与 MeiliSearch MaxTotalHits 对齐（方案 §8）
	if c.Query("all") == "true" {
		limit = 10000
	}

	// 校验 field
	switch field {
	case "all", "song", "artist", "album", "id", "lyric", "author", "community":
	default:
		pkg.BadRequest(c, "field 参数非法")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	// 社区内容（投稿 / 歌词占位 / 歌词请愿）走数据库，与歌词索引分开
	if field == "community" {
		hits, total, err := h.community.Search(ctx, q, limit, offset)
		if err != nil {
			logrus.WithError(err).Error("community search failed")
			pkg.InternalError(c, "搜索失败")
			return
		}
		pkg.OK(c, service.SearchResult{
			Hits:          []service.SearchHitResult{},
			CommunityHits: hits,
			TotalHits:     total,
			Limit:         limit,
			Offset:        offset,
		})
		return
	}

	result, err := h.svc.Search(ctx, service.SearchRequest{
		Query:  q,
		Field:  field,
		Limit:  limit,
		Offset: offset,
		// 歌词搜索允许命中旧版本：某句词可能只存在于被修改前的版本里，
		// 此时不按 isGroupHead 去重（见分组重构方案 §7.6 / §12.1）
		IncludeHistory: field == "lyric",
	})
	if err != nil {
		if errors.Is(err, service.ErrUpstreamUnavailable) {
			writeUpstreamErr(c, err, "搜索服务暂不可用")
			return
		}
		logrus.WithError(err).Error("search failed")
		pkg.InternalError(c, "搜索失败")
		return
	}

	pkg.OK(c, result)
}

// legacySearchLimit 旧站搜索一次返回整份列表用于前端分页；这里设上限避免大响应
const legacySearchLimit = 200

// legacySearchItem 旧歌词站 /api/search-lyrics 的单条结果结构
type legacySearchItem struct {
	Platform     string             `json:"platform"`
	ID           string             `json:"id"`
	Title        string             `json:"title"`
	Titles       []string           `json:"titles"`
	Artist       string             `json:"artist"`
	Artists      []string           `json:"artists"`
	Album        []string           `json:"album"`
	Albums       []string           `json:"albums"`
	AuthorIDs    []string           `json:"authorIds"`
	AuthorNames  []string           `json:"authorNames"`
	NCMIDs       []string           `json:"ncmIds"`
	QQIDs        []string           `json:"qqIds"`
	AMIDs        []string           `json:"amIds"`
	SpotifyIDs   []string           `json:"spotifyIds"`
	File         string             `json:"file"`
	Score        int                `json:"score"`
	LyricMatches []legacyLyricMatch `json:"lyricMatches"`
}

// legacyLyricMatch 旧站歌词正文命中的时间点与片段
type legacyLyricMatch struct {
	Begin           int    `json:"begin"`
	HighlightedText string `json:"highlightedText"`
}

func legacySearchStrings(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}

func legacySearchFirst(values []string) string {
	if len(values) == 0 {
		return ""
	}
	return values[0]
}

// SearchLyricsLegacy POST /api/v1/search-lyrics
// 兼容旧歌词站 `POST /api/search-lyrics`（body: {query,type}，响应为旧版数组），
// 供旧站经 307 重定向到 Hub。
func (h *SearchHandler) SearchLyricsLegacy(c *gin.Context) {
	var req struct {
		Query *string `json:"query"`
		Type  string  `json:"type"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.Query == nil {
		pkg.BadRequest(c, "查询参数无效")
		return
	}
	query := strings.TrimSpace(*req.Query)
	if query == "" {
		c.JSON(http.StatusOK, []legacySearchItem{})
		return
	}

	// 旧站 type → Hub search field
	field := ""
	switch strings.TrimSpace(req.Type) {
	case "", "all":
		field = "all"
	case "title":
		field = "song"
	case "artist":
		field = "artist"
	case "album":
		field = "album"
	case "id":
		field = "id"
	case "lyric":
		field = "lyric"
	default:
		c.JSON(http.StatusOK, []legacySearchItem{})
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	result, err := h.svc.Search(ctx, service.SearchRequest{
		Query:          query,
		Field:          field,
		Limit:          legacySearchLimit,
		IncludeHistory: field == "lyric",
	})
	if err != nil {
		if errors.Is(err, service.ErrUpstreamUnavailable) {
			writeUpstreamErr(c, err, "搜索服务暂不可用")
			return
		}
		logrus.WithError(err).Error("legacy search failed")
		pkg.InternalError(c, "搜索失败")
		return
	}

	items := make([]legacySearchItem, 0, len(result.Hits))
	for _, hit := range result.Hits {
		titles := legacySearchStrings(hit.MusicNames)
		artists := legacySearchStrings(hit.Artists)
		albums := legacySearchStrings(hit.Albums)
		authorIDs := []string{}
		if hit.TtmlAuthorGithub != "" {
			authorIDs = append(authorIDs, hit.TtmlAuthorGithub)
		}
		authorNames := []string{}
		if hit.TtmlAuthorGithubLogin != "" {
			authorNames = append(authorNames, hit.TtmlAuthorGithubLogin)
		}
		id := hit.ID
		if id == "" {
			id = hit.RawLyricFile
		}
		items = append(items, legacySearchItem{
			Platform:     "raw-lyrics",
			ID:           id,
			Title:        legacySearchFirst(titles),
			Titles:       titles,
			Artist:       legacySearchFirst(artists),
			Artists:      artists,
			Album:        albums,
			Albums:       albums,
			AuthorIDs:    authorIDs,
			AuthorNames:  authorNames,
			NCMIDs:       legacySearchStrings(hit.PlatformIds["ncm"]),
			QQIDs:        legacySearchStrings(hit.PlatformIds["qq"]),
			AMIDs:        legacySearchStrings(hit.PlatformIds["apple"]),
			SpotifyIDs:   legacySearchStrings(hit.PlatformIds["spotify"]),
			File:         hit.RawLyricFile,
			LyricMatches: []legacyLyricMatch{},
		})
	}
	c.JSON(http.StatusOK, items)
}

// Counts GET /api/v1/search/counts?q=
// 返回搜索结果页各 Tab 的命中数。
func (h *SearchHandler) Counts(c *gin.Context) {
	q := strings.TrimSpace(c.Query("q"))
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	totals := map[string]int64{
		"all": 0, "song": 0, "artist": 0, "album": 0,
		"lyric": 0, "id": 0, "author": 0, "user": 0, "community": 0,
	}
	userMore := false

	if q != "" {
		t, err := h.svc.CountByFields(ctx, q)
		if err != nil {
			if errors.Is(err, service.ErrUpstreamUnavailable) {
				writeUpstreamErr(c, err, "搜索服务暂不可用")
				return
			}
			logrus.WithError(err).Error("search counts failed")
			pkg.InternalError(c, "统计搜索数量失败")
			return
		}
		for k, v := range t {
			totals[k] = v
		}

		// 社区内容命中数（投稿 / 占位 / 请愿）
		if n, err := h.community.Count(ctx, q); err == nil {
			totals["community"] = n
		} else {
			logrus.WithError(err).Warn("count community search failed")
		}

		// 用户数来自 Casdoor
		if n, more, err := h.users.Count(ctx, q, 20); err == nil {
			totals["user"] = int64(n)
			userMore = more
		} else {
			logrus.WithError(err).Warn("count users for search tabs failed")
		}
	}

	pkg.OK(c, gin.H{
		"totals":   totals,
		"userMore": userMore,
	})
}
