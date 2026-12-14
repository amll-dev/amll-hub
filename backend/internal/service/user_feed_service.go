package service

import (
	"context"
	"fmt"
	"strconv"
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

// maxFeedPage 页码上限：page 来自 URL，不设上限时 (page-1)*limit 会整数回绕成负数 OFFSET
const maxFeedPage = 10000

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
// 占位符约定：$1 = 类型，$2 = 状态，$3 = 语言；用户名与「是否本人」的编号由调用方给，
// 因为列表查询与总数统计的参数个数不同（列表还要带 limit/offset/分支上限）。
// 公开可见性：歌词/每日推荐/搜索IP 仅 approved、请愿仅 completed、插件仅 active；
// 歌词占位本身没有审核状态，按仓库现有的公开口径全部展示。
//
// tail 是追加到每个子查询末尾的排序 + 行数限制：先在各分支取前 (offset+limit) 行，
// 再在外层合并排序。UNION 结果的全局前 N 行必然来自各分支的前 N 行，
// 因此不用把该用户的全部投稿物化出来再排序。
func feedSelectParts(tail string, userParam, selfParam int) []string {
	branches := []string{
		`SELECT 'lyric'::text AS kind, id, title, artist, album,
		        ''::text AS extra, ''::text AS slug, status, language, created_at, updated_at
		   FROM submissions
		  WHERE submitter = {{user}} AND (status = 'approved' OR {{self}})`,
		`SELECT 'daily'::text AS kind, id, song_name AS title, artist, ''::text AS album,
		        COALESCE(to_char(date, 'YYYY-MM-DD'), '') AS extra, ''::text AS slug,
		        status, ''::text AS language, created_at, updated_at
		   FROM daily_recommendations
		  WHERE submitter = {{user}} AND (status = 'approved' OR {{self}})`,
		`SELECT 'search_ip'::text AS kind, id, title, ''::text AS artist, ''::text AS album,
		        ''::text AS extra, ''::text AS slug, status, ''::text AS language,
		        created_at, updated_at
		   FROM search_ip_submissions
		  WHERE submitter = {{user}} AND (status = 'approved' OR {{self}})`,
		`SELECT 'request'::text AS kind, id, song_name AS title, artist, album,
		        ''::text AS extra, ''::text AS slug, status, ''::text AS language,
		        created_at, updated_at
		   FROM lyric_requests
		  WHERE requester_name = {{user}} AND (status = 'completed' OR {{self}})`,
		`SELECT 'placeholder'::text AS kind, id, title, ''::text AS artist, ''::text AS album,
		        ('已完成 ' || COALESCE(done_count, 0)::text || '/' || COALESCE(item_count, 0)::text) AS extra,
		        ''::text AS slug, ''::text AS status, ''::text AS language, created_at, updated_at
		   FROM lyric_placeholders
		  WHERE owner_name = {{user}}`,
		`SELECT 'plugin'::text AS kind, id, name AS title, ''::text AS artist, ''::text AS album,
		        COALESCE(summary, '') AS extra, plugin_key AS slug, status, ''::text AS language,
		        created_at, updated_at
		   FROM plugins
		  WHERE owner_username = {{user}} AND (status = 'active' OR {{self}})`,
	}
	userPH := "$" + strconv.Itoa(userParam)
	selfPH := "$" + strconv.Itoa(selfParam)
	for i := range branches {
		branch := strings.ReplaceAll(branches[i], "{{user}}", userPH)
		branch = strings.ReplaceAll(branch, "{{self}}", selfPH)
		// 过滤必须放在分支内、排序与 LIMIT 之前：
		// 若先截断再过滤，某一类投稿里大量「不满足状态」的行会把满足条件的行挤出窗口，
		// 结果就会漏数据。UNION 的分支也必须加括号才能带 ORDER BY / LIMIT。
		branches[i] = "(" + fmt.Sprintf(
			`SELECT * FROM (%s) b
			  WHERE ($2 = '' OR b.status = $2)
			    AND ($3 = '' OR b.language = $3)
			 %s`,
			branch, tail,
		) + ")"
	}
	return branches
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
	if page > maxFeedPage {
		page = maxFeedPage
	}
	if limit < 1 || limit > 50 {
		limit = 20
	}
	offset := (page - 1) * limit

	orderClause := fmt.Sprintf("ORDER BY %s %s, id %s", orderCol, orderDir, orderDir)
	// 分支内只取前 offset+limit 行；合并后的全局前 N 行一定落在各分支前 N 行里
	parts := strings.Join(
		feedSelectParts(orderClause+" LIMIT $8", 6, 7), " UNION ALL",
	)

	sql := fmt.Sprintf(`
		SELECT kind, id, title, artist, album, extra, slug, status, created_at
		  FROM (%s) f
		 WHERE ($1 = '' OR kind = $1)
		   AND ($2 = '' OR status = $2)
		   AND ($3 = '' OR language = $3)
		 %s
		 LIMIT $4 OFFSET $5`,
		parts, orderClause)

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
	}
	if err := s.db.WithContext(ctx).
		Raw(sql, kind, status, language, limit, offset, username, isSelf, offset+limit).
		Scan(&rows).Error; err != nil {
		return nil, err
	}

	// 总数单独统计：合并结果已被分支上限截断，COUNT(*) OVER() 只能数到当前窗口
	countSQL := fmt.Sprintf(`
		SELECT COUNT(*)
		  FROM (%s) f
		 WHERE ($1 = '' OR kind = $1)
		   AND ($2 = '' OR status = $2)
		   AND ($3 = '' OR language = $3)`,
		strings.Join(feedSelectParts("", 4, 5), " UNION ALL"))
	var total int64
	if err := s.db.WithContext(ctx).
		Raw(countSQL, kind, status, language, username, isSelf).
		Scan(&total).Error; err != nil {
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

	return &PublicFeedList{Total: total, Items: items}, nil
}
