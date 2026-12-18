package handler

import (
	"context"
	"errors"
	"math"
	"net/http"
	"strconv"
	"strings"

	"github.com/amll-dev/amll-hub/backend/internal/service"
	"github.com/gin-gonic/gin"
	logrus "github.com/sirupsen/logrus"
)

// AMLL TTML API 兼容接口

const (
	amllMaxLyricID      = uint64(9007199254740991) // 2^53 - 1，JavaScript 安全整数上限
	amllDefaultPage     = 1
	amllDefaultPageSize = 50
	amllMaxPageSize     = 100
	// amllMaxResultWindow 深分页上限：越过它 Meilisearch 只会做无意义的全量排序
	amllMaxResultWindow = 10000

	amllCacheExact  = "public, max-age=31536000, immutable"
	amllCacheWeak   = "public, max-age=3600"
	amllCacheSearch = "public, max-age=300"
)

// AMLLAPIHandler AMLL TTML API 兼容 handler
type AMLLAPIHandler struct {
	svc     *service.AMLLAPIService
	playSvc *service.LyricPlayService
}

func NewAMLLAPIHandler(svc *service.AMLLAPIService, playSvc *service.LyricPlayService) *AMLLAPIHandler {
	return &AMLLAPIHandler{svc: svc, playSvc: playSvc}
}

// amllAPIError AMLL 风格错误响应
type amllAPIError struct {
	status  int
	name    string
	message string
}

// SearchLyrics GET /v1/lyrics/search
func (h *AMLLAPIHandler) SearchLyrics(c *gin.Context) {
	query, apiErr := parseAMLLNativeSearch(c)
	if apiErr != nil {
		writeAMLLError(c, apiErr)
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	result, err := h.svc.Search(ctx, query)
	if err != nil {
		writeAMLLServiceError(c, err)
		return
	}
	c.Header("Cache-Control", amllCacheSearch)
	writeAMLLSuccess(c, result)
}

// GetLyric GET /v1/lyrics/get
func (h *AMLLAPIHandler) GetLyric(c *gin.Context) {
	query, apiErr := parseAMLLGet(c)
	if apiErr != nil {
		writeAMLLError(c, apiErr)
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	item, err := h.svc.Get(ctx, query)
	if err != nil {
		writeAMLLServiceError(c, err)
		return
	}
	recordLyricPlay(c, h.playSvc, item.Filename)
	if query.HasID || query.Filename != "" {
		c.Header("Cache-Control", amllCacheExact)
	} else {
		c.Header("Cache-Control", amllCacheWeak)
	}
	writeAMLLSuccess(c, item)
}

// LrcLibSearch GET /v1/lrclib/search
func (h *AMLLAPIHandler) LrcLibSearch(c *gin.Context) {
	query, apiErr := parseAMLLLrcLibSearch(c)
	if apiErr != nil {
		writeAMLLError(c, apiErr)
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), longTimeout)
	defer cancel()

	items, err := h.svc.LrcLibSearch(ctx, query)
	if err != nil {
		writeAMLLServiceError(c, err)
		return
	}
	c.Header("Cache-Control", amllCacheSearch)
	c.JSON(http.StatusOK, items)
}

// LrcLibGet GET /v1/lrclib/get
func (h *AMLLAPIHandler) LrcLibGet(c *gin.Context) {
	trackName := strings.TrimSpace(c.Query("track_name"))
	artistName := strings.TrimSpace(c.Query("artist_name"))
	albumName := strings.TrimSpace(c.Query("album_name"))
	if trackName == "" || artistName == "" {
		writeAMLLError(c, &amllAPIError{
			status:  http.StatusBadRequest,
			name:    "Bad Request",
			message: "Both 'track_name' and 'artist_name' are required for precise matching.",
		})
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), longTimeout)
	defer cancel()

	item, err := h.svc.LrcLibGet(ctx, trackName, artistName, albumName)
	if err != nil {
		writeAMLLServiceError(c, err)
		return
	}
	recordLyricPlay(c, h.playSvc, item.RawLyricFile)
	c.Header("Cache-Control", amllCacheWeak)
	c.JSON(http.StatusOK, item)
}

