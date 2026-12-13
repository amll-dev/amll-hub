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

// UserHighlightHandler 公开主页的各类投稿聚合
type UserHighlightHandler struct {
	svc *service.UserHighlightService
}

// NewUserHighlightHandler 创建 handler
func NewUserHighlightHandler(svc *service.UserHighlightService) *UserHighlightHandler {
	return &UserHighlightHandler{svc: svc}
}

// ListPublic GET /api/v1/users/:name/highlights
// 只返回已通过 / 已公开的内容，访客与本人看到的一致。
func (h *UserHighlightHandler) ListPublic(c *gin.Context) {
	name := strings.TrimSpace(c.Param("name"))
	if !validProfileName(name) {
		pkg.BadRequest(c, "无效的用户名")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	data, err := h.svc.ListPublic(ctx, name)
	if err != nil {
		logrus.WithError(err).Error("list user highlights failed")
		pkg.InternalError(c, "查询投稿失败")
		return
	}
	pkg.OK(c, data)
}

// ListFeed GET /api/v1/users/:name/feed
// 主页「投稿」页：统一返回各类型投稿。
// 访客只看到公开内容（approved / completed / active），本人额外看到全部状态。
func (h *UserHighlightHandler) ListFeed(c *gin.Context) {
	name := strings.TrimSpace(c.Param("name"))
	if !validProfileName(name) {
		pkg.BadRequest(c, "无效的用户名")
		return
	}

	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "20"))

	q := service.PublicFeedQuery{Page: page, Limit: limit}
	if v := c.Query("type"); service.IsFeedType(v) {
		q.Type = v
	}
	if v := c.Query("status"); publicSubmissionStatuses[v] {
		q.Status = v
	}
	if v := c.Query("language"); publicSubmissionLanguages[v] {
		q.Language = v
	}
	if v := c.Query("sort"); publicSubmissionSorts[v] {
		q.Sort = v
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	isSelf := middleware.GetUserName(c) == name
	data, err := h.svc.ListFeed(ctx, name, isSelf, q)
	if err != nil {
		logrus.WithError(err).Error("list user feed failed")
		pkg.InternalError(c, "查询投稿失败")
		return
	}
	pkg.OK(c, data)
}
