package service

import (
	"context"
	"fmt"
	"strings"
	"time"
)

// 主页「投稿」页支持的投稿类型，与前端筛选条一一对应
const (
	FeedTypeLyric       = "lyric"
	FeedTypeDaily       = "daily"
	FeedTypeSearchIP    = "search_ip"
	FeedTypeRequest     = "request"
	FeedTypePlaceholder = "placeholder"
	FeedTypePlugin      = "plugin"
)

var feedTypeSet = map[string]bool{
	FeedTypeLyric:       true,
	FeedTypeDaily:       true,
	FeedTypeSearchIP:    true,
	FeedTypeRequest:     true,
	FeedTypePlaceholder: true,
	FeedTypePlugin:      true,
}

// IsFeedType 判断是否为受支持的投稿类型
func IsFeedType(t string) bool { return feedTypeSet[t] }

// PublicFeedItem 主页投稿页的统一列表项（各类型共用同一结构）
type PublicFeedItem struct {
	Type      string    `json:"type"`
	ID        int64     `json:"id"`
	Title     string    `json:"title"`
	Subtitle  string    `json:"subtitle"`
	Slug      string    `json:"slug,omitempty"`
	Status    string    `json:"status"`
	CreatedAt time.Time `json:"createdAt"`
}

// PublicFeedList 统一投稿列表结果
type PublicFeedList struct {
	Total int64            `json:"total"`
	Items []PublicFeedItem `json:"items"`
}

// PublicFeedQuery 统一投稿列表查询参数
type PublicFeedQuery struct {
	// Type 为空表示全部类型
	Type     string
	Status   string
	Language string
	Sort     string
	Page     int
	Limit    int
}

// feedSelectParts 各类型投稿的 UNION 片段。
//
// 占位符约定：$6 = 用户名，$7 = 是否本人（本人可看到未公开状态）。
// 公开可见性：歌词/每日推荐/搜索IP 仅 approved、请愿仅 completed、插件仅 active；
// 歌词占位本身没有审核状态，按仓库现有的公开口径全部展示。
func feedSelectParts() []string {
	return []string{
		`SELECT 'lyric'::text AS kind, id, title, artist, album,
		        ''::text AS extra, ''::text AS slug, status, language, created_at, updated_at
		   FROM submissions
		  WHERE submitter = $6 AND (status = 'approved' OR $7)`,
		`SELECT 'daily'::text AS kind, id, song_name AS title, artist, ''::text AS album,
		        COALESCE(to_char(date, 'YYYY-MM-DD'), '') AS extra, ''::text AS slug,
		        status, ''::text AS language, created_at, updated_at
		   FROM daily_recommendations
		  WHERE submitter = $6 AND (status = 'approved' OR $7)`,
		`SELECT 'search_ip'::text AS kind, id, title, ''::text AS artist, ''::text AS album,
		        ''::text AS extra, ''::text AS slug, status, ''::text AS language,
		        created_at, updated_at
		   FROM search_ip_submissions
		  WHERE submitter = $6 AND (status = 'approved' OR $7)`,
		`SELECT 'request'::text AS kind, id, song_name AS title, artist, album,
		        ''::text AS extra, ''::text AS slug, status, ''::text AS language,
		        created_at, updated_at
		   FROM lyric_requests
		  WHERE requester_name = $6 AND (status = 'completed' OR $7)`,
		`SELECT 'placeholder'::text AS kind, id, title, ''::text AS artist, ''::text AS album,
		        ('已完成 ' || COALESCE(done_count, 0)::text || '/' || COALESCE(item_count, 0)::text) AS extra,
		        ''::text AS slug, ''::text AS status, ''::text AS language, created_at, updated_at
		   FROM lyric_placeholders
		  WHERE owner_name = $6`,
		`SELECT 'plugin'::text AS kind, id, name AS title, ''::text AS artist, ''::text AS album,
		        COALESCE(summary, '') AS extra, plugin_key AS slug, status, ''::text AS language,
		        created_at, updated_at
		   FROM plugins
		  WHERE owner_username = $6 AND (status = 'active' OR $7)`,
	}
}

// ListFeed 查询某用户的主页投稿列表（可按类型 / 状态 / 语言 / 排序筛选）。
func (s *UserHighlightService) ListFeed(
	ctx context.Context, username string, isSelf bool, q PublicFeedQuery,
) (*PublicFeedList, error) {
	kind := ""
	if IsFeedType(q.Type) {
		kind = q.Type
	}
	// 状态只有本人可见；访客只看公开内容
	status := ""
	if isSelf && q.Status != "" && q.Status != "all" {
		status = q.Status
	}
	language := q.Language
	if language == "others" {
		language = ""
	}

	orderCol := "created_at"
	if q.Sort == "updated" {
		orderCol = "updated_at"
	}
	orderDir := "DESC"
	if q.Sort == "oldest" {
		orderDir = "ASC"
	}

	page, limit := q.Page, q.Limit
	if page < 1 {
		page = 1
	}
	if limit < 1 || limit > 50 {
		limit = 20
	}

	sql := fmt.Sprintf(`
		SELECT kind, id, title, artist, album, extra, slug, status, created_at,
		       COUNT(*) OVER() AS total
		  FROM (%s) f
		 WHERE ($1 = '' OR kind = $1)
		   AND ($2 = '' OR status = $2)
		   AND ($3 = '' OR language = $3)
		 ORDER BY %s %s, id %s
		 LIMIT $4 OFFSET $5`,
		strings.Join(feedSelectParts(), " UNION ALL "), orderCol, orderDir, orderDir)

	var rows []struct {
		Kind      string
		ID        int64
		Title     string
		Artist    string
		Album     string
		Extra     string
		Slug      string
		Status    string
		CreatedAt time.Time
		Total     int64
	}
	if err := s.db.WithContext(ctx).
		Raw(sql, kind, status, language, limit, (page-1)*limit, username, isSelf).
		Scan(&rows).Error; err != nil {
		return nil, err
	}

	items := make([]PublicFeedItem, 0, len(rows))
	for _, r := range rows {
		items = append(items, PublicFeedItem{
			Type:      r.Kind,
			ID:        r.ID,
			Title:     r.Title,
			Subtitle:  joinNonEmpty(r.Artist, r.Album, r.Extra),
			Slug:      r.Slug,
			Status:    r.Status,
			CreatedAt: r.CreatedAt,
		})
	}

	var total int64
	if len(rows) > 0 {
		total = rows[0].Total
	}
	return &PublicFeedList{Total: total, Items: items}, nil
}
