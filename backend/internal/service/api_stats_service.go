package service

import (
	"context"
	"math"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
	logrus "github.com/sirupsen/logrus"
)

const (
	apiStatsDayBuckets   = 30
	apiStatsWeekBuckets  = 12
	apiStatsMonthBuckets = 12
	apiStatsYearBuckets  = 5
	apiStatsBufferSize   = 4096
	apiStatsFlushSize    = 500
	apiStatsFlushEvery   = time.Second
)

var apiStatsZone = time.FixedZone("Asia/Shanghai", 8*3600)

type apiStatsDailyKey struct {
	Day      string
	Endpoint string
	Method   string
}

// APIStatsService 词库接口调用采集（异步批写）与统计查询
type APIStatsService struct {
	repo *repository.APIStatsRepo

	ch        chan model.APICallRecord
	stopCh    chan struct{}
	doneCh    chan struct{}
	closeOnce sync.Once
	dropped   atomic.Int64
}

func NewAPIStatsService(repo *repository.APIStatsRepo) *APIStatsService {
	return &APIStatsService{
		repo:   repo,
		ch:     make(chan model.APICallRecord, apiStatsBufferSize),
		stopCh: make(chan struct{}),
		doneCh: make(chan struct{}),
	}
}

// Start 启动异步刷盘
func (s *APIStatsService) Start() {
	go s.run()
}

// Close 停止采集并刷完缓冲区（应在 HTTP 服务关闭后调用）
func (s *APIStatsService) Close() {
	s.closeOnce.Do(func() { close(s.stopCh) })
	<-s.doneCh
}

// Record 非阻塞记录一条调用；缓冲区满时丢弃，避免拖慢业务请求
func (s *APIStatsService) Record(rec model.APICallRecord) {
	if rec.Time.IsZero() {
		rec.Time = time.Now()
	}
	select {
	case s.ch <- rec:
	default:
		s.dropped.Add(1)
	}
}

func (s *APIStatsService) run() {
	defer close(s.doneCh)

	flushTicker := time.NewTicker(apiStatsFlushEvery)
	defer flushTicker.Stop()

	batch := make([]model.APICallRecord, 0, apiStatsFlushSize)
	flush := func() {
		if len(batch) == 0 {
			return
		}
		records := batch
		batch = make([]model.APICallRecord, 0, apiStatsFlushSize)
		s.flush(records)
	}

	for {
		select {
		case rec := <-s.ch:
			batch = append(batch, rec)
			if len(batch) >= apiStatsFlushSize {
				flush()
			}
		case <-flushTicker.C:
			flush()
		case <-s.stopCh:
			for {
				select {
				case rec := <-s.ch:
					batch = append(batch, rec)
					if len(batch) >= apiStatsFlushSize {
						flush()
					}
				default:
					flush()
					return
				}
			}
		}
	}
}

func (s *APIStatsService) flush(records []model.APICallRecord) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	deltas := make(map[apiStatsDailyKey]*repository.APICallDailyDelta)
	for _, r := range records {
		t := r.Time
		if t.IsZero() {
			t = time.Now()
		}
		day := t.In(apiStatsZone).Format("2006-01-02")
		key := apiStatsDailyKey{Day: day, Endpoint: r.Endpoint, Method: r.Method}
		d := deltas[key]
		if d == nil {
			d = &repository.APICallDailyDelta{Day: day, Endpoint: r.Endpoint, Method: r.Method}
			deltas[key] = d
		}
		d.TotalCount++
		switch {
		case r.Status >= 500:
			d.ServerErrors++
		case r.Status == 404:
			// 歌词接口 404 即无歌词（歌词不存在）
			d.ClientErrors++
			d.NotFoundCount++
		case r.Status >= 400:
			d.ClientErrors++
		default:
			d.SuccessCount++
		}
		if r.DurationMs > 0 {
			d.DurationMs += int64(r.DurationMs)
		}
	}

	list := make([]repository.APICallDailyDelta, 0, len(deltas))
	for _, d := range deltas {
		list = append(list, *d)
	}
	if err := s.repo.UpsertDailyStats(ctx, list); err != nil {
		logrus.WithError(err).Warn("写入 API 调用按天聚合失败")
	}
	if dropped := s.dropped.Swap(0); dropped > 0 {
		logrus.Warnf("API 调用统计缓冲区已满，丢弃 %d 条记录", dropped)
	}
}

