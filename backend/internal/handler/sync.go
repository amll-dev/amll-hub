package handler

import (
	"context"
	"crypto/subtle"
	"errors"
	"strings"

	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/service"
	"github.com/gin-gonic/gin"
	logrus "github.com/sirupsen/logrus"
)

// SyncHandler 同步相关 handler
type SyncHandler struct {
	svc *service.SyncService
	// triggerToken POST /sync 的共享密钥；为空表示该入口禁用
	triggerToken string
}

// SyncTokenHeader 外部触发同步时携带共享密钥的头
const SyncTokenHeader = "X-Sync-Token"

func NewSyncHandler(svc *service.SyncService, triggerToken string) *SyncHandler {
	return &SyncHandler{svc: svc, triggerToken: triggerToken}
}

// Trigger POST /api/v1/sync
// 触发同步任务。入口需要共享密钥：每次触发都会用服务端 GitHub Token 打一次上游，
// 公开可调会被脚本刷空配额、连带 CI 同步一起失败。
func (h *SyncHandler) Trigger(c *gin.Context) {
	if h.triggerToken == "" {
		logrus.Warn("POST /api/v1/sync 未配置 SYNC_TRIGGER_TOKEN / SERVICE_TOKEN，入口已禁用")
		pkg.Forbidden(c)
		return
	}
	got := c.GetHeader(SyncTokenHeader)
	if subtle.ConstantTimeCompare([]byte(got), []byte(h.triggerToken)) != 1 {
		if got == "" {
			logrus.Warnf("POST /api/v1/sync 缺少 %s 头（来自 %s）", SyncTokenHeader, c.ClientIP())
		} else {
			logrus.Warnf("POST /api/v1/sync 密钥不匹配（来自 %s）", c.ClientIP())
		}
		pkg.Forbidden(c)
		return
	}

	// triggered_by 默认 api，可由 header X-Triggered-By 覆盖（github_action / cron）
	triggeredBy := c.GetHeader("X-Triggered-By")
	if triggeredBy == "" {
		triggeredBy = "api"
	}
	triggeredBy = strings.ToLower(triggeredBy)
	switch triggeredBy {
	case "api", "cron", "github_action":
	default:
		triggeredBy = "api"
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	result, err := h.svc.TriggerSync(ctx, triggeredBy)
	if err != nil {
		if errors.Is(err, service.ErrUpstreamUnavailable) {
			writeUpstreamErr(c, err, "触发同步失败，上游服务不可用")
			return
		}
		logrus.WithError(err).Error("trigger sync failed")
		pkg.InternalError(c, "触发同步失败")
		return
	}

	pkg.OK(c, result)
}

// Status GET /api/v1/sync/status
func (h *SyncHandler) Status(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	result, err := h.svc.GetStatus(ctx)
	if err != nil {
		logrus.WithError(err).Error("get sync status failed")
		pkg.InternalError(c, "查询同步状态失败")
		return
	}

	pkg.OK(c, result)
}

// ReviewStatus GET /api/v1/manage/lexicon/status
// 审核中心词库状态：当前同步状态、上游最新 commit、最近同步历史
func (h *SyncHandler) ReviewStatus(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	result, err := h.svc.GetReviewStatus(ctx)
	if err != nil {
		logrus.WithError(err).Error("get lexicon status failed")
		pkg.InternalError(c, "查询词库状态失败")
		return
	}

	pkg.OK(c, result)
}

// TriggerFromReview POST /api/v1/manage/lexicon/sync
// 审核中心手动触发同步（审核员 / 超管）
func (h *SyncHandler) TriggerFromReview(c *gin.Context) {
	h.triggerFromReview(c, false)
}

// TriggerFullFromReview POST /api/v1/manage/lexicon/full-sync
// 审核中心手动触发全量同步（审核员 / 超管）
func (h *SyncHandler) TriggerFullFromReview(c *gin.Context) {
	h.triggerFromReview(c, true)
}

func (h *SyncHandler) triggerFromReview(c *gin.Context, full bool) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	triggeredBy := "manual"
	if full {
		triggeredBy = "manual_full"
	}

	var (
		result *service.TriggerSyncResult
		err    error
	)
	if full {
		result, err = h.svc.TriggerFullSync(ctx, triggeredBy)
	} else {
		result, err = h.svc.TriggerSync(ctx, triggeredBy)
	}
	if err != nil {
		if errors.Is(err, service.ErrUpstreamUnavailable) {
			writeUpstreamErr(c, err, "触发同步失败，上游服务不可用")
			return
		}
		logrus.WithError(err).Error("trigger sync from review failed")
		pkg.InternalError(c, "触发同步失败")
		return
	}

	pkg.OK(c, result)
}
