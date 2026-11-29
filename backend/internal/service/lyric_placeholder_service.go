package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
	logrus "github.com/sirupsen/logrus"
	"gorm.io/gorm"
)

// ErrPlaceholderNotFound 歌词占位不存在
var ErrPlaceholderNotFound = errors.New("lyric placeholder not found")

const (
	// maxPlaceholderItems 单个占位最多包含的歌曲数
	maxPlaceholderItems = 50
	// maxPlaceholderFieldLen 歌名 / 歌手最大长度
	maxPlaceholderFieldLen = 255
	// maxPlaceholderTitleLen 自定义标题最大长度
	maxPlaceholderTitleLen = 200
	// maxPlaceholderNoteLen 备注最大长度
	maxPlaceholderNoteLen = 1000
	// placeholderListItemPreview 列表卡片里每个占位最多带回的条目前缀数
	placeholderListItemPreview = 5
	// placeholderMatchLimit 投稿时自动匹配返回的条目上限
	placeholderMatchLimit = 20
)

// PlaceholderItemInput 占位条目入参
type PlaceholderItemInput struct {
	ID       int64  `json:"id"`
	SongName string `json:"songName"`
	Artist   string `json:"artist"`
}

// CreatePlaceholderInput 创建 / 编辑占位入参
type CreatePlaceholderInput struct {
	Title string                 `json:"title"`
	Note  string                 `json:"note"`
	Items []PlaceholderItemInput `json:"items"`
}

// LyricPlaceholderListParams 占位列表查询参数
type LyricPlaceholderListParams struct {
	Status   string
	Keyword  string
	Mine     string
	Page     int
	PageSize int
}

// PlaceholderItem 占位条目 DTO
type PlaceholderItem struct {
	model.LyricPlaceholderItem
	Completed bool  `json:"completed"`
	LinkCount int64 `json:"linkCount"`
	// SubmissionStatus 最近一条关联投稿的审核状态，无关联时为空
	SubmissionStatus string `json:"submissionStatus"`
}

// PlaceholderLinkItem 占位详情里展示的关联投稿
type PlaceholderLinkItem struct {
	ItemID           int64     `json:"itemId"`
	PlaceholderID    int64     `json:"placeholderId"`
	PlaceholderTitle string    `json:"placeholderTitle"`
	SongName         string    `json:"songName"`
	Artist           string    `json:"artist"`
	SubmissionID     int64     `json:"submissionId"`
	SubmissionTitle  string    `json:"submissionTitle"`
	Submitter        string    `json:"submitter"`
	Status           string    `json:"status"`
	LinkedAt         time.Time `json:"linkedAt"`
}

// LyricPlaceholderView 占位 DTO
type LyricPlaceholderView struct {
	model.LyricPlaceholder
	Items    []PlaceholderItem     `json:"items"`
	Links    []PlaceholderLinkItem `json:"links,omitempty"`
	Timeline []TimelineEvent       `json:"timeline,omitempty"`
	// Comments 详情页评论（列表接口不返回）
	Comments []PlaceholderCommentItem `json:"comments,omitempty"`
}

// PlaceholderCommentItem 占位评论条目
type PlaceholderCommentItem struct {
	ID          int64     `json:"id"`
	UserName    string    `json:"userName"`
	DisplayName string    `json:"displayName"`
	Avatar      string    `json:"avatar"`
	Content     string    `json:"content"`
	CreatedAt   time.Time `json:"createdAt"`
}

// LyricPlaceholderListResult 占位列表结果
type LyricPlaceholderListResult struct {
	Items    []LyricPlaceholderView `json:"items"`
	Total    int64                  `json:"total"`
	Page     int                    `json:"page"`
	PageSize int                    `json:"pageSize"`
}

// PlaceholderMatchItem 投稿时匹配到的占位条目
type PlaceholderMatchItem struct {
	PlaceholderID    int64  `json:"placeholderId"`
	PlaceholderTitle string `json:"placeholderTitle"`
	ItemID           int64  `json:"itemId"`
	SongName         string `json:"songName"`
	Artist           string `json:"artist"`
}

