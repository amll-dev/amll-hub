package service

import (
	"context"
	"fmt"
	"time"

	logrus "github.com/sirupsen/logrus"
	"gorm.io/gorm"
)

// 每类投稿在主页最多展示的条数
const highlightItemLimit = 5

// PublicHighlightItem 公开主页「各类投稿」列表项
type PublicHighlightItem struct {
	ID       int64  `json:"id"`
	Title    string `json:"title"`
	Subtitle string `json:"subtitle"`
	// Slug 仅插件使用（plugin_key），用于拼接详情页链接
	Slug      string    `json:"slug,omitempty"`
	CreatedAt time.Time `json:"createdAt"`

	// 以下字段仅歌词投稿（且曲库中存在对应歌曲时）返回，供主页与 GitHub 歌词统一用富卡片展示
	RawLyricFile          string              `json:"rawLyricFile,omitempty"`
	MusicNames            []string            `json:"musicNames,omitempty"`
	Artists               []string            `json:"artists,omitempty"`
	Albums                []string            `json:"albums,omitempty"`
	PlatformIds           map[string][]string `json:"platformIds,omitempty"`
	WordCount             int                 `json:"wordCount,omitempty"`
	LineCount             int                 `json:"lineCount,omitempty"`
	CommitTimestamp       *int64              `json:"commitTimestamp,omitempty"`
	TtmlAuthorGithub      string              `json:"ttmlAuthorGithub,omitempty"`
	TtmlAuthorGithubLogin string              `json:"ttmlAuthorGithubLogin,omitempty"`
	TtmlAuthorUsername    string              `json:"ttmlAuthorUsername,omitempty"`
}

// PublicHighlightGroup 某一类投稿的聚合结果
type PublicHighlightGroup struct {
	Type  string                `json:"type"`
	Total int64                 `json:"total"`
	Items []PublicHighlightItem `json:"items"`
}

// PublicHighlights 主页各类投稿聚合；只包含有内容的类型
type PublicHighlights struct {
	Groups []PublicHighlightGroup `json:"groups"`
}

// UserHighlightService 公开主页的各类投稿聚合。
//
// 公开主页只展示已通过 / 已公开的内容：
// 歌词投稿 approved、每日推荐 approved、搜索IP approved、
// 歌词请愿 completed（已完成）、插件投稿 active（已上架）；
// 歌词占位本身没有审核状态，只展示公开的占位单。
type UserHighlightService struct {
	db *gorm.DB
}

// NewUserHighlightService 创建服务
func NewUserHighlightService(db *gorm.DB) *UserHighlightService {
	return &UserHighlightService{db: db}
}

// highlightRow 各类投稿查询的公共扫描结构（缺失列保持零值）
type highlightRow struct {
	ID        int64
	Title     string
	Artist    string
	Album     string
	Date      time.Time
	ItemCount int
	DoneCount int
	Summary   string
	PluginKey string
	CreatedAt time.Time
	Total     int64
}

