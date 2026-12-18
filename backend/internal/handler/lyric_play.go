package handler

import (
	"context"
	"strconv"
	"strings"

	"github.com/amll-dev/amll-hub/backend/internal/middleware"
	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/service"
	"github.com/gin-gonic/gin"
	logrus "github.com/sirupsen/logrus"
)

const (
	lyricPlayCountsMaxFiles   = 100
	lyricPlayCountsMaxFileLen = 255
)

// LyricPlayHandler 歌词播放量与排行榜公开接口
type LyricPlayHandler struct {
	svc *service.LyricPlayService
}

func NewLyricPlayHandler(svc *service.LyricPlayService) *LyricPlayHandler {
	return &LyricPlayHandler{svc: svc}
}

// Ranking GET /api/v1/lyric-plays/ranking
// 查询歌词播放排行榜（period=day|week|month|total，默认 week；前 100 名分页）
func (h *LyricPlayHandler) Ranking(c *gin.Context) {
	period := strings.ToLower(strings.TrimSpace(c.DefaultQuery("period", "week")))
	switch period {
	case "day", "week", "month", "total":
	default:
		pkg.BadRequest(c, "period 仅支持 day / week / month / total")
		return
	}

	page := 1
	if raw := strings.TrimSpace(c.Query("page")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 {
			pkg.BadRequest(c, "page 必须为正整数")
			return
		}
		page = v
	}
	pageSize := 20
	if raw := strings.TrimSpace(c.Query("pageSize")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 || v > 100 {
			pkg.BadRequest(c, "pageSize 必须为 1-100 的整数")
			return
		}
		pageSize = v
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	result, err := h.svc.GetRanking(ctx, period, page, pageSize)
	if err != nil {
		logrus.WithError(err).Error("get lyric play ranking failed")
		pkg.InternalError(c, "查询歌词播放排行榜失败")
		return
	}
	pkg.OK(c, result)
}

// Counts GET /api/v1/lyric-plays/counts?files=a.ttml,b.ttml
// 批量查询歌词文件的总播放量（最多 100 个，逗号分隔或重复传 files 参数）
func (h *LyricPlayHandler) Counts(c *gin.Context) {
	rawValues := c.QueryArray("files")
	files := make([]string, 0, 16)
	seen := make(map[string]struct{})
	for _, raw := range rawValues {
		for _, part := range strings.Split(raw, ",") {
			file := strings.TrimSpace(part)
			if file == "" {
				continue
			}
			if len(file) > lyricPlayCountsMaxFileLen {
				pkg.BadRequest(c, "歌词文件名过长")
				return
			}
			if _, ok := seen[file]; ok {
				continue
			}
			seen[file] = struct{}{}
			files = append(files, file)
		}
	}
	if len(files) == 0 {
		pkg.BadRequest(c, "缺少 files 参数（逗号分隔的歌词文件名，最多 100 个）")
		return
	}
	if len(files) > lyricPlayCountsMaxFiles {
		pkg.BadRequest(c, "一次最多查询 100 个歌词文件")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	counts, err := h.svc.CountsForFiles(ctx, files)
	if err != nil {
		logrus.WithError(err).Error("get lyric play counts failed")
		pkg.InternalError(c, "查询歌词播放量失败")
		return
	}
	pkg.OK(c, gin.H{"counts": counts})
}

// recordLyricPlay 记录一次歌词获取（身份：登录用户 ID；匿名：IP + 设备号）
func recordLyricPlay(c *gin.Context, svc *service.LyricPlayService, rawLyricFile string) {
	if svc == nil || rawLyricFile == "" {
		return
	}
	svc.RecordFetch(
		c.Request.Context(),
		rawLyricFile,
		middleware.GetUserID(c),
		strings.TrimSpace(c.GetHeader("X-Device-ID")),
		GetClientIP(c),
	)
}