// APIStatsOverview 概览指标
type APIStatsOverview struct {
	TodayCalls    int64   `json:"todayCalls"`
	TotalCalls    int64   `json:"totalCalls"`
	SuccessRate   float64 `json:"successRate"`
	AvgDurationMs float64 `json:"avgDurationMs"`
	NoLyricsCalls int64   `json:"noLyricsCalls"`
	NoLyricsRate  float64 `json:"noLyricsRate"`
}

// APIStatsTrendPoint 趋势桶（日 / 周 / 月 / 年）
type APIStatsTrendPoint struct {
	Date          string  `json:"date"`
	Calls         int64   `json:"calls"`
	Success       int64   `json:"success"`
	ClientErrors  int64   `json:"clientErrors"`
	ServerErrors  int64   `json:"serverErrors"`
	AvgDurationMs float64 `json:"avgDurationMs"`
}

// APIStatsEndpointStat 接口维度统计
type APIStatsEndpointStat struct {
	Method        string  `json:"method"`
	Endpoint      string  `json:"endpoint"`
	Calls         int64   `json:"calls"`
	SuccessRate   float64 `json:"successRate"`
	AvgDurationMs float64 `json:"avgDurationMs"`
	NoLyricsCalls int64   `json:"noLyricsCalls"`
	NoLyricsRate  float64 `json:"noLyricsRate"`
}

// APIStatsResponse 词库 API 调用统计响应
type APIStatsResponse struct {
	Granularity string                 `json:"granularity"`
	RangeStart  string                 `json:"rangeStart"`
	RangeEnd    string                 `json:"rangeEnd"`
	GeneratedAt string                 `json:"generatedAt"`
	Overview    APIStatsOverview       `json:"overview"`
	Trend       []APIStatsTrendPoint   `json:"trend"`
	Endpoints   []APIStatsEndpointStat `json:"endpoints"`
}

func round2(v float64) float64 { return math.Round(v*100) / 100 }
func round4(v float64) float64 { return math.Round(v*10000) / 10000 }

