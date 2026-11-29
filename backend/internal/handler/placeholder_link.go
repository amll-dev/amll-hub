package handler

import (
	"context"
	"errors"
	"strconv"

	"github.com/amll-dev/amll-hub/backend/internal/middleware"
	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/service"
	"github.com/gin-gonic/gin"
	logrus "github.com/sirupsen/logrus"
)

// PlaceholderLinkHandler 投稿 ↔ 歌词制作占位关联
type PlaceholderLinkHandler struct {
	svc       *service.PlaceholderLinkService
	reviewers *middleware.ReviewerCache
	admins    *middleware.AdminCache
}

// NewPlaceholderLinkHandler 创建 PlaceholderLinkHandler
func NewPlaceholderLinkHandler(
	svc *service.PlaceholderLinkService,
	reviewers *middleware.ReviewerCache,
	admins *middleware.AdminCache,
) *PlaceholderLinkHandler {
	return &PlaceholderLinkHandler{svc: svc, reviewers: reviewers, admins: admins}
}

// canManage 判断用户是否为审核员/管理员
func (h *PlaceholderLinkHandler) canManage(ctx context.Context, name string) bool {
	if h.reviewers != nil {
		if ok, err := h.reviewers.IsReviewer(ctx, name); err == nil && ok {
			return true
		}
	}
	if h.admins != nil {
		if ok, err := h.admins.IsAdmin(ctx, name); err == nil && ok {
			return true
		}
	}
	return false
}

// List GET /api/v1/submissions/:id/placeholders
func (h *PlaceholderLinkHandler) List(c *gin.Context) {
	viewer := middleware.GetUserName(c)
	id, ok := parseID(c)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	// 非草稿投稿的关联占位公开可读；审核员额外可见草稿。
	items, err := h.svc.ListBySubmission(ctx, id, viewer, h.canManage(ctx, viewer))
	if err != nil {
		writeSubmissionErr(c, err)
		return
	}
	pkg.OK(c, gin.H{"items": items})
}

// Unbind DELETE /api/v1/submissions/:id/placeholders/:itemId
func (h *PlaceholderLinkHandler) Unbind(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		pkg.Unauthorized(c)
		return
	}
	id, ok := parseID(c)
	if !ok {
		return
	}
	itemID, err := strconv.ParseInt(c.Param("itemId"), 10, 64)
	if err != nil || itemID <= 0 {
		pkg.BadRequest(c, "无效的 itemId")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	canManage := h.canManage(ctx, user.Name)

	if err := h.svc.Unbind(ctx, id, itemID, user.Name, canManage); err != nil {
		switch {
		case errors.Is(err, service.ErrPlaceholderLinkNotFound):
			pkg.NotFound(c, "关联不存在")
		case errors.Is(err, service.ErrSubmissionNotFound):
			pkg.NotFound(c, "投稿不存在")
		case errors.Is(err, service.ErrForbidden):
			pkg.Forbidden(c)
		default:
			logrus.WithError(err).Error("unbind placeholder failed")
			pkg.InternalError(c, "解除关联失败")
		}
		return
	}
	pkg.OKWithMsg(c, nil, "已解除关联")
}