// LyricPlaceholderService 歌词制作占位业务逻辑
type LyricPlaceholderService struct {
	repo     *repository.LyricPlaceholderRepo
	links    *repository.PlaceholderLinkRepo
	activity *repository.LyricActivityRepo
}

// NewLyricPlaceholderService 创建 LyricPlaceholderService
func NewLyricPlaceholderService(
	repo *repository.LyricPlaceholderRepo,
	links *repository.PlaceholderLinkRepo,
	activity *repository.LyricActivityRepo,
) *LyricPlaceholderService {
	return &LyricPlaceholderService{repo: repo, links: links, activity: activity}
}

// normalizePlaceholderItems 清洗条目：去空白、去重（同歌名 + 歌手）、校验必填与长度
func normalizePlaceholderItems(items []PlaceholderItemInput) ([]PlaceholderItemInput, error) {
	out := make([]PlaceholderItemInput, 0, len(items))
	seen := make(map[string]bool, len(items))
	for _, it := range items {
		song := strings.TrimSpace(it.SongName)
		artist := strings.TrimSpace(it.Artist)
		// 完全空白的行视为用户没填，直接忽略
		if song == "" && artist == "" {
			continue
		}
		no := len(out) + 1
		if song == "" {
			return nil, invalidInput("第 %d 首歌缺少歌曲名称", no)
		}
		if artist == "" {
			return nil, invalidInput("第 %d 首歌缺少歌手", no)
		}
		if len([]rune(song)) > maxPlaceholderFieldLen || len([]rune(artist)) > maxPlaceholderFieldLen {
			return nil, invalidInput("歌曲名称、歌手长度不能超过 %d 个字符", maxPlaceholderFieldLen)
		}
		key := strings.ToLower(song) + "\x00" + strings.ToLower(artist)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, PlaceholderItemInput{
			ID:       it.ID,
			SongName: song,
			Artist:   artist,
		})
	}
	if len(out) == 0 {
		return nil, invalidInput("请至少填写一首歌曲")
	}
	if len(out) > maxPlaceholderItems {
		return nil, invalidInput("单个占位最多包含 %d 首歌", maxPlaceholderItems)
	}
	return out, nil
}

// placeholderTitle 未填标题时用歌曲名生成
func placeholderTitle(raw string, items []PlaceholderItemInput) string {
	if title := strings.TrimSpace(raw); title != "" {
		return title
	}
	if len(items) == 1 {
		return items[0].SongName
	}
	names := make([]string, 0, 2)
	for i := 0; i < len(items) && i < 2; i++ {
		names = append(names, items[i].SongName)
	}
	return fmt.Sprintf("%s 等 %d 首", strings.Join(names, "、"), len(items))
}

func (in *CreatePlaceholderInput) normalizeItems() ([]PlaceholderItemInput, string, error) {
	items, err := normalizePlaceholderItems(in.Items)
	if err != nil {
		return nil, "", err
	}
	title := placeholderTitle(in.Title, items)
	if len([]rune(title)) > maxPlaceholderTitleLen {
		return nil, "", invalidInput("标题长度不能超过 %d 个字符", maxPlaceholderTitleLen)
	}
	note := strings.TrimSpace(in.Note)
	if len([]rune(note)) > maxPlaceholderNoteLen {
		return nil, "", invalidInput("备注长度不能超过 %d 个字符", maxPlaceholderNoteLen)
	}
	return items, note, nil
}

// List 占位列表
func (s *LyricPlaceholderService) List(
	ctx context.Context, params LyricPlaceholderListParams,
) (*LyricPlaceholderListResult, error) {
	page := params.Page
	if page <= 0 {
		page = 1
	}
	pageSize := params.PageSize
	if pageSize <= 0 {
		pageSize = defaultPageSize
	}
	if pageSize > maxPageSize {
		pageSize = maxPageSize
	}
	status := params.Status
	if status != model.LyricPlaceholderOpen && status != model.LyricPlaceholderClosed {
		status = ""
	}

	list, total, err := s.repo.List(ctx, repository.LyricPlaceholderFilter{
		Status:  status,
		Keyword: params.Keyword,
		Owner:   params.Mine,
		Offset:  (page - 1) * pageSize,
		Limit:   pageSize,
	})
	if err != nil {
		return nil, fmt.Errorf("查询占位列表失败: %w", err)
	}
	views, err := s.enrich(ctx, list, placeholderListItemPreview)
	if err != nil {
		return nil, err
	}
	return &LyricPlaceholderListResult{
		Items:    views,
		Total:    total,
		Page:     page,
		PageSize: pageSize,
	}, nil
}

