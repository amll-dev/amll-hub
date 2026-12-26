package service

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/repository"
	"github.com/redis/go-redis/v9"
	logrus "github.com/sirupsen/logrus"
	"gorm.io/gorm"
)

const (
	// lyricPlayMaxPerIdentityPerDay 同一用户/设备每天对同一首歌最多计数 3 次
	lyricPlayMaxPerIdentityPerDay = 3
	// lyricPlayMaxPerIPPerDay 匿名场景下同一 IP 每天对同一首歌的合计上限：
	// 保留设备号用于细分去重，同时防止换 X-Device-ID 绕过每设备 3 次限制无限刷榜
	lyricPlayMaxPerIPPerDay = 10
	lyricPlayBufferSize     = 4096
	lyricPlayFlushSize      = 500
	lyricPlayFlushEvery     = time.Second
	// lyricPlayRankingMax 排行榜只保留前 100 名
	lyricPlayRankingMax      = 100
	lyricPlayDefaultPageSize = 20
)

var lyricPlayZone = time.FixedZone("Asia/Shanghai", 8*3600)

// LyricPlayRankingItem 歌词播放排行项（字段与搜索命中对齐，前端可直接用于播放/查看）
type LyricPlayRankingItem struct {
	Rank                  int                 `json:"rank"`
	GroupID               int64               `json:"groupId"`
	SongID                int64               `json:"songId"`
	RawLyricFile          string              `json:"rawLyricFile"`
	MusicNames            []string            `json:"musicNames"`
	Artists               []string            `json:"artists"`
	Albums                []string            `json:"albums"`
	PlatformIds           map[string][]string `json:"platformIds"`
	PlayCount             int64               `json:"playCount"`
	WordCount             int                 `json:"wordCount"`
	LineCount             int                 `json:"lineCount"`
	CommitTimestamp       *int64              `json:"commitTimestamp,omitempty"`
	TtmlAuthorGithub      string              `json:"ttmlAuthorGithub,omitempty"`
	TtmlAuthorGithubLogin string              `json:"ttmlAuthorGithubLogin,omitempty"`
	TtmlAuthorUsername    string              `json:"ttmlAuthorUsername,omitempty"`
}

// LyricPlayRankingResult 歌词播放排行榜结果
type LyricPlayRankingResult struct {
	Period      string                 `json:"period"`
	RangeStart  string                 `json:"rangeStart,omitempty"`
	RangeEnd    string                 `json:"rangeEnd,omitempty"`
	Page        int                    `json:"page"`
	PageSize    int                    `json:"pageSize"`
	Total       int64                  `json:"total"`
	GeneratedAt time.Time              `json:"generatedAt"`
	Items       []LyricPlayRankingItem `json:"items"`
}

type lyricPlayEvent struct {
	GroupID int64
	Day     string
}

type lyricPlayAggKey struct {
	GroupID int64
	Day     string
}

// LyricPlayService 歌词播放量采集（异步批写 + 每日去重）与排行榜查询
type LyricPlayService struct {
	repo     *repository.LyricPlayRepo
	songRepo *repository.SongRepo
	redis    *redis.Client
	bindings *repository.GithubBindingRepo

	ch        chan lyricPlayEvent
	stopCh    chan struct{}
	doneCh    chan struct{}
	closeOnce sync.Once

	localMu     sync.Mutex
	localDay    string
	localCounts map[string]int
	// localIPCounts 匿名 IP 聚合计数（本地降级用）
	localIPCounts map[string]int
}

func NewLyricPlayService(
	repo *repository.LyricPlayRepo,
	songRepo *repository.SongRepo,
	redisClient *redis.Client,
	bindings *repository.GithubBindingRepo,
) *LyricPlayService {
	return &LyricPlayService{
		repo:     repo,
		songRepo: songRepo,
		redis:    redisClient,
		bindings: bindings,
		ch:       make(chan lyricPlayEvent, lyricPlayBufferSize),
		stopCh:   make(chan struct{}),
		doneCh:   make(chan struct{}),
	}
}

// Start 启动异步刷盘
func (s *LyricPlayService) Start() {
	go s.run()
}

// Close 停止采集并刷完缓冲区（应在 HTTP 服务关闭后调用）
func (s *LyricPlayService) Close() {
	s.closeOnce.Do(func() { close(s.stopCh) })
	<-s.doneCh
}

