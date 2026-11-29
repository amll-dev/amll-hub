package handler

import (
	"context"
	"errors"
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