// ListPublic 查询某用户各类型下已通过的投稿
func (s *UserHighlightService) ListPublic(ctx context.Context, username string) (*PublicHighlights, error) {
	groups := make([]PublicHighlightGroup, 0, 6)

	lyric, err := s.queryGroup(ctx, `
		SELECT id, title, artist, album, created_at, COUNT(*) OVER() AS total
		FROM submissions
		WHERE submitter = ? AND status = 'approved'
		ORDER BY created_at DESC
		LIMIT ?`, username, func(r highlightRow) PublicHighlightItem {
		return PublicHighlightItem{
			ID:        r.ID,
			Title:     r.Title,
			Subtitle:  joinNonEmpty(r.Artist, r.Album),
			CreatedAt: r.CreatedAt,
		}
	})
	if err != nil {
		return nil, err
	}
	if lyric != nil {
		// 补齐曲库字段，让网站歌词投稿与 GitHub 歌词使用同一套富卡片数据
		if err := s.enrichHighlightLyrics(ctx, lyric.Items); err != nil {
			logrus.WithError(err).Warn("enrich highlight lyric items failed")
		}
	}
	groups = appendGroup(groups, "lyric", lyric)

	daily, err := s.queryGroup(ctx, `
		SELECT id, song_name AS title, artist, date, created_at, COUNT(*) OVER() AS total
		FROM daily_recommendations
		WHERE submitter = ? AND status = 'approved'
		ORDER BY date DESC, created_at DESC
		LIMIT ?`, username, func(r highlightRow) PublicHighlightItem {
		return PublicHighlightItem{
			ID:        r.ID,
			Title:     r.Title,
			Subtitle:  joinNonEmpty(r.Artist, r.Date.Format("2006-01-02")),
			CreatedAt: r.Date,
		}
	})
	if err != nil {
		return nil, err
	}
	groups = appendGroup(groups, "daily", daily)

	searchIP, err := s.queryGroup(ctx, `
		SELECT id, title, created_at, COUNT(*) OVER() AS total
		FROM search_ip_submissions
		WHERE submitter = ? AND status = 'approved'
		ORDER BY created_at DESC
		LIMIT ?`, username, func(r highlightRow) PublicHighlightItem {
		return PublicHighlightItem{ID: r.ID, Title: r.Title, CreatedAt: r.CreatedAt}
	})
	if err != nil {
		return nil, err
	}
	groups = appendGroup(groups, "search_ip", searchIP)

	requests, err := s.queryGroup(ctx, `
		SELECT id, song_name AS title, artist, album, created_at, COUNT(*) OVER() AS total
		FROM lyric_requests
		WHERE requester_name = ? AND status = 'completed'
		ORDER BY created_at DESC
		LIMIT ?`, username, func(r highlightRow) PublicHighlightItem {
		return PublicHighlightItem{
			ID:        r.ID,
			Title:     r.Title,
			Subtitle:  joinNonEmpty(r.Artist, r.Album),
			CreatedAt: r.CreatedAt,
		}
	})
	if err != nil {
		return nil, err
	}
	groups = appendGroup(groups, "request", requests)

	placeholders, err := s.queryGroup(ctx, `
		SELECT id, title, item_count, done_count, created_at, COUNT(*) OVER() AS total
		FROM lyric_placeholders
		WHERE owner_name = ?
		ORDER BY created_at DESC
		LIMIT ?`, username, func(r highlightRow) PublicHighlightItem {
		return PublicHighlightItem{
			ID:        r.ID,
			Title:     r.Title,
			Subtitle:  fmt.Sprintf("已完成 %d/%d", r.DoneCount, r.ItemCount),
			CreatedAt: r.CreatedAt,
		}
	})
	if err != nil {
		return nil, err
	}
	groups = appendGroup(groups, "placeholder", placeholders)

	plugins, err := s.queryGroup(ctx, `
		SELECT id, name AS title, plugin_key, summary, created_at, COUNT(*) OVER() AS total
		FROM plugins
		WHERE owner_username = ? AND status = 'active'
		ORDER BY created_at DESC
		LIMIT ?`, username, func(r highlightRow) PublicHighlightItem {
		return PublicHighlightItem{
			ID:        r.ID,
			Title:     r.Title,
			Subtitle:  r.Summary,
			Slug:      r.PluginKey,
			CreatedAt: r.CreatedAt,
		}
	})
	if err != nil {
		return nil, err
	}
	groups = appendGroup(groups, "plugin", plugins)

	return &PublicHighlights{Groups: groups}, nil
}

// enrichHighlightLyrics 复用投稿列表的曲库补全逻辑，把歌曲/艺人/专辑/平台 ID
// 等字段挂到精选歌词项上，前端可统一渲染为富卡片。
func (s *UserHighlightService) enrichHighlightLyrics(
	ctx context.Context, items []PublicHighlightItem,
) error {
	if len(items) == 0 {
		return nil
	}
	feeds := make([]PublicFeedItem, len(items))
	for i := range items {
		feeds[i] = PublicFeedItem{Type: FeedTypeLyric, ID: items[i].ID, Title: items[i].Title}
	}
	if err := s.enrichLyricFeed(ctx, feeds); err != nil {
		return err
	}
	for i := range items {
		f := feeds[i]
		items[i].RawLyricFile = f.RawLyricFile
		items[i].MusicNames = f.MusicNames
		items[i].Artists = f.Artists
		items[i].Albums = f.Albums
		items[i].PlatformIds = f.PlatformIds
		items[i].WordCount = f.WordCount
		items[i].LineCount = f.LineCount
		items[i].CommitTimestamp = f.CommitTimestamp
		items[i].TtmlAuthorGithub = f.TtmlAuthorGithub
		items[i].TtmlAuthorGithubLogin = f.TtmlAuthorGithubLogin
		items[i].TtmlAuthorUsername = f.TtmlAuthorUsername
	}
	return nil
}

// queryGroup 执行单类查询并映射为分组；无数据时返回 nil
func (s *UserHighlightService) queryGroup(
	ctx context.Context,
	sql string,
	username string,
	mapRow func(highlightRow) PublicHighlightItem,
) (*PublicHighlightGroup, error) {
	rows, err := s.rawRows(ctx, sql, username)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, nil
	}

	items := make([]PublicHighlightItem, 0, len(rows))
	for _, r := range rows {
		items = append(items, mapRow(r))
	}
	return &PublicHighlightGroup{Total: rows[0].Total, Items: items}, nil
}

func (s *UserHighlightService) rawRows(ctx context.Context, sql, username string) ([]highlightRow, error) {
	var rows []highlightRow
	if err := s.db.WithContext(ctx).Raw(sql, username, highlightItemLimit).Scan(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func appendGroup(groups []PublicHighlightGroup, typ string, g *PublicHighlightGroup) []PublicHighlightGroup {
	if g == nil {
		return groups
	}
	g.Type = typ
	return append(groups, *g)
}

// joinNonEmpty 用「 · 」拼接非空字段
func joinNonEmpty(parts ...string) string {
	out := ""
	for _, p := range parts {
		if p == "" {
			continue
		}
		if out != "" {
			out += " · "
		}
		out += p
	}
	return out
}