// RecordFetch 记录一次歌词获取。rawLyricFile 为 raw-lyrics 下的文件名；
// 用户已登录按用户 ID 去重，匿名按 IP + 设备号去重，每天每首最多 3 次。
func (s *LyricPlayService) RecordFetch(ctx context.Context, rawLyricFile, userID, deviceID, clientIP string) {
	rawLyricFile = strings.TrimSpace(rawLyricFile)
	if rawLyricFile == "" {
		return
	}
	recCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
	defer cancel()

	groupID, err := s.resolveGroupID(recCtx, rawLyricFile)
	if err != nil {
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			logrus.WithError(err).WithField("rawLyricFile", rawLyricFile).
				Warn("[lyric_play] resolve group id failed")
		}
		return
	}

	day := time.Now().In(lyricPlayZone).Format("2006-01-02")
	identity := lyricPlayIdentity(userID, deviceID, clientIP)
	if !s.allowPlay(recCtx, day, groupID, identity) {
		return
	}
	// 匿名访问追加每 IP 聚合上限：设备号仍参与身份去重，但换设备号不能无限刷
	if userID == "" && !s.allowAnonymousIP(recCtx, day, groupID, clientIP) {
		return
	}

	select {
	case s.ch <- lyricPlayEvent{GroupID: groupID, Day: day}:
	default:
		logrus.Warn("[lyric_play] buffer full, play event dropped")
	}
}

func lyricPlayIdentity(userID, deviceID, clientIP string) string {
	if userID != "" {
		return "u:" + userID
	}
	return "ip:" + clientIP + "|dev:" + strings.TrimSpace(deviceID)
}

func (s *LyricPlayService) resolveGroupID(ctx context.Context, rawLyricFile string) (int64, error) {
	cacheKey := "lyric_play:group:" + rawLyricFile
	if s.redis != nil {
		if cached, err := s.redis.Get(ctx, cacheKey).Result(); err == nil && cached != "" {
			if id, perr := strconv.ParseInt(cached, 10, 64); perr == nil && id > 0 {
				return id, nil
			}
		}
	}
	id, err := s.repo.GetGroupIDByRawLyricFile(ctx, rawLyricFile)
	if err != nil {
		return 0, err
	}
	if s.redis != nil {
		_ = s.redis.Set(ctx, cacheKey, strconv.FormatInt(id, 10), 10*time.Minute).Err()
	}
	return id, nil
}

// allowPlay 每日去重：Redis INCR（TTL 48h），Redis 异常时退化为进程内计数。
func (s *LyricPlayService) allowPlay(ctx context.Context, day string, groupID int64, identity string) bool {
	if s.redis != nil {
		key := fmt.Sprintf("lyric_play:dedup:%s:%d:%s", day, groupID, identity)
		pipe := s.redis.TxPipeline()
		incr := pipe.Incr(ctx, key)
		pipe.Expire(ctx, key, 48*time.Hour)
		if _, err := pipe.Exec(ctx); err == nil {
			return incr.Val() <= lyricPlayMaxPerIdentityPerDay
		} else {
			logrus.WithError(err).Warn("[lyric_play] redis dedup failed, fallback to local")
		}
	}
	return s.allowPlayLocal(day, groupID, identity)
}

// allowAnonymousIP 匿名播放量每 IP 聚合去重：与设备号维度的 3 次上限叠加生效。
func (s *LyricPlayService) allowAnonymousIP(ctx context.Context, day string, groupID int64, clientIP string) bool {
	if s.redis != nil {
		key := fmt.Sprintf("lyric_play:dedup_ip:%s:%d:%s", day, groupID, clientIP)
		pipe := s.redis.TxPipeline()
		incr := pipe.Incr(ctx, key)
		pipe.Expire(ctx, key, 48*time.Hour)
		if _, err := pipe.Exec(ctx); err == nil {
			return incr.Val() <= lyricPlayMaxPerIPPerDay
		} else {
			logrus.WithError(err).Warn("[lyric_play] redis ip dedup failed, fallback to local")
		}
	}
	return s.allowAnonymousIPLocal(day, groupID, clientIP)
}

