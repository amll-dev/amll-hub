package handler

import (
	"context"
	"errors"
	"strconv"

	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/service"
	"github.com/gin-gonic/gin"
	logrus "github.com/sirupsen/logrus"
)

// LyricPlaceholderHandler 歌词制作占位 handler
type LyricPlaceholderHandler struct {
	svc *service.LyricPlaceholderService
}

// NewLyricPlaceholderHandler 创建 LyricPlaceholderHandler
func NewLyricPlaceholderHandler(svc *service.LyricPlaceholderService) *LyricPlaceholderHandler {
	return &LyricPlaceholderHandler{svc: svc}
}

// List GET /api/v1/lyric-placeholders
func (h *LyricPlaceholderHandler) List(c *gin.Context) {
	h.list(c, "")
}

// ListMine GET /api/v1/lyric-placeholders/mine
func (h *LyricPlaceholderHandler) ListMine(c *gin.Context) {
	user := lyricRequestUser(c)
	if user == nil {
		pkg.Unauthorized(c)
		return
	}
	h.list(c, user.Name)
}

func (h *LyricPlaceholderHandler) list(c *gin.Context, mine string) {
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	pageSize, _ := strconv.Atoi(c.DefaultQuery("pageSize", "12"))

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	result, err := h.svc.List(ctx, service.LyricPlaceholderListParams{
		Status:   c.Query("status"),
		Keyword:  c.Query("q"),
		Mine:     mine,
		Page:     page,
		PageSize: pageSize,
	})
	if err != nil {
		writePlaceholderErr(c, err)
		return
	}
	pkg.OK(c, result)
}

// Get GET /api/v1/lyric-placeholders/:id
func (h *LyricPlaceholderHandler) Get(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	item, err := h.svc.Get(ctx, id)
	if err != nil {
		writePlaceholderErr(c, err)
		return
	}
	pkg.OK(c, item)
}

// Create POST /api/v1/lyric-placeholders
func (h *LyricPlaceholderHandler) Create(c *gin.Context) {
	user := lyricRequestUser(c)
	if user == nil {
		pkg.Unauthorized(c)
		return
	}
	var in service.CreatePlaceholderInput
	if err := c.ShouldBindJSON(&in); err != nil {
		pkg.BadRequest(c, "请求参数格式不正确")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	id, err := h.svc.Create(ctx, user, &in)
	if err != nil {
		writePlaceholderErr(c, err)
		return
	}
	pkg.OKWithMsg(c, gin.H{"id": id}, "占位已发布")
}

// Update PUT /api/v1/lyric-placeholders/:id
func (h *LyricPlaceholderHandler) Update(c *gin.Context) {
	user := lyricRequestUser(c)
	if user == nil {
		pkg.Unauthorized(c)
		return
	}
	id, ok := parseID(c)
	if !ok {
		return
	}
	var in service.CreatePlaceholderInput
	if err := c.ShouldBindJSON(&in); err != nil {
		pkg.BadRequest(c, "请求参数格式不正确")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	if err := h.svc.Update(ctx, id, user, &in); err != nil {
		writePlaceholderErr(c, err)
		return
	}
	pkg.OKWithMsg(c, nil, "已保存")
}

// Delete DELETE /api/v1/lyric-placeholders/:id
func (h *LyricPlaceholderHandler) Delete(c *gin.Context) {
	user := lyricRequestUser(c)
	if user == nil {
		pkg.Unauthorized(c)
		return
	}
	id, ok := parseID(c)
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	if err := h.svc.Delete(ctx, id, user); err != nil {
		writePlaceholderErr(c, err)
		return
	}
	pkg.OKWithMsg(c, nil, "占位已删除")
}

// Close POST /api/v1/lyric-placeholders/:id/close
func (h *LyricPlaceholderHandler) Close(c *gin.Context) {
	user := lyricRequestUser(c)
	if user == nil {
		pkg.Unauthorized(c)
		return
	}
	id, ok := parseID(c)
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	if err := h.svc.Close(ctx, id, user); err != nil {
		writePlaceholderErr(c, err)
		return
	}
	pkg.OKWithMsg(c, nil, "占位已关闭")
}

// Match POST /api/v1/lyric-placeholders/match
// 投稿表单解析出歌名 / 歌手后，用来查询可绑定的占位条目
func (h *LyricPlaceholderHandler) Match(c *gin.Context) {
	if lyricRequestUser(c) == nil {
		pkg.Unauthorized(c)
		return
	}
	var body struct {
		SongName string `json:"songName"`
		Artist   string `json:"artist"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		pkg.BadRequest(c, "参数错误")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	items, err := h.svc.Match(ctx, body.SongName, body.Artist)
	if err != nil {
		logrus.WithError(err).Error("match lyric placeholders failed")
		pkg.InternalError(c, "查询可绑定占位失败")
		return
	}
	pkg.OK(c, gin.H{"items": items})
}

// ListComments GET /api/v1/lyric-placeholders/:id/comments
func (h *LyricPlaceholderHandler) ListComments(c *gin.Context) {
	id, ok := parseID(c)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	comments, err := h.svc.ListComments(ctx, id)
	if err != nil {
		writePlaceholderErr(c, err)
		return
	}
	pkg.OK(c, comments)
}

// CreateComment POST /api/v1/lyric-placeholders/:id/comments
func (h *LyricPlaceholderHandler) CreateComment(c *gin.Context) {
	user := lyricRequestUser(c)
	if user == nil {
		pkg.Unauthorized(c)
		return
	}
	id, ok := parseID(c)
	if !ok {
		return
	}
	var body struct {
		Content string `json:"content"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		pkg.BadRequest(c, "评论内容必填")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	comment, err := h.svc.AddComment(ctx, id, user, body.Content)
	if err != nil {
		writePlaceholderErr(c, err)
		return
	}
	pkg.OKWithMsg(c, comment, "评论成功")
}

// writePlaceholderErr 统一错误响应
func writePlaceholderErr(c *gin.Context, err error) {
	var ve *service.ValidationError
	switch {
	case errors.As(err, &ve):
		pkg.BadRequest(c, ve.Message)
	case errors.Is(err, service.ErrPlaceholderNotFound):
		pkg.NotFound(c, "占位不存在")
	case errors.Is(err, service.ErrForbidden):
		pkg.Forbidden(c)
	default:
		logrus.WithError(err).Error("lyric placeholder failed")
		pkg.InternalError(c, "内部错误，请稍后重试")
	}
}
