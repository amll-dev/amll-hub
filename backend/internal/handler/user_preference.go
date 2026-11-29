package handler

import (
	"context"

	"github.com/amll-dev/amll-hub/backend/internal/middleware"
	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/service"
	"github.com/gin-gonic/gin"
)

// UserPreferenceHandler 用户个性化配置（AMLL 样式 / 编辑器背景）
type UserPreferenceHandler struct {
	svc *service.UserPreferenceService
}

// NewUserPreferenceHandler 创建 handler
func NewUserPreferenceHandler(svc *service.UserPreferenceService) *UserPreferenceHandler {
	return &UserPreferenceHandler{svc: svc}
}

// Get GET /api/v1/users/me/preferences
func (h *UserPreferenceHandler) Get(c *gin.Context) {
	username := middleware.GetUserName(c)
	if username == "" {
		pkg.Unauthorized(c)
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	prefs, err := h.svc.Get(ctx, username)
	if err != nil {
		writeServiceErr(c, err, "get user preferences failed")
		return
	}
	pkg.OK(c, prefs)
}

// Update PUT /api/v1/users/me/preferences
func (h *UserPreferenceHandler) Update(c *gin.Context) {
	username := middleware.GetUserName(c)
	if username == "" {
		pkg.Unauthorized(c)
		return
	}

	var req service.UpdatePreferencesRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		pkg.BadRequest(c, "请求体格式错误")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	prefs, err := h.svc.Update(ctx, username, req)
	if err != nil {
		writeServiceErr(c, err, "update user preferences failed")
		return
	}
	pkg.OK(c, prefs)
}

// UploadEditorBackground POST /api/v1/users/me/preferences/editor-background
func (h *UserPreferenceHandler) UploadEditorBackground(c *gin.Context) {
	username := middleware.GetUserName(c)
	if username == "" {
		pkg.Unauthorized(c)
		return
	}

	fh, err := c.FormFile("file")
	if err != nil {
		pkg.BadRequest(c, "file 字段必填")
		return
	}
	f, err := fh.Open()
	if err != nil {
		pkg.BadRequest(c, "读取文件失败")
		return
	}
	defer f.Close()

	content, err := readLimited(f, service.MaxUserBackgroundSize)
	if err != nil {
		pkg.BadRequest(c, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), longTimeout)
	defer cancel()

	prefs, err := h.svc.UploadEditorBackground(ctx, username, content)
	if err != nil {
		writeServiceErr(c, err, "upload user background failed")
		return
	}
	pkg.OK(c, prefs)
}

// DeleteEditorBackground DELETE /api/v1/users/me/preferences/editor-background
func (h *UserPreferenceHandler) DeleteEditorBackground(c *gin.Context) {
	username := middleware.GetUserName(c)
	if username == "" {
		pkg.Unauthorized(c)
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	prefs, err := h.svc.DeleteEditorBackground(ctx, username)
	if err != nil {
		writeServiceErr(c, err, "delete user background failed")
		return
	}
	pkg.OK(c, prefs)
}
