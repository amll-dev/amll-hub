package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/config"
	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
	"github.com/meilisearch/meilisearch-go"
	"github.com/redis/go-redis/v9"
	logrus "github.com/sirupsen/logrus"
	ttml "github.com/xiaowumin-mark/amll-ttml"
	"gorm.io/gorm"
)

// AMLL TTML API 兼容层
const (
	// AMLLLyricIDMask 53 位安全整数掩码 (2^53 - 1)
	AMLLLyricIDMask uint64 = 0x001F_FFFF_FFFF_FFFF
	// amllFNVOffset FNV-1a 64 位 offset basis
	amllFNVOffset uint64 = 0xcbf29ce484222325
	// amllFNVPrime FNV-1a 64 位质数
	amllFNVPrime uint64 = 0x100000001b3

	// amllLRCFetchConcurrency LrcLib 搜索逐条解析歌词的并发数
	amllLRCFetchConcurrency = 8
	// amllLRCCacheTTL 文件名与内容一一对应且不可变，格式化结果可长期缓存
	amllLRCCacheTTL = 7 * 24 * time.Hour
	// amllLrcLibMatchWindow LrcLib 模糊匹配时参与校验的候选数
	amllLrcLibMatchWindow = 20
)

// 歌词名称 / 歌手匹配档位（仅 LrcLib 模糊匹配用）
const (
	amllMatchNone = iota
	amllMatchLow
	amllMatchMedium
	amllMatchHigh
)

// AMLLLyricID 由歌词文件名生成 53 位歌词 ID。
// 算法与上游 amll-dev/amll-ttml-api 的 LyricId::from_filename 一致：
// 文件名做 FNV-1a 64 位哈希后按 53 位掩码截断。
func AMLLLyricID(filename string) int64 {
	hash := amllFNVOffset
	for i := 0; i < len(filename); i++ {
		hash ^= uint64(filename[i])
		hash *= amllFNVPrime
	}
	return int64(hash & AMLLLyricIDMask)
}

// AMLLMatchContext 歌词正文命中上下文
type AMLLMatchContext struct {
	Snippet string `json:"snippet,omitempty"`
}

// AMLLSongItem AMLL TTML API 的 SongItem 模型
type AMLLSongItem struct {
	ID              int64             `json:"id"`
	Filename        string            `json:"filename"`
	CreatedAt       int64             `json:"createdAt"`
	MusicNames      []string          `json:"musicNames"`
	ArtistNames     []string          `json:"artistNames"`
	AlbumNames      []string          `json:"albumNames"`
	NCMMusicIDs     []string          `json:"ncmMusicIds"`
	QQMusicIDs      []string          `json:"qqMusicIds"`
	AppleMusicIDs   []string          `json:"appleMusicIds"`
	SpotifyIDs      []string          `json:"spotifyIds"`
	ISRCs           []string          `json:"isrcs"`
	AuthorIDs       []string          `json:"authorIds"`
	AuthorUsernames []string          `json:"authorUsernames"`
	Lyrics          *string           `json:"lyrics,omitempty"`
	Format          *string           `json:"format,omitempty"`
	MatchContext    *AMLLMatchContext `json:"matchContext,omitempty"`
}

// AMLLPagination AMLL TTML API 的分页元信息
type AMLLPagination struct {
	Page       int   `json:"page"`
	PageSize   int   `json:"pageSize"`
	Total      int64 `json:"total"`
	TotalPages int64 `json:"totalPages"`
	HasMore    bool  `json:"hasMore"`
}

// AMLLSearchResult 原生搜索接口响应数据
type AMLLSearchResult struct {
	Items      []AMLLSongItem `json:"items"`
	Pagination AMLLPagination `json:"pagination"`
}

// AMLLSearchQuery 原生 / LrcLib 搜索参数。
// Q 与具体字段同时出现时按官方语义丢弃 Q。
type AMLLSearchQuery struct {
	Q              string
	MusicName      string
	ArtistName     string
	AlbumName      string
	LyricText      string
	AuthorID       string
	AuthorUsername string
	Page           int
	PageSize       int
}

// AMLLGetQuery 获取歌词参数。ID 优先于 Filename，Filename 优先于平台 ID。
type AMLLGetQuery struct {
	ID            int64
	HasID         bool
	Filename      string
	NCMMusicIDs   []string
	QQMusicIDs    []string
	AppleMusicIDs []string
	SpotifyIDs    []string
	ISRCs         []string
}

