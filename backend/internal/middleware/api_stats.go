package middleware

import (
	"net/http"
	"time"
	"unicode/utf8"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/gin-gonic/gin"
)

const apiStatsMaxEndpointRunes = 120

func truncateRunes(s string, max int) string {
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	runes := []rune(s)
	return string(runes[:max])
}

// APIStatsRecorder 调用记录接收方（由 service.APIStatsService 实现）
type APIStatsRecorder interface {
	Record(rec model.APICallRecord)
}

// APIStats 词库相关接口调用采集中间件（仅挂在歌词搜索/获取等路由上，仅汇总计数，不记录 IP/UA/搜索词）
func APIStats(recorder APIStatsRecorder) gin.HandlerFunc {
	if recorder == nil {
		return func(c *gin.Context) { c.Next() }
	}
	return func(c *gin.Context) {
		start := time.Now()
		c.Next()

		status := c.Writer.Status()
		if status == 0 {
			status = http.StatusOK
		}
		endpoint := c.FullPath()
		if endpoint == "" {
			endpoint = c.Request.URL.Path
		}
		recorder.Record(model.APICallRecord{
			Time:       start,
			Endpoint:   truncateRunes(endpoint, apiStatsMaxEndpointRunes),
			Method:     c.Request.Method,
			Status:     status,
			DurationMs: int(time.Since(start).Milliseconds()),
		})
	}
}