// Get 占位详情（关联投稿与时间线对所有访客可见）
func (s *LyricPlaceholderService) Get(
	ctx context.Context, id int64,
) (*LyricPlaceholderView, error) {
	ph, err := s.repo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrPlaceholderNotFound
		}
		return nil, fmt.Errorf("查询占位失败: %w", err)
	}
	views, err := s.enrich(ctx, []model.LyricPlaceholder{*ph}, 0)
	if err != nil {
		return nil, err
	}
	rows, err := s.links.ListDetailByPlaceholder(ctx, ph.ID)
	if err != nil {
		return nil, fmt.Errorf("查询占位关联失败: %w", err)
	}
	links := make([]PlaceholderLinkItem, 0, len(rows))
	for _, row := range rows {
		links = append(links, PlaceholderLinkItem{
			ItemID:           row.ItemID,
			PlaceholderID:    row.PlaceholderID,
			PlaceholderTitle: row.PlaceholderTitle,
			SongName:         row.SongName,
			Artist:           row.Artist,
			SubmissionID:     row.SubmissionID,
			SubmissionTitle:  row.SubmissionTitle,
			Submitter:        row.Submitter,
			Status:           row.Status,
			LinkedAt:         row.LinkedAt,
		})
	}
	views[0].Links = links
	var activity []model.LyricActivityEvent
	if s.activity != nil {
		activity, err = s.activity.ListByTarget(ctx, model.LyricActivityPlaceholder, ph.ID)
		if err != nil {
			logrus.WithError(err).WithField("placeholder_id", ph.ID).Warn("load placeholder activity failed")
		}
	}
	views[0].Timeline = buildPlaceholderTimeline(ph, rows, activity)
	// 评论随详情一起返回，前端无需再发一次请求
	if comments, err := s.repo.ListComments(ctx, ph.ID, maxCommentsShown); err != nil {
		logrus.WithError(err).WithField("placeholder_id", ph.ID).Warn("load placeholder comments failed")
	} else {
		views[0].Comments = mapPlaceholderComments(comments)
	}
	return &views[0], nil
}

// Create 创建占位
func (s *LyricPlaceholderService) Create(
	ctx context.Context, user *LyricRequestUser, in *CreatePlaceholderInput,
) (int64, error) {
	items, note, err := in.normalizeItems()
	if err != nil {
		return 0, err
	}
	modelItems := make([]model.LyricPlaceholderItem, 0, len(items))
	for _, it := range items {
		modelItems = append(modelItems, model.LyricPlaceholderItem{
			SongName: it.SongName,
			Artist:   it.Artist,
		})
	}
	ph := &model.LyricPlaceholder{
		Title:     placeholderTitle(in.Title, items),
		Note:      note,
		Status:    model.LyricPlaceholderOpen,
		OwnerName: user.Name,
		OwnerInfo: user.info(),
		ItemCount: len(modelItems),
	}
	if err := s.repo.CreateWithItems(ctx, ph, modelItems); err != nil {
		return 0, fmt.Errorf("创建占位失败: %w", err)
	}
	return ph.ID, nil
}