// AMLLLrcLibItem LrcLib 兼容响应模型
type AMLLLrcLibItem struct {
	ID           int64   `json:"id"`
	Name         string  `json:"name"`
	TrackName    string  `json:"trackName"`
	ArtistName   string  `json:"artistName"`
	AlbumName    string  `json:"albumName"`
	Duration     float64 `json:"duration"`
	Instrumental bool    `json:"instrumental"`
	PlainLyrics  *string `json:"plainLyrics"`
	SyncedLyrics *string `json:"syncedLyrics"`
	// RawLyricFile 原始歌词文件名（不参与序列化，供 handler 记录播放量）
	RawLyricFile string `json:"-"`
}

// amllFormattedLyrics TTML 转换出的纯文本 / LRC 歌词
type amllFormattedLyrics struct {
	PlainLyrics  *string `json:"plainLyrics"`
	SyncedLyrics *string `json:"syncedLyrics"`
	Duration     float64 `json:"duration"`
}

// AMLLAPIService AMLL TTML API 兼容服务
type AMLLAPIService struct {
	cfg      *config.Config
	meili    *meilisearch.Client
	songRepo *repository.SongRepo
	lyrics   *LyricsService
	redis    *redis.Client
}

func NewAMLLAPIService(
	cfg *config.Config,
	meiliClient *meilisearch.Client,
	songRepo *repository.SongRepo,
	lyricsSvc *LyricsService,
	redisClient *redis.Client,
) *AMLLAPIService {
	return &AMLLAPIService{
		cfg:      cfg,
		meili:    meiliClient,
		songRepo: songRepo,
		lyrics:   lyricsSvc,
		redis:    redisClient,
	}
}

// amllSearchRetrieveFields 搜索回捞字段（lyrics 仅用于生成 matchContext，不返回给客户端）
var amllSearchRetrieveFields = []string{
	"id",
	"musicNames",
	"artists",
	"albums",
	"platformIds_ncm",
	"platformIds_qq",
	"platformIds_spotify",
	"platformIds_apple",
	"rawLyricFile",
	"ttmlAuthorGithub",
	"ttmlAuthorGithubLogin",
	"lyricText",
}

// Search 执行歌词搜索，返回 SongItem 列表与分页元信息
func (s *AMLLAPIService) Search(ctx context.Context, query AMLLSearchQuery) (*AMLLSearchResult, error) {
	if query.Page < 1 {
		query.Page = 1
	}
	if query.PageSize < 1 {
		query.PageSize = 50
	}
	req := meilisearch.SearchRequest{
		Limit:                int64(query.PageSize),
		Offset:               int64((query.Page - 1) * query.PageSize),
		MatchingStrategy:     "all",
		AttributesToRetrieve: amllSearchRetrieveFields,
		AttributesToCrop:     []string{"lyricText"},
		CropLength:           60,
		CropMarker:           "...",
		HighlightPreTag:      "<mark>",
		HighlightPostTag:     "</mark>",
	}

	var terms []string
	var attributes []string
	hasOther := query.MusicName != "" || query.ArtistName != "" || query.AlbumName != "" ||
		query.LyricText != "" || query.AuthorID != "" || query.AuthorUsername != ""
	if query.Q != "" && !hasOther {
		terms = append(terms, query.Q)
		attributes = append(attributes, "musicNames", "artists", "albums", "lyricText")
	} else {
		if query.MusicName != "" {
			terms = append(terms, query.MusicName)
			attributes = append(attributes, "musicNames")
		}
		if query.ArtistName != "" {
			terms = append(terms, query.ArtistName)
			attributes = append(attributes, "artists")
		}
		if query.AlbumName != "" {
			terms = append(terms, query.AlbumName)
			attributes = append(attributes, "albums")
		}
		if query.LyricText != "" {
			terms = append(terms, query.LyricText)
			attributes = append(attributes, "lyricText")
		}
	}

	var filters []string
	if query.AuthorID != "" {
		filters = append(filters, fmt.Sprintf(`ttmlAuthorGithub = "%s"`, meiliEscape(query.AuthorID)))
	}
	if query.AuthorUsername != "" {
		filters = append(filters, fmt.Sprintf(`ttmlAuthorGithubLogin = "%s"`, meiliEscape(query.AuthorUsername)))
	}
	if len(filters) > 0 {
		req.Filter = strings.Join(filters, " AND ")
	}

	if len(terms) > 0 {
		req.Query = strings.Join(terms, " ")
		req.AttributesToSearchOn = amllUniqueStrings(attributes)
	} else {
		// 仅作者过滤：结果按提交时间倒序，与官方一致
		req.Sort = []string{"commitTimestamp:desc"}
	}

	index := s.meili.Index(s.cfg.MeiliSearch.Index)
	resp, err := index.Search(req.Query, &req)
	if err != nil {
		logrus.WithError(err).Warn("amll api: meilisearch search failed")
		return nil, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}

	items := make([]AMLLSongItem, 0, len(resp.Hits))
	for _, raw := range resp.Hits {
		hit := convertHit(raw)
		items = append(items, amllItemFromSearchHit(hit, query))
	}
	s.fillISRCs(ctx, items)

	total := resp.EstimatedTotalHits
	totalPages := int64(0)
	if query.PageSize > 0 {
		totalPages = (total + int64(query.PageSize) - 1) / int64(query.PageSize)
	}
	return &AMLLSearchResult{
		Items: items,
		Pagination: AMLLPagination{
			Page:       query.Page,
			PageSize:   query.PageSize,
			Total:      total,
			TotalPages: totalPages,
			HasMore:    int64(query.Page) < totalPages,
		},
	}, nil
}