func (s *LyricPlayService) allowAnonymousIPLocal(day string, groupID int64, clientIP string) bool {
	s.localMu.Lock()
	defer s.localMu.Unlock()
	if s.localDay != day || s.localCounts == nil {
		s.localDay = day
		s.localCounts = make(map[string]int)
		s.localIPCounts = make(map[string]int)
	}
	if s.localIPCounts == nil {
		s.localIPCounts = make(map[string]int)
	}
	if len(s.localIPCounts) > 200000 {
		s.localIPCounts = make(map[string]int)
	}
	key := strconv.FormatInt(groupID, 10) + ":" + clientIP
	s.localIPCounts[key]++
	return s.localIPCounts[key] <= lyricPlayMaxPerIPPerDay
}

func (s *LyricPlayService) allowPlayLocal(day string, groupID int64, identity string) bool {
	s.localMu.Lock()
	defer s.localMu.Unlock()
	if s.localDay != day || s.localCounts == nil {
		s.localDay = day
		s.localCounts = make(map[string]int)
		s.localIPCounts = make(map[string]int)
	}
	if len(s.localCounts) > 200000 {
		s.localCounts = make(map[string]int)
	}
	key := strconv.FormatInt(groupID, 10) + ":" + identity
	s.localCounts[key]++
	return s.localCounts[key] <= lyricPlayMaxPerIdentityPerDay
}

