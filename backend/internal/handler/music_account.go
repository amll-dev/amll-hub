package handler

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/service"
	"github.com/gin-gonic/gin"
	logrus "github.com/sirupsen/logrus"
)

// MusicAccountHandler 音源账号管理 handler
type MusicAccountHandler struct {
	svc *service.MusicAccountService
}

// NewMusicAccountHandler 构造函数
func NewMusicAccountHandler(svc *service.MusicAccountService) *MusicAccountHandler {
	return &MusicAccountHandler{svc: svc}
}

type musicQRCreateRequest struct {
	LoginType string `json:"loginType"`
}

type musicCookieLoginRequest struct {
	Cookie string `json:"cookie"`
}

// Status GET /api/v1/admin/music-accounts/status
func (h *MusicAccountHandler) Status(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), longTimeout)
	defer cancel()
	pkg.OK(c, h.svc.Status(ctx))
}

// Logout POST /api/v1/admin/music-accounts/:platform/logout
func (h *MusicAccountHandler) Logout(c *gin.Context) {
	platform := strings.TrimSpace(c.Param("platform"))
	ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
	defer cancel()

	if err := h.svc.Logout(ctx, platform); err != nil {
		writeMusicAccountErr(c, err)
		return
	}
	pkg.OK(c, gin.H{
		"platform":  platform,
		"loggedOut": true,
	})
}

// CreateQR POST /api/v1/admin/music-accounts/:platform/qr
func (h *MusicAccountHandler) CreateQR(c *gin.Context) {
	platform := strings.TrimSpace(c.Param("platform"))

	var req musicQRCreateRequest
	if err := c.ShouldBindJSON(&req); err != nil && !errors.Is(err, io.EOF) {
		pkg.BadRequest(c, "请求参数非法")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
	defer cancel()

	result, err := h.svc.CreateQR(ctx, platform, req.LoginType)
	if err != nil {
		writeMusicAccountErr(c, err)
		return
	}
	pkg.OK(c, result)
}

// CheckQR GET /api/v1/admin/music-accounts/:platform/qr/check?key=&loginType=
func (h *MusicAccountHandler) CheckQR(c *gin.Context) {
	platform := strings.TrimSpace(c.Param("platform"))
	loginType := strings.TrimSpace(c.Query("loginType"))
	key := strings.TrimSpace(c.Query("key"))

	ctx, cancel := context.WithTimeout(c.Request.Context(), longTimeout)
	defer cancel()

	result, err := h.svc.CheckQR(ctx, platform, loginType, key)
	if err != nil {
		writeMusicAccountErr(c, err)
		return
	}
	pkg.OK(c, result)
}

// LoginWithCookie POST /api/v1/admin/music-accounts/:platform/cookie
func (h *MusicAccountHandler) LoginWithCookie(c *gin.Context) {
	platform := strings.TrimSpace(c.Param("platform"))

	var req musicCookieLoginRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		pkg.BadRequest(c, "请求参数非法")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
	defer cancel()

	profile, err := h.svc.LoginWithCookie(ctx, platform, req.Cookie)
	if err != nil {
		writeMusicAccountErr(c, err)
		return
	}
	pkg.OK(c, gin.H{
		"platform": platform,
		"profile":  profile,
	})
}

// writeMusicAccountErr 统一处理音源账号管理错误
func writeMusicAccountErr(c *gin.Context, err error) {
	switch {
	case errors.Is(err, service.ErrInvalidInput):
		pkg.BadRequest(c, musicAccountErrDetail(err, service.ErrInvalidInput, "请求参数非法"))
	case errors.Is(err, service.ErrMusicPlatformInvalid):
		pkg.BadRequest(c, "不支持的音源平台")
	case errors.Is(err, service.ErrMusicLoginTypeInvalid):
		pkg.BadRequest(c, "不支持的扫码登录方式")
	case errors.Is(err, service.ErrMusicQRKeyMissing):
		pkg.BadRequest(c, "缺少二维码 key")
	case errors.Is(err, service.ErrMusicCredentialInvalid):
		pkg.BadRequest(c, "Cookie 无效或已过期")
	case errors.Is(err, service.ErrUpstreamUnavailable):
		logrus.WithError(err).Warn("music account upstream error")
		pkg.Fail(c, http.StatusBadGateway, http.StatusBadGateway,
			musicAccountErrDetail(err, service.ErrUpstreamUnavailable, "上游服务暂不可用"))
	default:
		logrus.WithError(err).Error("music account operation failed")
		pkg.InternalError(c, "操作失败")
	}
}

// musicAccountErrDetail 去掉 error 包装前缀，得到可展示的具体原因
func musicAccountErrDetail(err, prefix error, fallback string) string {
	if err == nil {
		return fallback
	}
	msg := strings.TrimSpace(strings.TrimPrefix(err.Error(), prefix.Error()))
	msg = strings.TrimSpace(strings.TrimPrefix(msg, ":"))
	if msg == "" || msg == err.Error() {
		return fallback
	}
	return msg
}