// Update 编辑占位（仅创建者、仅开放状态）
func (s *LyricPlaceholderService) Update(
	ctx context.Context, id int64, user *LyricRequestUser, in *CreatePlaceholderInput,
) error {
	ph, err := s.repo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrPlaceholderNotFound
		}
		return fmt.Errorf("查询占位失败: %w", err)
	}
	if ph.OwnerName != user.Name {
		return ErrForbidden
	}
	if ph.Status != model.LyricPlaceholderOpen {
		return invalidInput("占位已关闭，无法编辑")
	}

	items, note, err := in.normalizeItems()
	if err != nil {
		return err
	}
	if err := s.repo.UpdateFields(ctx, id, map[string]any{
		"title": placeholderTitle(in.Title, items),
		"note":  note,
	}); err != nil {
		return fmt.Errorf("更新占位失败: %w", err)
	}

	modelItems := make([]model.LyricPlaceholderItem, 0, len(items))
	for _, it := range items {
		modelItems = append(modelItems, model.LyricPlaceholderItem{
			ID:       it.ID,
			SongName: it.SongName,
			Artist:   it.Artist,
		})
	}
	if err := s.repo.ReplaceItems(ctx, id, modelItems); err != nil {
		return fmt.Errorf("更新占位条目失败: %w", err)
	}
	if s.activity != nil {
		if err := s.activity.Add(ctx, &model.LyricActivityEvent{
			TargetType: model.LyricActivityPlaceholder,
			TargetID:   id,
			EventType:  model.LyricEventEdited,
			ActorName:  user.Name,
			ActorInfo:  user.info(),
		}); err != nil {
			logrus.WithError(err).WithField("placeholder_id", id).Warn("record placeholder edit event failed")
		}
	}
	return syncPlaceholderStatus(ctx, s.repo, id)
}

// Close 创建者手动关闭占位
func (s *LyricPlaceholderService) Close(
	ctx context.Context, id int64, user *LyricRequestUser,
) error {
	ph, err := s.repo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrPlaceholderNotFound
		}
		return fmt.Errorf("查询占位失败: %w", err)
	}
	if ph.OwnerName != user.Name {
		return ErrForbidden
	}
	if ph.Status == model.LyricPlaceholderClosed {
		return invalidInput("占位已关闭")
	}
	return s.repo.SetClosed(ctx, id, model.PlaceholderCloseManual, time.Now())
}

// Delete 创建者删除占位
func (s *LyricPlaceholderService) Delete(
	ctx context.Context, id int64, user *LyricRequestUser,
) error {
	ph, err := s.repo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrPlaceholderNotFound
		}
		return fmt.Errorf("查询占位失败: %w", err)
	}
	if ph.OwnerName != user.Name {
		return ErrForbidden
	}
	return s.repo.Delete(ctx, id)
}

// Match 投稿时按歌名 + 歌手匹配开放占位中尚未完成的条目
func (s *LyricPlaceholderService) Match(
	ctx context.Context, songName, artist string,
) ([]PlaceholderMatchItem, error) {
	song := strings.TrimSpace(songName)
	art := strings.TrimSpace(artist)
	out := make([]PlaceholderMatchItem, 0)
	// 歌名缺失时无法匹配；歌手缺失时只按歌名匹配
	if song == "" {
		return out, nil
	}
	rows, err := s.repo.MatchItems(ctx, song, art, placeholderMatchLimit)
	if err != nil {
		return nil, fmt.Errorf("匹配占位失败: %w", err)
	}
	for _, row := range rows {
		out = append(out, PlaceholderMatchItem{
			PlaceholderID:    row.PlaceholderID,
			PlaceholderTitle: row.PlaceholderTitle,
			ItemID:           row.ItemID,
			SongName:         row.SongName,
			Artist:           row.Artist,
		})
	}
	return out, nil
}

// ListComments 占位评论列表
func (s *LyricPlaceholderService) ListComments(
	ctx context.Context, id int64,
) ([]PlaceholderCommentItem, error) {
	if _, err := s.repo.GetByID(ctx, id); err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrPlaceholderNotFound
		}
		return nil, fmt.Errorf("查询占位失败: %w", err)
	}
	comments, err := s.repo.ListComments(ctx, id, maxCommentsShown)
	if err != nil {
		return nil, fmt.Errorf("查询占位评论失败: %w", err)
	}
	return mapPlaceholderComments(comments), nil
}