// Get 按 id / filename / 平台 ID 获取单条歌词（含完整 TTML 内容）
func (s *AMLLAPIService) Get(ctx context.Context, query AMLLGetQuery) (*AMLLSongItem, error) {
	var (
		song *model.Song
		err  error
	)
	switch {
	case query.HasID:
		song, err = s.songRepo.GetByLyricID(ctx, query.ID)
	case query.Filename != "":
		song, err = s.songRepo.GetByRawLyricFile(ctx, query.Filename)
	default:
		song, err = s.songRepo.GetLatestByPlatformIDs(ctx, amllPlatformPairs(query), query.ISRCs)
	}
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrLyricNotFound
		}
		return nil, fmt.Errorf("query song: %w", err)
	}

	artists, err := s.songRepo.GetArtistsBySongID(ctx, song.ID)
	if err != nil {
		return nil, fmt.Errorf("query artists: %w", err)
	}
	mappings, err := s.songRepo.GetPlatformMappingsBySongID(ctx, song.ID)
	if err != nil {
		return nil, fmt.Errorf("query platform mappings: %w", err)
	}
	lyricsText, err := s.lyrics.ReadLyricText(ctx, song.RawLyricFile)
	if err != nil {
		if errors.Is(err, ErrLyricNotFound) {
			return nil, ErrLyricNotFound
		}
		return nil, fmt.Errorf("read lyric: %w", err)
	}

	item := amllItemFromSong(song, artists, mappings, &lyricsText)
	return &item, nil
}

// LrcLibSearch LrcLib 兼容搜索：返回裸数组，逐条附带解析后的歌词
func (s *AMLLAPIService) LrcLibSearch(ctx context.Context, query AMLLSearchQuery) ([]AMLLLrcLibItem, error) {
	result, err := s.Search(ctx, query)
	if err != nil {
		return nil, err
	}

	items := make([]AMLLLrcLibItem, len(result.Items))
	var wg sync.WaitGroup
	sem := make(chan struct{}, amllLRCFetchConcurrency)
	for i := range result.Items {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			formatted, formatErr := s.formattedLyrics(ctx, result.Items[i].Filename)
			if formatErr != nil {
				logrus.WithError(formatErr).
					WithField("filename", result.Items[i].Filename).
					Warn("amll api: format lyric for lrclib search failed")
			}
			items[i] = amllLrcLibItemFromSongItem(result.Items[i], formatted)
		}(i)
	}
	wg.Wait()
	return items, nil
}

