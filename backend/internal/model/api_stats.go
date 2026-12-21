package model

import "time"

// APICallRecord 中间件采集的单次接口调用（仅用于按天聚合，不落明细）
type APICallRecord struct {
	Time       time.Time
	Endpoint   string
	Method     string
	Status     int
	DurationMs int
}
