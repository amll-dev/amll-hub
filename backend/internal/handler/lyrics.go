package handler

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/service"
	"github.com/gin-gonic/gin"
	logrus "github.com/sirupsen/logrus"
)

// LyricsHandler 歌词获取 handler
type LyricsHandler struct {
	svc     *service.LyricsService
	nfSvc   *service.NotFoundService
	playSvc *service.LyricPlayService
}

func NewLyricsHandler(
	svc *service.LyricsService,
	nfSvc *service.NotFoundService,
	playSvc *service.LyricPlayService,
) *LyricsHandler {
	return &LyricsHandler{svc: svc, nfSvc: nfSvc, playSvc: playSvc}
}

// GetLyrics GET /api/v1/lyrics/:folder/:filename
// :folder ∈ {raw-lyrics, ncm-lyrics, qq-lyrics, spotify-lyrics, am-lyrics}
func (h *LyricsHandler) GetLyrics(c *gin.Context) {
	folder := c.Param("folder")
	filename := c.Param("filename")

	if !pkg.IsValidFolder(folder) || filename == "" {
		c.String(http.StatusBadRequest, "invalid folder or filename\n")
		return
	}

	// 平台 ID 查询时，去掉末尾的 .ttml 后缀
	if folder != "raw-lyrics" {
		filename = strings.TrimSuffix(filename, ".ttml")
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), longTimeout)
	defer cancel()

	// 1. 解析 MinioPath
	resolved, err := h.svc.ResolveLyric(ctx, folder, filename)
	if err != nil {
		if errors.Is(err, service.ErrLyricNotFound) {
			// platform_id 对于非 raw-lyrics 请求，filename 已经被去掉了 .ttml 后缀
			platformID := filename
			if folder == "raw-lyrics" {
				platformID = strings.TrimSuffix(filename, ".ttml")
			}
			c.String(http.StatusNotFound, "lyric not found: "+platformID+"\n")
			// 异步记录无歌词（仅对平台歌词端点生效，raw-lyrics 不记录）
			if folder != "raw-lyrics" && h.nfSvc != nil {
				platform := pkg.FolderToPlatform(folder)
				clientIP := GetClientIP(c)
				platformID := filename
				// 脱离请求取消但保留 trace / values，避免请求已结束后台任务被杀
				bgCtx := context.WithoutCancel(c.Request.Context())
				pkg.GoSafe("lyrics-not-found", func() {
					nfCtx, nfCancel := context.WithTimeout(bgCtx, 10*time.Second)
					defer nfCancel()
					h.nfSvc.HandleNotFoundRequest(nfCtx, platform, platformID, clientIP)
				})
			}
			return
		}
		logrus.WithError(err).Error("resolve lyric failed")
		c.String(http.StatusInternalServerError, "internal server error\n")
		return
	}

	// 2. 设置基础响应头
	c.Header("Content-Type", "application/ttml+xml; charset=utf-8")
	c.Header("Accept-Ranges", "none")
	c.Header("Cache-Control", "public, max-age=31536000, immutable")
	if resolved.ETag != "" {
		c.Header("ETag", resolved.ETag)
	}
	c.Header("Content-Length", strconv.FormatInt(resolved.Size, 10))

	// 3. 返回 TTML（HEAD 探测只需状态码与响应头，不读取对象内容）
	c.Status(http.StatusOK)
	if c.Request.Method == http.MethodHead {
		return
	}
	if err := h.svc.StreamLyric(ctx, resolved.MinioPath, func(reader io.Reader) error {
		_, err := io.Copy(c.Writer, reader)
		return err
	}); err != nil {
		logrus.WithError(err).Error("stream lyric failed")
		return
	}

	// 歌词流式返回成功后：记录播放量
	recordLyricPlay(c, h.playSvc, resolved.RawLyricFile)

	// 歌词流式返回成功后：异步检查是否在排行榜中，如果在则删除
	if folder != "raw-lyrics" && h.nfSvc != nil {
		platform := pkg.FolderToPlatform(folder)
		platformID := filename
		// 脱离请求取消但保留 trace / values，避免请求已结束后台任务被杀
		bgCtx := context.WithoutCancel(c.Request.Context())
		pkg.GoSafe("lyrics-not-found-cleanup", func() {
			nfCtx, nfCancel := context.WithTimeout(bgCtx, 10*time.Second)
			defer nfCancel()
			h.nfSvc.CheckAndDeleteOnLyricResolved(nfCtx, platform, platformID)
		})
	}
}

// ViewLyric GET /api/v1/lyrics/view/:filename
// 解析 raw-lyrics 下的 TTML 文件，返回结构化歌词数据（搜索页查看歌词）
func (h *LyricsHandler) ViewLyric(c *gin.Context) {
	filename := c.Param("filename")
	if filename == "" {
		pkg.BadRequest(c, "invalid filename")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), longTimeout)
	defer cancel()

	resp, err := h.svc.ViewLyric(ctx, filename)
	if err != nil {
		if errors.Is(err, service.ErrLyricNotFound) {
			pkg.Fail(c, http.StatusNotFound, http.StatusNotFound, "lyric not found")
			return
		}
		// 超限是数据问题不是服务故障：明确告诉用户文件太大，
		// 而不是让它伪装成「解析失败」的 500。
		if errors.Is(err, service.ErrLyricTooLarge) {
			pkg.BadRequest(c, fmt.Sprintf("歌词文件超过 %dMB 上限", service.MaxViewLyricBytes>>20))
			return
		}
		logrus.WithError(err).Error("view lyric failed")
		pkg.InternalError(c, "解析歌词失败")
		return
	}
	// 查看歌词同样视为一次获取：记录播放量并回填最新总播放量
	if h.playSvc != nil {
		recordLyricPlay(c, h.playSvc, filename)
		if count, cerr := h.playSvc.CountForFile(ctx, filename); cerr == nil {
			resp.PlayCount = count
		}
	}
	pkg.OK(c, resp)
}

// ListVersions GET /api/v1/lyrics/versions/:filename
// 返回与指定歌词共享平台 ID 的全部历史版本（按提交时间倒序）
func (h *LyricsHandler) ListVersions(c *gin.Context) {
	filename := c.Param("filename")
	if filename == "" {
		pkg.BadRequest(c, "invalid filename")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	resp, err := h.svc.ListVersions(ctx, filename)
	if err != nil {
		if errors.Is(err, service.ErrLyricNotFound) {
			pkg.Fail(c, http.StatusNotFound, http.StatusNotFound, "lyric not found")
			return
		}
		logrus.WithError(err).Error("list lyric versions failed")
		pkg.InternalError(c, "获取历史版本失败")
		return
	}
	pkg.OK(c, resp)
}

// ParseLyric POST /api/v1/lyrics/parse
// 解析任意 TTML 文本，返回结构化歌词数据（投稿详情页歌词预览用）
// body = 原始 TTML 文本 (text/plain)
func (h *LyricsHandler) ParseLyric(c *gin.Context) {
	body, err := io.ReadAll(io.LimitReader(c.Request.Body, 2*1024*1024))
	if err != nil {
		pkg.BadRequest(c, "读取请求体失败")
		return
	}
	if len(body) == 0 {
		pkg.BadRequest(c, "TTML 内容为空")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), longTimeout)
	defer cancel()

	resp, err := h.svc.ParseLyric(ctx, string(body))
	if err != nil {
		logrus.WithError(err).Error("parse lyric failed")
		pkg.InternalError(c, "解析歌词失败")
		return
	}
	pkg.OK(c, resp)
}