// LrcLibGet LrcLib 模糊匹配：必须同时提供歌曲名与歌手名
func (s *AMLLAPIService) LrcLibGet(ctx context.Context, trackName, artistName, albumName string) (*AMLLLrcLibItem, error) {
	result, err := s.Search(ctx, AMLLSearchQuery{
		MusicName:  trackName,
		ArtistName: artistName,
		AlbumName:  albumName,
		Page:       1,
		PageSize:   amllLrcLibMatchWindow,
	})
	if err != nil {
		return nil, err
	}

	for _, item := range result.Items {
		// 与官方一致：匹配度过低的候选宁可 404，也不返回错误歌曲
		if !amllLyricMatchEnough(trackName, artistName, item) {
			continue
		}
		formatted, formatErr := s.formattedLyrics(ctx, item.Filename)
		if formatErr != nil {
			logrus.WithError(formatErr).
				WithField("filename", item.Filename).
				Warn("amll api: format lyric for lrclib get failed")
			continue
		}
		out := amllLrcLibItemFromSongItem(item, formatted)
		return &out, nil
	}
	return nil, ErrLyricNotFound
}

// LrcLibGetByID 通过歌词 ID 获取 LrcLib 兼容歌词
func (s *AMLLAPIService) LrcLibGetByID(ctx context.Context, id int64) (*AMLLLrcLibItem, error) {
	song, err := s.songRepo.GetByLyricID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrLyricNotFound
		}
		return nil, fmt.Errorf("query song: %w", err)
	}
	artists, err := s.songRepo.GetArtistsBySongID(ctx, song.ID)
	if err != nil {
		return nil, fmt.Errorf("query artists: %w", err)
	}
	formatted, err := s.formattedLyrics(ctx, song.RawLyricFile)
	if err != nil {
		if errors.Is(err, ErrLyricNotFound) {
			return nil, ErrLyricNotFound
		}
		return nil, fmt.Errorf("read lyric: %w", err)
	}

	item := amllItemFromSong(song, artists, nil, nil)
	out := amllLrcLibItemFromSongItem(item, formatted)
	return &out, nil
}

// formattedLyrics 读取 TTML 并转换为 LrcLib 需要的纯文本 / LRC 歌词。
// 文件名与内容一一对应且不可变，因此按文件名缓存格式化结果。
func (s *AMLLAPIService) formattedLyrics(ctx context.Context, filename string) (amllFormattedLyrics, error) {
	cacheKey := "amll:lrc:v1:" + filename
	if s.redis != nil {
		if data, err := s.redis.Get(ctx, cacheKey).Bytes(); err == nil {
			var cached amllFormattedLyrics
			if json.Unmarshal(data, &cached) == nil {
				return cached, nil
			}
		}
	}

	raw, err := s.lyrics.ReadLyricText(ctx, filename)
	if err != nil {
		return amllFormattedLyrics{}, err
	}
	formatted := formatAMLLLrc(raw)
	if s.redis != nil {
		if data, marshalErr := json.Marshal(formatted); marshalErr == nil {
			_ = s.redis.Set(ctx, cacheKey, data, amllLRCCacheTTL).Err()
		}
	}
	return formatted, nil
}

// fillISRCs 为搜索结果批量补齐 ISRC（MeiliSearch 索引不存 ISRC）
func (s *AMLLAPIService) fillISRCs(ctx context.Context, items []AMLLSongItem) {
	if len(items) == 0 {
		return
	}
	files := make([]string, 0, len(items))
	for _, item := range items {
		if item.Filename != "" {
			files = append(files, item.Filename)
		}
	}
	isrcMap, err := s.songRepo.GetISRCsByRawLyricFiles(ctx, files)
	if err != nil {
		logrus.WithError(err).Warn("amll api: batch load isrc failed")
		return
	}
	for i := range items {
		if isrc := isrcMap[items[i].Filename]; isrc != "" {
			items[i].ISRCs = []string{isrc}
		}
	}
}

// amllPlatformPairs 把各平台 ID 列表展开成 (platform, id) 约束
func amllPlatformPairs(query AMLLGetQuery) []repository.PlatformPair {
	pairs := make([]repository.PlatformPair, 0,
		len(query.NCMMusicIDs)+len(query.QQMusicIDs)+len(query.AppleMusicIDs)+len(query.SpotifyIDs))
	appendPairs := func(platform string, ids []string) {
		for _, id := range ids {
			if id == "" {
				continue
			}
			pairs = append(pairs, repository.PlatformPair{Platform: platform, PlatformID: id})
		}
	}
	appendPairs("ncm", query.NCMMusicIDs)
	appendPairs("qq", query.QQMusicIDs)
	appendPairs("apple", query.AppleMusicIDs)
	appendPairs("spotify", query.SpotifyIDs)
	return pairs
}