// AddComment 发表占位评论
func (s *LyricPlaceholderService) AddComment(
	ctx context.Context, id int64, user *LyricRequestUser, content string,
) (*PlaceholderCommentItem, error) {
	text := strings.TrimSpace(content)
	if text == "" {
		return nil, invalidInput("评论内容不能为空")
	}
	if len([]rune(text)) > maxCommentLen {
		return nil, invalidInput("评论最多 %d 个字符", maxCommentLen)
	}
	if _, err := s.repo.GetByID(ctx, id); err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrPlaceholderNotFound
		}
		return nil, fmt.Errorf("查询占位失败: %w", err)
	}
	comment := &model.LyricPlaceholderComment{
		PlaceholderID: id,
		UserName:      user.Name,
		UserInfo:      user.info(),
		Content:       text,
	}
	if err := s.repo.AddComment(ctx, comment); err != nil {
		return nil, fmt.Errorf("发表评论失败: %w", err)
	}
	item := mapPlaceholderComment(*comment)
	return &item, nil
}

func mapPlaceholderComment(c model.LyricPlaceholderComment) PlaceholderCommentItem {
	return PlaceholderCommentItem{
		ID:          c.ID,
		UserName:    c.UserName,
		DisplayName: jsonString(c.UserInfo, "displayName", c.UserName),
		Avatar:      jsonString(c.UserInfo, "avatar", ""),
		Content:     c.Content,
		CreatedAt:   c.CreatedAt,
	}
}

func mapPlaceholderComments(comments []model.LyricPlaceholderComment) []PlaceholderCommentItem {
	out := make([]PlaceholderCommentItem, 0, len(comments))
	for _, c := range comments {
		out = append(out, mapPlaceholderComment(c))
	}
	return out
}

// enrich 补齐条目完成情况；limitItems > 0 时只取前 N 条用于列表卡片
func (s *LyricPlaceholderService) enrich(
	ctx context.Context,
	list []model.LyricPlaceholder,
	limitItems int,
) ([]LyricPlaceholderView, error) {
	out := make([]LyricPlaceholderView, 0, len(list))
	if len(list) == 0 {
		return out, nil
	}
	ids := make([]int64, 0, len(list))
	for _, ph := range list {
		ids = append(ids, ph.ID)
	}
	stats, err := s.repo.ItemsWithStats(ctx, ids)
	if err != nil {
		return nil, fmt.Errorf("查询占位条目失败: %w", err)
	}
	grouped := make(map[int64][]PlaceholderItem, len(ids))
	for _, row := range stats {
		grouped[row.PlaceholderID] = append(grouped[row.PlaceholderID], PlaceholderItem{
			LyricPlaceholderItem: model.LyricPlaceholderItem{
				ID:            row.ID,
				PlaceholderID: row.PlaceholderID,
				SongName:      row.SongName,
				Artist:        row.Artist,
				Position:      row.Position,
				CreatedAt:     row.CreatedAt,
			},
			Completed:        row.Completed,
			LinkCount:        row.LinkCount,
			SubmissionStatus: row.SubmissionStatus,
		})
	}

	for _, ph := range list {
		items := grouped[ph.ID]
		if limitItems > 0 && len(items) > limitItems {
			items = items[:limitItems]
		}
		view := LyricPlaceholderView{
			LyricPlaceholder: ph,
			Items:            items,
		}
		out = append(out, view)
	}
	return out, nil
}

// syncPlaceholderStatus 重算条目完成数，并按需自动关闭 / 自动重开占位。
// 手动关闭的占位不会被自动重开；自动关闭后若关联投稿被拒/解绑则恢复开放。
func syncPlaceholderStatus(
	ctx context.Context, repo *repository.LyricPlaceholderRepo, id int64,
) error {
	counts, err := repo.RecalculateDone(ctx, id)
	if err != nil {
		return fmt.Errorf("重算占位进度失败: %w", err)
	}
	if err := repo.UpdateCounts(ctx, id, counts); err != nil {
		return fmt.Errorf("更新占位进度失败: %w", err)
	}
	if counts.ItemCount > 0 && counts.DoneCount >= counts.ItemCount {
		return repo.AutoCloseIfOpen(ctx, id)
	}
	return repo.ReopenIfAutoClosed(ctx, id)
}