// GetStats 查询词库接口调用统计（granularity: day / week / month / year）
func (s *APIStatsService) GetStats(ctx context.Context, granularity string) (*APIStatsResponse, error) {
	switch granularity {
	case "day", "week", "month", "year":
	default:
		granularity = "month"
	}

	now := time.Now().In(apiStatsZone)
	todayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, apiStatsZone)

	var (
		startTime time.Time
		keys      []string
		keyOf     func(day string) string
	)
	switch granularity {
	case "day":
		startTime = todayStart.AddDate(0, 0, -(apiStatsDayBuckets - 1))
		keys = make([]string, 0, apiStatsDayBuckets)
		for i := 0; i < apiStatsDayBuckets; i++ {
			keys = append(keys, startTime.AddDate(0, 0, i).Format("2006-01-02"))
		}
		keyOf = func(day string) string { return day }
	case "week":
		// 周一为一周起点，展示含本周在内的近 12 周
		offset := (int(todayStart.Weekday()) + 6) % 7
		currentWeekStart := todayStart.AddDate(0, 0, -offset)
		startTime = currentWeekStart.AddDate(0, 0, -(apiStatsWeekBuckets-1)*7)
		keys = make([]string, 0, apiStatsWeekBuckets)
		for i := 0; i < apiStatsWeekBuckets; i++ {
			keys = append(keys, startTime.AddDate(0, 0, i*7).Format("2006-01-02"))
		}
		keyOf = func(day string) string {
			d, err := time.ParseInLocation("2006-01-02", day, apiStatsZone)
			if err != nil {
				return ""
			}
			off := (int(d.Weekday()) + 6) % 7
			return d.AddDate(0, 0, -off).Format("2006-01-02")
		}
	case "year":
		startTime = time.Date(now.Year()-apiStatsYearBuckets+1, 1, 1, 0, 0, 0, 0, apiStatsZone)
		keys = make([]string, 0, apiStatsYearBuckets)
		for i := 0; i < apiStatsYearBuckets; i++ {
			keys = append(keys, strconv.Itoa(startTime.Year()+i))
		}
		keyOf = func(day string) string {
			if len(day) < 4 {
				return ""
			}
			return day[:4]
		}
	default:
		// month：含本月在内的近 12 个月
		startTime = time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, apiStatsZone).AddDate(0, -(apiStatsMonthBuckets - 1), 0)
		keys = make([]string, 0, apiStatsMonthBuckets)
		for i := 0; i < apiStatsMonthBuckets; i++ {
			keys = append(keys, startTime.AddDate(0, i, 0).Format("2006-01"))
		}
		keyOf = func(day string) string {
			if len(day) < 7 {
				return ""
			}
			return day[:7]
		}
	}

	startDay := startTime.Format("2006-01-02")
	today := todayStart.Format("2006-01-02")

	dailyRows, err := s.repo.AggregateDaily(ctx, startDay, today)
	if err != nil {
		return nil, err
	}

	keyIdx := make(map[string]int, len(keys))
	for i, k := range keys {
		keyIdx[k] = i
	}
	trend := make([]APIStatsTrendPoint, len(keys))
	for i, k := range keys {
		trend[i].Date = k
	}
	durationSums := make([]int64, len(keys))
	notFoundSums := make([]int64, len(keys))
	var todayCalls int64
	for _, row := range dailyRows {
		if row.Day == today {
			todayCalls = row.Total
		}
		i, ok := keyIdx[keyOf(row.Day)]
		if !ok {
			continue
		}
		p := &trend[i]
		p.Calls += row.Total
		p.Success += row.Success
		p.ClientErrors += row.ClientErrors
		p.ServerErrors += row.ServerErrors
		durationSums[i] += row.DurationMs
		notFoundSums[i] += row.NotFound
	}

	var totalCalls, totalSuccess, totalDuration, totalNotFound int64
	for i := range trend {
		if trend[i].Calls > 0 {
			trend[i].AvgDurationMs = round2(float64(durationSums[i]) / float64(trend[i].Calls))
		}
		totalCalls += trend[i].Calls
		totalSuccess += trend[i].Success
		totalDuration += durationSums[i]
		totalNotFound += notFoundSums[i]
	}

	overview := APIStatsOverview{
		TodayCalls:    todayCalls,
		TotalCalls:    totalCalls,
		NoLyricsCalls: totalNotFound,
	}
	if totalCalls > 0 {
		overview.SuccessRate = round4(float64(totalSuccess) / float64(totalCalls))
		overview.AvgDurationMs = round2(float64(totalDuration) / float64(totalCalls))
		overview.NoLyricsRate = round4(float64(totalNotFound) / float64(totalCalls))
	}

	epRows, err := s.repo.AggregateEndpoints(ctx, startDay, today)
	if err != nil {
		return nil, err
	}
	endpoints := make([]APIStatsEndpointStat, 0, len(epRows))
	for _, r := range epRows {
		stat := APIStatsEndpointStat{
			Method:        r.Method,
			Endpoint:      r.Endpoint,
			Calls:         r.Calls,
			NoLyricsCalls: r.NotFound,
		}
		if r.Calls > 0 {
			stat.SuccessRate = round4(float64(r.Success) / float64(r.Calls))
			stat.AvgDurationMs = round2(float64(r.DurationMs) / float64(r.Calls))
			stat.NoLyricsRate = round4(float64(r.NotFound) / float64(r.Calls))
		}
		endpoints = append(endpoints, stat)
	}

	return &APIStatsResponse{
		Granularity: granularity,
		RangeStart:  startDay,
		RangeEnd:    today,
		GeneratedAt: now.Format(time.RFC3339),
		Overview:    overview,
		Trend:       trend,
		Endpoints:   endpoints,
	}, nil
}