func (s *LyricPlayService) run() {
	defer close(s.doneCh)

	ticker := time.NewTicker(lyricPlayFlushEvery)
	defer ticker.Stop()

	batch := make([]lyricPlayEvent, 0, lyricPlayFlushSize)
	flush := func() {
		if len(batch) == 0 {
			return
		}
		events := batch
		batch = make([]lyricPlayEvent, 0, lyricPlayFlushSize)
		s.flush(events)
	}

	for {
		select {
		case ev := <-s.ch:
			batch = append(batch, ev)
			if len(batch) >= lyricPlayFlushSize {
				flush()
			}
		case <-ticker.C:
			flush()
		case <-s.stopCh:
			for {
				select {
				case ev := <-s.ch:
					batch = append(batch, ev)
					if len(batch) >= lyricPlayFlushSize {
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

func (s *LyricPlayService) flush(events []lyricPlayEvent) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	agg := make(map[lyricPlayAggKey]int64, len(events))
	for _, ev := range events {
		agg[lyricPlayAggKey(ev)]++
	}
	deltas := make([]repository.LyricPlayDelta, 0, len(agg))
	for k, count := range agg {
		deltas = append(deltas, repository.LyricPlayDelta{
			GroupID: k.GroupID,
			Day:     k.Day,
			Count:   count,
		})
	}
	if err := s.repo.Increment(ctx, deltas); err != nil {
		logrus.WithError(err).Warn("[lyric_play] flush plays failed")
	}
}

// CountsForFiles 批量查询歌词文件对应的总播放量；未知文件返回 0。
func (s *LyricPlayService) CountsForFiles(ctx context.Context, rawLyricFiles []string) (map[string]int64, error) {
	found, err := s.repo.GetCountsByRawLyricFiles(ctx, rawLyricFiles)
	if err != nil {
		return nil, err
	}
	out := make(map[string]int64, len(rawLyricFiles))
	for _, f := range rawLyricFiles {
		out[f] = found[f]
	}
	return out, nil
}

// CountForFile 查询单个歌词文件的总播放量
func (s *LyricPlayService) CountForFile(ctx context.Context, rawLyricFile string) (int64, error) {
	counts, err := s.CountsForFiles(ctx, []string{rawLyricFile})
	if err != nil {
		return 0, err
	}
	return counts[rawLyricFile], nil
}

// GetRanking 查询歌词播放排行榜（日/周/月/总榜，前 100 名）
func (s *LyricPlayService) GetRanking(ctx context.Context, period string, page, pageSize int) (*LyricPlayRankingResult, error) {
	period = normalizeLyricPlayPeriod(period)
	if page < 1 {
		page = 1
	}
	if page > 10000 {
		page = 10000
	}
	if pageSize < 1 {
		pageSize = lyricPlayDefaultPageSize
	}
	if pageSize > 100 {
		pageSize = 100
	}

	rangeStart, rangeEnd := lyricPlayPeriodRange(period, time.Now())
	totalPeriod := period == "total"
	offset := (page - 1) * pageSize
	limit := pageSize
	if limit > lyricPlayRankingMax-offset {
		limit = lyricPlayRankingMax - offset
	}
	if limit < 0 {
		limit = 0
	}

	total, rows, err := s.repo.GetRanking(ctx, totalPeriod, rangeStart, rangeEnd, limit, offset)
	if err != nil {
		return nil, err
	}

	items := make([]LyricPlayRankingItem, 0, len(rows))
	if len(rows) > 0 {
		songIDs := make([]int64, 0, len(rows))
		logins := make([]string, 0, len(rows))
		for _, row := range rows {
			songIDs = append(songIDs, row.SongID)
			if row.TtmlAuthorGithubLogin != "" {
				logins = append(logins, row.TtmlAuthorGithubLogin)
			}
		}
		artistsMap, err := s.songRepo.GetArtistsBySongIDs(ctx, songIDs)
		if err != nil {
			logrus.WithError(err).Warn("[lyric_play] load artists failed")
		}
		mappingsMap, err := s.songRepo.GetPlatformMappingsBySongIDs(ctx, songIDs)
		if err != nil {
			logrus.WithError(err).Warn("[lyric_play] load platform mappings failed")
		}
		usernameMap := map[string]string{}
		if s.bindings != nil && len(logins) > 0 {
			if resolved, rerr := s.bindings.MapUsernamesByGithubLogins(ctx, logins); rerr == nil {
				usernameMap = resolved
			} else {
				logrus.WithError(rerr).Warn("[lyric_play] resolve author usernames failed")
			}
		}

		for i, row := range rows {
			musicNames := []string(row.MusicName)
			if len(musicNames) == 0 {
				musicNames = []string{}
			}
			albums := []string(row.Album)
			if len(albums) == 0 {
				albums = []string{}
			}
			artists := make([]string, 0, len(artistsMap[row.SongID]))
			for _, a := range artistsMap[row.SongID] {
				artists = append(artists, a.Name)
			}
			platformIds := make(map[string][]string)
			for _, m := range mappingsMap[row.SongID] {
				platformIds[m.Platform] = append(platformIds[m.Platform], m.PlatformID)
			}
			authorUsername := ""
			if row.TtmlAuthorGithubLogin != "" {
				authorUsername = usernameMap[strings.ToLower(strings.TrimSpace(row.TtmlAuthorGithubLogin))]
			}
			items = append(items, LyricPlayRankingItem{
				Rank:                  offset + i + 1,
				GroupID:               row.GroupID,
				SongID:                row.SongID,
				RawLyricFile:          row.RawLyricFile,
				MusicNames:            musicNames,
				Artists:               artists,
				Albums:                albums,
				PlatformIds:           platformIds,
				PlayCount:             row.PlayCount,
				WordCount:             row.WordCount,
				LineCount:             row.LineCount,
				CommitTimestamp:       row.CommitTimestamp,
				TtmlAuthorGithub:      row.TtmlAuthorGithub,
				TtmlAuthorGithubLogin: row.TtmlAuthorGithubLogin,
				TtmlAuthorUsername:    authorUsername,
			})
		}
	}

	return &LyricPlayRankingResult{
		Period:      period,
		RangeStart:  rangeStart,
		RangeEnd:    rangeEnd,
		Page:        page,
		PageSize:    pageSize,
		Total:       total,
		GeneratedAt: time.Now(),
		Items:       items,
	}, nil
}

func normalizeLyricPlayPeriod(period string) string {
	switch period {
	case "day", "week", "month", "total":
		return period
	default:
		return "week"
	}
}

// lyricPlayPeriodRange 计算周期起止日期（Asia/Shanghai）；totals 模式返回空串。
func lyricPlayPeriodRange(period string, now time.Time) (string, string) {
	if period == "total" {
		return "", ""
	}
	local := now.In(lyricPlayZone)
	today := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, lyricPlayZone)
	end := today.Format("2006-01-02")
	var start time.Time
	switch period {
	case "day":
		start = today
	case "month":
		start = time.Date(today.Year(), today.Month(), 1, 0, 0, 0, 0, lyricPlayZone)
	default: // week：周一为一周起点
		offset := (int(today.Weekday()) + 6) % 7
		start = today.AddDate(0, 0, -offset)
	}
	return start.Format("2006-01-02"), end
}
