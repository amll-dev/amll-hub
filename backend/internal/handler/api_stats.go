package handler

import (
	"context"
	"strings"

	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/service"
	"github.com/gin-gonic/gin"
	logrus "github.com/sirupsen/logrus"
)

// APIStatsHandler 词库 API 调用统计 handler
type APIStatsHandler struct {
	svc *service.APIStatsService
}

func NewAPIStatsHandler(svc *service.APIStatsService) *APIStatsHandler {
	return &APIStatsHandler{svc: svc}
}

// Get GET /api/v1/manage/lexicon/api-stats?granularity=day|week|month|year（默认 month）
func (h *APIStatsHandler) Get(c *gin.Context) {
	granularity := strings.TrimSpace(c.DefaultQuery("granularity", "month"))
	switch granularity {
	case "day", "week", "month", "year":
	default:
		pkg.BadRequest(c, "granularity 仅支持 day / week / month / year")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	result, err := h.svc.GetStats(ctx, granularity)
	if err != nil {
		logrus.WithError(err).Error("get api call stats failed")
		pkg.InternalError(c, "查询 API 调用统计失败")
		return
	}
	pkg.OK(c, result)
}