// amllItemFromSearchHit 用 MeiliSearch 文档构造 SongItem（搜索接口不返回歌词与 format）
func amllItemFromSearchHit(hit SearchHitResult, query AMLLSearchQuery) AMLLSongItem {
	item := AMLLSongItem{
		ID:              AMLLLyricID(hit.RawLyricFile),
		Filename:        hit.RawLyricFile,
		CreatedAt:       amllCreatedAtFromFilename(hit.RawLyricFile),
		MusicNames:      amllNonNilStrings(hit.MusicNames),
		ArtistNames:     amllNonNilStrings(hit.Artists),
		AlbumNames:      amllNonNilStrings(hit.Albums),
		NCMMusicIDs:     amllNonNilStrings(hit.PlatformIds["ncm"]),
		QQMusicIDs:      amllNonNilStrings(hit.PlatformIds["qq"]),
		AppleMusicIDs:   amllNonNilStrings(hit.PlatformIds["apple"]),
		SpotifyIDs:      amllNonNilStrings(hit.PlatformIds["spotify"]),
		ISRCs:           []string{},
		AuthorIDs:       amllSingleValue(hit.TtmlAuthorGithub),
		AuthorUsernames: amllSingleValue(hit.TtmlAuthorGithubLogin),
	}
	// 官方仅在关键字命中歌词正文时返回 matchContext
	if (query.LyricText != "" || query.Q != "") && strings.Contains(hit.LyricSnippet, "<mark>") {
		item.MatchContext = &AMLLMatchContext{Snippet: hit.LyricSnippet}
	}
	return item
}

// amllItemFromSong 用数据库记录构造完整 SongItem
func amllItemFromSong(
	song *model.Song,
	artists []model.Artist,
	mappings []model.PlatformMapping,
	lyricsText *string,
) AMLLSongItem {
	item := AMLLSongItem{
		ID:              AMLLLyricID(song.RawLyricFile),
		Filename:        song.RawLyricFile,
		CreatedAt:       amllCreatedAtFromFilename(song.RawLyricFile),
		MusicNames:      jsonStringArray(song.MusicName),
		ArtistNames:     artistNames(artists),
		AlbumNames:      jsonStringArray(song.Album),
		NCMMusicIDs:     []string{},
		QQMusicIDs:      []string{},
		AppleMusicIDs:   []string{},
		SpotifyIDs:      []string{},
		ISRCs:           amllSingleValue(song.ISRC),
		AuthorIDs:       amllSingleValue(song.TtmlAuthorGithub),
		AuthorUsernames: amllSingleValue(song.TtmlAuthorGithubLogin),
	}
	for _, mapping := range mappings {
		switch mapping.Platform {
		case "ncm":
			item.NCMMusicIDs = append(item.NCMMusicIDs, mapping.PlatformID)
		case "qq":
			item.QQMusicIDs = append(item.QQMusicIDs, mapping.PlatformID)
		case "apple":
			item.AppleMusicIDs = append(item.AppleMusicIDs, mapping.PlatformID)
		case "spotify":
			item.SpotifyIDs = append(item.SpotifyIDs, mapping.PlatformID)
		}
	}
	if lyricsText != nil {
		format := "ttml"
		item.Lyrics = lyricsText
		item.Format = &format
	}
	return item
}

// amllLrcLibItemFromSongItem 转换为 LrcLib 响应模型（名称只取第一个值）
func amllLrcLibItemFromSongItem(item AMLLSongItem, formatted amllFormattedLyrics) AMLLLrcLibItem {
	name := amllFirstValue(item.MusicNames)
	return AMLLLrcLibItem{
		ID:           item.ID,
		Name:         name,
		TrackName:    name,
		ArtistName:   amllFirstValue(item.ArtistNames),
		AlbumName:    amllFirstValue(item.AlbumNames),
		Duration:     formatted.Duration,
		Instrumental: false,
		PlainLyrics:  formatted.PlainLyrics,
		SyncedLyrics: formatted.SyncedLyrics,
		RawLyricFile: item.Filename,
	}
}

