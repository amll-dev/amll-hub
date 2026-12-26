package handler

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/middleware"
	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/service"
	"github.com/gin-gonic/gin"
	logrus "github.com/sirupsen/logrus"
)

// PluginAuthHandler 外部插件设备码授权 handler
type PluginAuthHandler struct {
	svc *service.PluginAuthService
}

// NewPluginAuthHandler 创建 PluginAuthHandler
func NewPluginAuthHandler(svc *service.PluginAuthService) *PluginAuthHandler {
	return &PluginAuthHandler{svc: svc}
}

// ValidatePluginToken 实现 middleware.PluginTokenValidator
func (h *PluginAuthHandler) ValidatePluginToken(ctx context.Context, token string) (*middleware.PluginTokenInfo, error) {
	identity, err := h.svc.ValidatePluginToken(ctx, token)
	if err != nil {
		return nil, err
	}
	return &middleware.PluginTokenInfo{
		AuthorizationID: identity.AuthorizationID,
		PluginID:        identity.PluginID,
		PluginName:      identity.PluginName,
		PluginVersion:   identity.PluginVersion,
		Scopes:          identity.Scopes,
		UserID:          identity.UserID,
		UserName:        identity.UserName,
		DisplayName:     identity.DisplayName,
		Avatar:          identity.Avatar,
		CreatedAt:       identity.CreatedAt,
	}, nil
}