// LrcLibGetByID GET /v1/lrclib/get/:id
func (h *AMLLAPIHandler) LrcLibGetByID(c *gin.Context) {
	raw := strings.TrimSpace(c.Param("id"))
	id, err := strconv.ParseUint(raw, 10, 64)
	if err != nil || id > amllMaxLyricID {
		writeAMLLError(c, &amllAPIError{
			status:  http.StatusBadRequest,
			name:    "Bad Request",
			message: "Invalid ID format. Must be an unsigned integer between 0 and 9007199254740991.",
		})
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	item, err := h.svc.LrcLibGetByID(ctx, int64(id))
	if err != nil {
		writeAMLLServiceError(c, err)
		return
	}
	recordLyricPlay(c, h.playSvc, item.RawLyricFile)
	c.Header("Cache-Control", amllCacheExact)
	c.JSON(http.StatusOK, item)
}

// parseAMLLNativeSearch 解析 /v1/lyrics/search 参数
func parseAMLLNativeSearch(c *gin.Context) (service.AMLLSearchQuery, *amllAPIError) {
	query := service.AMLLSearchQuery{
		Q:              strings.TrimSpace(c.Query("q")),
		MusicName:      strings.TrimSpace(c.Query("musicName")),
		ArtistName:     strings.TrimSpace(c.Query("artistName")),
		AlbumName:      strings.TrimSpace(c.Query("albumName")),
		LyricText:      strings.TrimSpace(c.Query("lyricText")),
		AuthorID:       strings.TrimSpace(c.Query("authorId")),
		AuthorUsername: strings.TrimSpace(c.Query("authorUsername")),
	}
	if query.Q == "" && query.MusicName == "" && query.ArtistName == "" &&
		query.AlbumName == "" && query.LyricText == "" &&
		query.AuthorID == "" && query.AuthorUsername == "" {
		return query, &amllAPIError{
			status:  http.StatusBadRequest,
			name:    "Bad Request",
			message: "Missing valid search parameters.",
		}
	}
	page, pageSize, apiErr := parseAMLLPagination(c)
	if apiErr != nil {
		return query, apiErr
	}
	query.Page, query.PageSize = page, pageSize
	return query, nil
}

// parseAMLLLrcLibSearch 解析 /v1/lrclib/search 参数
func parseAMLLLrcLibSearch(c *gin.Context) (service.AMLLSearchQuery, *amllAPIError) {
	query := service.AMLLSearchQuery{
		Q:          strings.TrimSpace(c.Query("q")),
		MusicName:  strings.TrimSpace(c.Query("track_name")),
		ArtistName: strings.TrimSpace(c.Query("artist_name")),
		AlbumName:  strings.TrimSpace(c.Query("album_name")),
	}
	if query.Q == "" && query.MusicName == "" && query.ArtistName == "" && query.AlbumName == "" {
		return query, &amllAPIError{
			status:  http.StatusBadRequest,
			name:    "Bad Request",
			message: "Missing valid search parameters.",
		}
	}
	page, pageSize, apiErr := parseAMLLPagination(c)
	if apiErr != nil {
		return query, apiErr
	}
	query.Page, query.PageSize = page, pageSize
	return query, nil
}

// parseAMLLPagination 解析 page / pageSize（page 从 1 起，pageSize 上限 100）
func parseAMLLPagination(c *gin.Context) (int, int, *amllAPIError) {
	page := amllDefaultPage
	pageSize := amllDefaultPageSize

	if raw := strings.TrimSpace(c.Query("page")); raw != "" {
		value, err := strconv.ParseUint(raw, 10, 64)
		if err != nil {
			return 0, 0, &amllAPIError{status: http.StatusBadRequest, name: "Bad Request", message: "'page' must be a positive integer."}
		}
		if value == 0 {
			return 0, 0, &amllAPIError{status: http.StatusBadRequest, name: "Bad Request", message: "'page' must be at least 1."}
		}
		if value > math.MaxInt32 {
			value = math.MaxInt32
		}
		page = int(value)
	}

	if raw := strings.TrimSpace(c.Query("pageSize")); raw != "" {
		value, err := strconv.ParseUint(raw, 10, 64)
		if err != nil {
			return 0, 0, &amllAPIError{status: http.StatusBadRequest, name: "Bad Request", message: "'pageSize' must be a positive integer."}
		}
		if value == 0 {
			return 0, 0, &amllAPIError{status: http.StatusBadRequest, name: "Bad Request", message: "'pageSize' must be at least 1."}
		}
		if value > amllMaxPageSize {
			return 0, 0, &amllAPIError{status: http.StatusBadRequest, name: "Bad Request", message: "'pageSize' must not exceed 100."}
		}
		pageSize = int(value)
	}

	// 深分页保护
	if int64(page)*int64(pageSize) > amllMaxResultWindow {
		return 0, 0, &amllAPIError{status: http.StatusBadRequest, name: "Bad Request", message: "'page' * 'pageSize' must not exceed 10000."}
	}

	return page, pageSize, nil
}

// parseAMLLGet 解析 /v1/lyrics/get 参数
func parseAMLLGet(c *gin.Context) (service.AMLLGetQuery, *amllAPIError) {
	query := service.AMLLGetQuery{}
	hasParam := false

	if raw := strings.TrimSpace(c.Query("id")); raw != "" {
		value, err := strconv.ParseUint(raw, 10, 64)
		if err != nil || value > amllMaxLyricID {
			return query, &amllAPIError{
				status:  http.StatusBadRequest,
				name:    "Bad Request",
				message: "Invalid ID format. Must be an unsigned integer between 0 and 9007199254740991.",
			}
		}
		query.ID = int64(value)
		query.HasID = true
		hasParam = true
	}

	if filename := strings.TrimSpace(c.Query("filename")); filename != "" {
		if !strings.HasSuffix(filename, ".ttml") {
			return query, &amllAPIError{
				status:  http.StatusBadRequest,
				name:    "Bad Request",
				message: "Invalid filename: '" + filename + "'. Must end with '.ttml'.",
			}
		}
		query.Filename = filename
		hasParam = true
	}

	query.NCMMusicIDs = amllQueryValues(c, "ncmMusicId")
	query.QQMusicIDs = amllQueryValues(c, "qqMusicId")
	query.AppleMusicIDs = amllQueryValues(c, "appleMusicId")
	query.SpotifyIDs = amllQueryValues(c, "spotifyId")
	query.ISRCs = amllQueryValues(c, "isrc")
	if len(query.NCMMusicIDs)+len(query.QQMusicIDs)+len(query.AppleMusicIDs)+
		len(query.SpotifyIDs)+len(query.ISRCs) > 0 {
		hasParam = true
	}

	if format := strings.TrimSpace(c.Query("format")); format != "" && format != "ttml" {
		return query, &amllAPIError{
			status:  http.StatusBadRequest,
			name:    "Bad Request",
			message: "Unsupported format: '" + format + "'. Only 'ttml' is currently supported.",
		}
	}

	if !hasParam {
		return query, &amllAPIError{
			status:  http.StatusBadRequest,
			name:    "Bad Request",
			message: "At least one parameter is required (id, filename, ncmMusicId, qqMusicId, appleMusicId, spotifyId, isrc).",
		}
	}
	return query, nil
}

// amllQueryValues 读取重复参数并过滤空值
func amllQueryValues(c *gin.Context, key string) []string {
	rawValues := c.QueryArray(key)
	values := make([]string, 0, len(rawValues))
	for _, raw := range rawValues {
		value := strings.TrimSpace(raw)
		if value != "" {
			values = append(values, value)
		}
	}
	return values
}

// writeAMLLSuccess 原生接口成功响应 {status: 200, data}
func writeAMLLSuccess(c *gin.Context, data any) {
	c.JSON(http.StatusOK, gin.H{
		"status": http.StatusOK,
		"data":   data,
	})
}

// writeAMLLError 写入 AMLL 风格错误响应
func writeAMLLError(c *gin.Context, apiErr *amllAPIError) {
	c.JSON(apiErr.status, gin.H{
		"status":  apiErr.status,
		"error":   apiErr.name,
		"message": apiErr.message,
	})
}

// writeAMLLServiceError 把 service 层错误映射为 AMLL 风格错误
func writeAMLLServiceError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, service.ErrLyricNotFound):
		c.Header("Cache-Control", "public, max-age=60")
		writeAMLLError(c, &amllAPIError{
			status:  http.StatusNotFound,
			name:    "Not Found",
			message: "No lyrics found for the provided query.",
		})
	case errors.Is(err, service.ErrInvalidInput):
		message := strings.TrimPrefix(err.Error(), service.ErrInvalidInput.Error()+": ")
		writeAMLLError(c, &amllAPIError{
			status:  http.StatusBadRequest,
			name:    "Bad Request",
			message: message,
		})
	case errors.Is(err, service.ErrUpstreamUnavailable):
		logrus.WithError(err).Error("amll api upstream error")
		writeAMLLError(c, &amllAPIError{
			status:  http.StatusBadGateway,
			name:    "Bad Gateway",
			message: "Upstream service unavailable.",
		})
	default:
		logrus.WithError(err).Error("amll api internal error")
		writeAMLLError(c, &amllAPIError{
			status:  http.StatusInternalServerError,
			name:    "Internal Server Error",
			message: "An internal error occurred.",
		})
	}
}