// formatAMLLLrc 把 TTML 转为纯文本与 LRC 歌词。
// 口径与官方 utils::ttml 一致：背景和声行以括号包裹，按开始时间排序（主行在前），
// 时长取所有行最大结束时间。
func formatAMLLLrc(rawTTML string) amllFormattedLyrics {
	parsed, err := ttml.ParseLyric(dedupeTransliterations(rawTTML))
	if err != nil {
		return amllFormattedLyrics{}
	}

	type lrcLine struct {
		start float64
		text  string
		isBG  bool
	}
	lines := make([]lrcLine, 0, len(parsed.LyricLines))
	maxEnd := 0.0
	for _, line := range parsed.LyricLines {
		if line.EndTime > maxEnd {
			maxEnd = line.EndTime
		}
		var text strings.Builder
		for _, word := range line.Words {
			text.WriteString(word.Word)
		}
		content := text.String()
		if content == "" {
			continue
		}
		if line.IsBG {
			content = "(" + content + ")"
		}
		lines = append(lines, lrcLine{start: line.StartTime, text: content, isBG: line.IsBG})
	}

	duration := maxEnd / 1000
	if len(lines) == 0 {
		return amllFormattedLyrics{Duration: duration}
	}

	sort.SliceStable(lines, func(i, j int) bool {
		if lines[i].start != lines[j].start {
			return lines[i].start < lines[j].start
		}
		return !lines[i].isBG && lines[j].isBG
	})

	plainParts := make([]string, 0, len(lines))
	syncedParts := make([]string, 0, len(lines))
	for _, line := range lines {
		plainParts = append(plainParts, line.text)
		syncedParts = append(syncedParts, formatAMLLLrcTimestamp(line.start)+" "+line.text)
	}
	plain := strings.Join(plainParts, "\n")
	synced := strings.Join(syncedParts, "\n")
	return amllFormattedLyrics{
		PlainLyrics:  &plain,
		SyncedLyrics: &synced,
		Duration:     duration,
	}
}

// formatAMLLLrcTimestamp 生成 LRC 时间戳 [mm:ss.cc]
func formatAMLLLrcTimestamp(startMs float64) string {
	ms := int64(math.Floor(startMs))
	if ms < 0 {
		ms = 0
	}
	totalSeconds := ms / 1000
	minutes := totalSeconds / 60
	seconds := totalSeconds % 60
	centiseconds := (ms % 1000) / 10
	return fmt.Sprintf("[%02d:%02d.%02d]", minutes, seconds, centiseconds)
}

// amllCreatedAtFromFilename 从文件名前缀解析条目创建时刻（Unix 毫秒）
func amllCreatedAtFromFilename(filename string) int64 {
	idx := strings.IndexByte(filename, '-')
	if idx <= 0 {
		return 0
	}
	timestamp, err := strconv.ParseInt(filename[:idx], 10, 64)
	if err != nil || timestamp < 0 {
		return 0
	}
	return timestamp
}

// amllLyricMatchEnough LrcLib 模糊匹配的最低要求：歌名与歌手都达到中等匹配
func amllLyricMatchEnough(trackName, artistName string, item AMLLSongItem) bool {
	return amllNameMatchLevel(trackName, item.MusicNames) >= amllMatchMedium &&
		amllArtistMatchLevel(artistName, item.ArtistNames) >= amllMatchMedium
}

// amllNameMatchLevel 歌名 / 专辑名匹配档位
func amllNameMatchLevel(query string, candidates []string) int {
	normalizedQuery := amllNormalizeName(query)
	if normalizedQuery == "" {
		return amllMatchNone
	}
	best := amllMatchNone
	for _, candidate := range candidates {
		normalized := amllNormalizeName(candidate)
		if normalized == "" {
			continue
		}
		if normalized == normalizedQuery {
			return amllMatchHigh
		}
		if strings.Contains(normalized, normalizedQuery) || strings.Contains(normalizedQuery, normalized) {
			if best < amllMatchHigh {
				best = amllMatchHigh
			}
			continue
		}
		similarity := amllLevenshteinSimilarity(normalizedQuery, normalized)
		switch {
		case similarity > 90:
			return amllMatchHigh
		case similarity > 80:
			if best < amllMatchHigh {
				best = amllMatchHigh
			}
		case similarity > 68:
			if best < amllMatchMedium {
				best = amllMatchMedium
			}
		case similarity > 55:
			if best < amllMatchLow {
				best = amllMatchLow
			}
		}
	}
	return best
}

