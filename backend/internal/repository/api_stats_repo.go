package repository

import (
	"context"

	"gorm.io/gorm"
)

// APIStatsRepo 词库接口调用统计仓储（仅按天聚合）
type APIStatsRepo struct {
	db *gorm.DB
}

func NewAPIStatsRepo(db *gorm.DB) *APIStatsRepo {
	return &APIStatsRepo{db: db}
}

// APICallDailyDelta 一次刷盘内按 (day, endpoint, method) 聚合出的增量
type APICallDailyDelta struct {
	Day           string
	Endpoint      string
	Method        string
	TotalCount    int64
	SuccessCount  int64
	ClientErrors  int64
	ServerErrors  int64
	NotFoundCount int64
	DurationMs    int64
}

// UpsertDailyStats 累加按天聚合计数
func (r *APIStatsRepo) UpsertDailyStats(ctx context.Context, deltas []APICallDailyDelta) error {
	if len(deltas) == 0 {
		return nil
	}
	const stmt = `
INSERT INTO api_call_daily_stats
    (day, endpoint, method, total_count, success_count, client_error_count, server_error_count, not_found_count, total_duration_ms)
VALUES (CAST(? AS DATE), ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (day, endpoint, method) DO UPDATE SET
    total_count        = api_call_daily_stats.total_count + EXCLUDED.total_count,
    success_count      = api_call_daily_stats.success_count + EXCLUDED.success_count,
    client_error_count = api_call_daily_stats.client_error_count + EXCLUDED.client_error_count,
    server_error_count = api_call_daily_stats.server_error_count + EXCLUDED.server_error_count,
    not_found_count    = api_call_daily_stats.not_found_count + EXCLUDED.not_found_count,
    total_duration_ms  = api_call_daily_stats.total_duration_ms + EXCLUDED.total_duration_ms`
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for _, d := range deltas {
			if err := tx.Exec(stmt,
				d.Day, d.Endpoint, d.Method,
				d.TotalCount, d.SuccessCount, d.ClientErrors, d.ServerErrors, d.NotFoundCount, d.DurationMs,
			).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

// APIStatsDailyRow 按天聚合查询结果
type APIStatsDailyRow struct {
	Day          string `gorm:"column:day"`
	Total        int64  `gorm:"column:total"`
	Success      int64  `gorm:"column:success"`
	ClientErrors int64  `gorm:"column:client_errors"`
	ServerErrors int64  `gorm:"column:server_errors"`
	NotFound     int64  `gorm:"column:not_found"`
	DurationMs   int64  `gorm:"column:duration_ms"`
}

// AggregateDaily 按天汇总日期区间内的调用数据
func (r *APIStatsRepo) AggregateDaily(ctx context.Context, startDay, endDay string) ([]APIStatsDailyRow, error) {
	var rows []APIStatsDailyRow
	err := r.db.WithContext(ctx).Raw(`
SELECT TO_CHAR(day, 'YYYY-MM-DD') AS day,
       COALESCE(SUM(total_count), 0)::bigint        AS total,
       COALESCE(SUM(success_count), 0)::bigint      AS success,
       COALESCE(SUM(client_error_count), 0)::bigint AS client_errors,
       COALESCE(SUM(server_error_count), 0)::bigint AS server_errors,
       COALESCE(SUM(not_found_count), 0)::bigint    AS not_found,
       COALESCE(SUM(total_duration_ms), 0)::bigint  AS duration_ms
FROM api_call_daily_stats
WHERE day BETWEEN CAST(? AS DATE) AND CAST(? AS DATE)
GROUP BY day
ORDER BY day`, startDay, endDay).Scan(&rows).Error
	return rows, err
}

// APIStatsEndpointRow 接口维度聚合查询结果
type APIStatsEndpointRow struct {
	Method       string `gorm:"column:method"`
	Endpoint     string `gorm:"column:endpoint"`
	Calls        int64  `gorm:"column:calls"`
	Success      int64  `gorm:"column:success"`
	ClientErrors int64  `gorm:"column:client_errors"`
	ServerErrors int64  `gorm:"column:server_errors"`
	NotFound     int64  `gorm:"column:not_found"`
	DurationMs   int64  `gorm:"column:duration_ms"`
}

// AggregateEndpoints 按接口汇总日期区间内的调用数据
func (r *APIStatsRepo) AggregateEndpoints(ctx context.Context, startDay, endDay string) ([]APIStatsEndpointRow, error) {
	var rows []APIStatsEndpointRow
	err := r.db.WithContext(ctx).Raw(`
SELECT method,
       endpoint,
       COALESCE(SUM(total_count), 0)::bigint        AS calls,
       COALESCE(SUM(success_count), 0)::bigint      AS success,
       COALESCE(SUM(client_error_count), 0)::bigint AS client_errors,
       COALESCE(SUM(server_error_count), 0)::bigint AS server_errors,
       COALESCE(SUM(not_found_count), 0)::bigint    AS not_found,
       COALESCE(SUM(total_duration_ms), 0)::bigint  AS duration_ms
FROM api_call_daily_stats
WHERE day BETWEEN CAST(? AS DATE) AND CAST(? AS DATE)
GROUP BY method, endpoint
ORDER BY calls DESC, endpoint ASC
LIMIT 100`, startDay, endDay).Scan(&rows).Error
	return rows, err
}
