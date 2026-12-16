package service

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
	logrus "github.com/sirupsen/logrus"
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
	UpdatedAt time.Time `json:"updatedAt"`

	// 以下字段仅歌词投稿（且曲库中存在对应歌曲时）返回，用于复用搜索卡片的展示与播放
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
		SELECT kind, id, title, artist, album, extra, slug, status, created_at, updated_at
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
		UpdatedAt time.Time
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
			UpdatedAt: r.UpdatedAt,
		})
	}
	if err := s.enrichLyricFeed(ctx, items); err != nil {
		logrus.WithError(err).Warn("enrich lyric feed items failed")
	}

	return &PublicFeedList{Total: total, Items: items}, nil
}

// enrichLyricFeed 为歌词投稿补充曲库歌曲信息（歌名/艺人/专辑/平台 ID/字数/作者），
// 使其在主页列表中可以按搜索结果的卡片样式展示与播放。
// 未通过审核或尚未进入曲库的投稿查不到歌曲，保持基础字段不变。
func (s *UserHighlightService) enrichLyricFeed(ctx context.Context, items []PublicFeedItem) error {
	ids := make([]int64, 0, len(items))
	for i := range items {
		if items[i].Type == FeedTypeLyric {
			ids = append(ids, items[i].ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}

	type fileRow struct {
		ID       int64  `gorm:"column:id"`
		FileName string `gorm:"column:file_name"`
	}
	var fileRows []fileRow
	if err := s.db.WithContext(ctx).
		Table("submissions").
		Select("id, file_name").
		Where("id IN ?", ids).
		Scan(&fileRows).Error; err != nil {
		return err
	}
	fileByID := make(map[int64]string, len(fileRows))
	files := make([]string, 0, len(fileRows))
	seenFile := make(map[string]struct{}, len(fileRows))
	for _, fr := range fileRows {
		if fr.FileName == "" {
			continue
		}
		fileByID[fr.ID] = fr.FileName
		if _, ok := seenFile[fr.FileName]; !ok {
			seenFile[fr.FileName] = struct{}{}
			files = append(files, fr.FileName)
		}
	}
	if len(files) == 0 {
		return nil
	}

	var songs []model.Song
	if err := s.db.WithContext(ctx).
		Where("raw_lyric_file IN ? AND is_deleted = false", files).
		Find(&songs).Error; err != nil {
		return err
	}
	songByFile := make(map[string]*model.Song, len(songs))
	songIDs := make([]int64, 0, len(songs))
	logins := make([]string, 0, len(songs))
	for i := range songs {
		songByFile[songs[i].RawLyricFile] = &songs[i]
		songIDs = append(songIDs, songs[i].ID)
		if songs[i].TtmlAuthorGithubLogin != "" {
			logins = append(logins, songs[i].TtmlAuthorGithubLogin)
		}
	}
	if len(songs) == 0 {
		return nil
	}

	songRepo := repository.NewSongRepo(s.db)
	artistsMap, err := songRepo.GetArtistsBySongIDs(ctx, songIDs)
	if err != nil {
		return err
	}
	mappingsMap, err := songRepo.GetPlatformMappingsBySongIDs(ctx, songIDs)
	if err != nil {
		return err
	}
	bindingMap := map[string]string{}
	if len(logins) > 0 {
		bindingMap, err = repository.NewGithubBindingRepo(s.db).MapUsernamesByGithubLogins(ctx, logins)
		if err != nil {
			logrus.WithError(err).Warn("resolve github usernames for feed failed")
		}
	}

	for i := range items {
		if items[i].Type != FeedTypeLyric {
			continue
		}
		file := fileByID[items[i].ID]
		song := songByFile[file]
		if song == nil {
			continue
		}
		item := &items[i]
		item.RawLyricFile = song.RawLyricFile
		item.MusicNames = append([]string(nil), song.MusicName...)
		item.Albums = append([]string(nil), song.Album...)
		artists := make([]string, 0, len(artistsMap[song.ID]))
		for _, artist := range artistsMap[song.ID] {
			artists = append(artists, artist.Name)
		}
		item.Artists = artists
		if mappings := mappingsMap[song.ID]; len(mappings) > 0 {
			platformIds := make(map[string][]string)
			for _, pm := range mappings {
				if pm.PlatformID == "" {
					continue
				}
				platformIds[pm.Platform] = append(platformIds[pm.Platform], pm.PlatformID)
			}
			if len(platformIds) > 0 {
				item.PlatformIds = platformIds
			}
		}
		item.WordCount = song.WordCount
		item.LineCount = song.LineCount
		item.CommitTimestamp = song.CommitTimestamp
		item.TtmlAuthorGithub = song.TtmlAuthorGithub
		item.TtmlAuthorGithubLogin = song.TtmlAuthorGithubLogin
		if song.TtmlAuthorGithubLogin != "" {
			item.TtmlAuthorUsername = bindingMap[strings.ToLower(strings.TrimSpace(song.TtmlAuthorGithubLogin))]
		}
	}
	return nil
}