// amllArtistMatchLevel 歌手匹配档位（按 Jaccard 相似度，与官方 compare_artists 口径一致）
func amllArtistMatchLevel(query string, candidates []string) int {
	queryArtists := amllSplitArtists(query)
	candidateArtists := make([]string, 0, len(candidates))
	for _, candidate := range candidates {
		candidateArtists = append(candidateArtists, amllSplitArtists(candidate)...)
	}
	if len(queryArtists) == 0 || len(candidateArtists) == 0 {
		return amllMatchNone
	}

	matched := 0
	for _, queryArtist := range queryArtists {
		if amllNameMatchLevel(queryArtist, candidateArtists) >= amllMatchMedium {
			matched++
		}
	}
	if matched == 0 {
		return amllNameMatchLevel(query, candidates)
	}
	union := len(queryArtists) + len(candidateArtists) - matched
	jaccard := float64(matched) / float64(union)
	switch {
	case jaccard >= 0.8:
		return amllMatchHigh
	case jaccard >= 0.6:
		return amllMatchHigh
	case jaccard >= 0.4:
		return amllMatchMedium
	case jaccard >= 0.15:
		return amllMatchLow
	}
	return amllMatchNone
}

// amllSplitArtists 拆分多歌手字符串
func amllSplitArtists(value string) []string {
	fields := strings.FieldsFunc(value, func(r rune) bool {
		switch r {
		case ',', '，', '/', '&', '、', ';', '；':
			return true
		}
		return false
	})
	out := make([]string, 0, len(fields))
	for _, field := range fields {
		field = strings.TrimSpace(field)
		if field != "" {
			out = append(out, field)
		}
	}
	if len(out) == 0 && strings.TrimSpace(value) != "" {
		out = append(out, strings.TrimSpace(value))
	}
	return out
}

// amllNormalizeName 归一化名称：小写、统一引号与括号、压缩空白
func amllNormalizeName(name string) string {
	replaced := strings.ToLower(strings.TrimSpace(name))
	replaced = strings.ReplaceAll(replaced, "’", "'")
	replaced = strings.ReplaceAll(replaced, "，", ",")
	replacer := strings.NewReplacer(
		"（", " (", "【", " (", "[", " (", "〔", " (",
		"）", ") ", "】", ") ", "]", ") ", "〕", ") ",
	)
	replaced = replacer.Replace(replaced)
	return strings.Join(strings.Fields(replaced), " ")
}

// amllLevenshteinSimilarity 归一化编辑距离相似度（百分比，0-100）
func amllLevenshteinSimilarity(a, b string) float64 {
	left, right := []rune(a), []rune(b)
	if len(left) == 0 || len(right) == 0 {
		return 0
	}
	maxLen := len(left)
	if len(right) > maxLen {
		maxLen = len(right)
	}
	minLen := len(left)
	if len(right) < minLen {
		minLen = len(right)
	}
	// 长度差过大时理论上限已低于最低门槛，直接剪枝
	if float64(minLen)/float64(maxLen)*100 < 55 {
		return 0
	}
	distance := amllLevenshtein(left, right)
	return (1 - float64(distance)/float64(maxLen)) * 100
}

// amllLevenshtein 计算 rune 级编辑距离
func amllLevenshtein(left, right []rune) int {
	previous := make([]int, len(right)+1)
	current := make([]int, len(right)+1)
	for j := 0; j <= len(right); j++ {
		previous[j] = j
	}
	for i := 1; i <= len(left); i++ {
		current[0] = i
		for j := 1; j <= len(right); j++ {
			cost := 1
			if left[i-1] == right[j-1] {
				cost = 0
			}
			current[j] = min3(
				current[j-1]+1,
				previous[j]+1,
				previous[j-1]+cost,
			)
		}
		previous, current = current, previous
	}
	return previous[len(right)]
}

func min3(a, b, c int) int {
	result := a
	if b < result {
		result = b
	}
	if c < result {
		result = c
	}
	return result
}

// amllUniqueStrings 去重并保持顺序
func amllUniqueStrings(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	out := make([]string, 0, len(values))
	for _, value := range values {
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		out = append(out, value)
	}
	return out
}

// amllNonNilStrings 保证 JSON 输出 [] 而不是 null
func amllNonNilStrings(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}

// amllSingleValue 单值字段转数组
func amllSingleValue(value string) []string {
	if strings.TrimSpace(value) == "" {
		return []string{}
	}
	return []string{value}
}

// amllFirstValue 取数组第一个值
func amllFirstValue(values []string) string {
	if len(values) == 0 {
		return ""
	}
	return values[0]
}