// StartDevice POST /api/v1/plugin-auth/device
// 插件发起设备码授权
func (h *PluginAuthHandler) StartDevice(c *gin.Context) {
	var req struct {
		PluginID      string   `json:"pluginId" binding:"required"`
		PluginName    string   `json:"pluginName" binding:"required"`
		PluginVersion string   `json:"pluginVersion"`
		Scopes        []string `json:"scopes" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		pkg.BadRequest(c, "参数错误")
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	result, err := h.svc.StartDevice(ctx, service.StartDeviceInput{
		PluginID:      req.PluginID,
		PluginName:    req.PluginName,
		PluginVersion: req.PluginVersion,
		Scopes:        req.Scopes,
	})
	if err != nil {
		writePluginAuthErr(c, err)
		return
	}
	pkg.OK(c, result)
}

// GetDevice GET /api/v1/plugin-auth/device?code=XXXX-XXXX
// 授权页查询授权请求信息
func (h *PluginAuthHandler) GetDevice(c *gin.Context) {
	code := strings.TrimSpace(c.Query("code"))
	if code == "" {
		pkg.BadRequest(c, "code 参数必填")
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	info, err := h.svc.GetDevice(ctx, code)
	if err != nil {
		writePluginAuthErr(c, err)
		return
	}
	pkg.OK(c, info)
}

// PollDevice POST /api/v1/plugin-auth/device/token
// 插件轮询授权结果，approved 时一次性下发令牌
func (h *PluginAuthHandler) PollDevice(c *gin.Context) {
	var req struct {
		DeviceCode string `json:"deviceCode" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		pkg.BadRequest(c, "deviceCode 必填")
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	result, err := h.svc.PollDevice(ctx, req.DeviceCode)
	if err != nil {
		writePluginAuthErr(c, err)
		return
	}
	pkg.OK(c, result)
}

// ApproveDevice POST /api/v1/plugin-auth/device/approve
// 已登录用户在授权页确认授权（需普通用户 JWT）
func (h *PluginAuthHandler) ApproveDevice(c *gin.Context) {
	userID := middleware.GetUserID(c)
	userName := middleware.GetUserName(c)
	if userID == "" || userName == "" {
		pkg.Unauthorized(c)
		return
	}
	var req struct {
		Code string `json:"code" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		pkg.BadRequest(c, "授权码必填")
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), longTimeout)
	defer cancel()

	result, err := h.svc.ApproveDevice(ctx, req.Code, userID, service.PluginAuthUser{
		Name:        userName,
		DisplayName: middleware.GetUserDisplayName(c),
		Avatar:      middleware.GetUserAvatar(c),
	})
	if err != nil {
		writePluginAuthErr(c, err)
		return
	}
	pkg.OK(c, result)
}

// DenyDevice POST /api/v1/plugin-auth/device/deny
// 已登录用户在授权页拒绝授权（需普通用户 JWT）
func (h *PluginAuthHandler) DenyDevice(c *gin.Context) {
	if middleware.GetUserID(c) == "" {
		pkg.Unauthorized(c)
		return
	}
	var req struct {
		Code string `json:"code" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		pkg.BadRequest(c, "授权码必填")
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	if err := h.svc.DenyDevice(ctx, req.Code); err != nil {
		writePluginAuthErr(c, err)
		return
	}
	pkg.OKWithMsg(c, nil, "已拒绝授权")
}

// ListAuthorizations GET /api/v1/auth/plugin-authorizations
// 账号安全：当前用户已授权的插件列表
func (h *PluginAuthHandler) ListAuthorizations(c *gin.Context) {
	userID := middleware.GetUserID(c)
	if userID == "" {
		pkg.Unauthorized(c)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	items, err := h.svc.ListAuthorizations(ctx, userID)
	if err != nil {
		logrus.WithError(err).Warn("list plugin authorizations failed")
		pkg.InternalError(c, "获取已授权插件失败，请稍后重试")
		return
	}
	pkg.OK(c, gin.H{"items": items})
}

// RevokeAuthorization DELETE /api/v1/auth/plugin-authorizations/:id
// 账号安全：撤销指定插件授权
func (h *PluginAuthHandler) RevokeAuthorization(c *gin.Context) {
	userID := middleware.GetUserID(c)
	if userID == "" {
		pkg.Unauthorized(c)
		return
	}
	id, err := strconv.ParseInt(strings.TrimSpace(c.Param("id")), 10, 64)
	if err != nil || id <= 0 {
		pkg.BadRequest(c, "授权记录 ID 无效")
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	if err := h.svc.RevokeAuthorization(ctx, userID, id); err != nil {
		writePluginAuthErr(c, err)
		return
	}
	pkg.OKWithMsg(c, nil, "已撤销插件授权")
}

// Me GET /api/v1/plugin-auth/me
// 插件查询当前授权对应的账号与权限（插件令牌鉴权）
func (h *PluginAuthHandler) Me(c *gin.Context) {
	scopes := middleware.GetPluginScopes(c)
	pkg.OK(c, gin.H{
		"user": gin.H{
			"name":        middleware.GetUserName(c),
			"displayName": middleware.GetUserDisplayName(c),
			"avatar":      middleware.GetUserAvatar(c),
		},
		"plugin": gin.H{
			"id":      middleware.GetPluginID(c),
			"name":    middleware.GetPluginName(c),
			"version": middleware.GetPluginVersion(c),
		},
		"authorizationId": middleware.GetPluginAuthorizationID(c),
		"scopes":          service.ScopeInfos(scopes),
		"authorizedAt":    middleware.GetPluginAuthorizedAt(c).Format(time.RFC3339),
	})
}

// RevokeSelf POST /api/v1/plugin-auth/revoke
// 插件主动注销当前授权（退出登录）
func (h *PluginAuthHandler) RevokeSelf(c *gin.Context) {
	authID := middleware.GetPluginAuthorizationID(c)
	if authID <= 0 {
		pkg.Unauthorized(c)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	if err := h.svc.RevokeSelf(ctx, authID); err != nil {
		writePluginAuthErr(c, err)
		return
	}
	pkg.OKWithMsg(c, nil, "已退出插件登录")
}

// writePluginAuthErr 统一映射插件授权错误
func writePluginAuthErr(c *gin.Context, err error) {
	switch {
	case errors.Is(err, service.ErrInvalidInput):
		msg := "请求参数非法"
		if err != service.ErrInvalidInput {
			if detail := strings.TrimSpace(strings.TrimPrefix(err.Error(), service.ErrInvalidInput.Error())); detail != "" {
				msg = strings.TrimPrefix(detail, ": ")
			}
		}
		pkg.BadRequest(c, msg)
	case errors.Is(err, service.ErrPluginAuthCodeExpired):
		pkg.Fail(c, http.StatusGone, http.StatusGone, "授权请求已过期，请回到 AMLL TTML Tool 重新发起登录")
	case errors.Is(err, service.ErrPluginAuthCodeHandled):
		pkg.Fail(c, http.StatusConflict, http.StatusConflict, "该授权请求已处理")
	case errors.Is(err, service.ErrPluginAuthNotFound):
		pkg.NotFound(c, "授权记录不存在或已撤销")
	case errors.Is(err, service.ErrPluginTokenInvalid):
		pkg.Fail(c, http.StatusUnauthorized, http.StatusUnauthorized, "插件授权已失效，请重新登录")
	case errors.Is(err, service.ErrUpstreamUnavailable):
		logrus.WithError(err).Warn("plugin auth upstream unavailable")
		pkg.Fail(c, http.StatusBadGateway, http.StatusBadGateway, "服务暂时不可用，请稍后重试")
	default:
		logrus.WithError(err).Error("plugin auth failed")
		pkg.InternalError(c, "内部错误")
	}
}
