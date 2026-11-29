package repository

import (
	"context"
	"strings"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"gorm.io/gorm"
)

// LyricPlaceholderRepo 歌词制作占位数据访问
type LyricPlaceholderRepo struct {
	db *gorm.DB
}

// NewLyricPlaceholderRepo 创建 LyricPlaceholderRepo
func NewLyricPlaceholderRepo(db *gorm.DB) *LyricPlaceholderRepo {
	return &LyricPlaceholderRepo{db: db}
}

// LyricPlaceholderFilter 列表筛选条件
type LyricPlaceholderFilter struct {
	Status  string // open / closed / 空=全部
	Keyword string // 标题 / 歌名 / 歌手模糊匹配
	Owner   string // 只看某个用户创建的
	Offset  int
	Limit   int
}

// baseQuery 构造带筛选条件的查询；Count 与 Find 各自调用一次，避免复用被 Count 改写的 statement
func (r *LyricPlaceholderRepo) baseQuery(ctx context.Context, f LyricPlaceholderFilter) *gorm.DB {
	q := r.db.WithContext(ctx).Model(&model.LyricPlaceholder{})
	if f.Status != "" {
		q = q.Where("status = ?", f.Status)
	}
	if f.Owner != "" {
		q = q.Where("owner_name = ?", f.Owner)
	}
	if kw := strings.TrimSpace(f.Keyword); kw != "" {
		like := "%" + kw + "%"
		q = q.Where(`(title ILIKE ? OR EXISTS (
			SELECT 1 FROM lyric_placeholder_items i
			WHERE i.placeholder_id = lyric_placeholders.id
			  AND (i.song_name ILIKE ? OR i.artist ILIKE ?)
		))`, like, like, like)
	}
	return q
}

// List 分页查询占位列表，返回列表与总数
func (r *LyricPlaceholderRepo) List(
	ctx context.Context, f LyricPlaceholderFilter,
) ([]model.LyricPlaceholder, int64, error) {
	var total int64
	if err := r.baseQuery(ctx, f).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	if total == 0 {
		return []model.LyricPlaceholder{}, 0, nil
	}

	var items []model.LyricPlaceholder
	// 进行中的排在已关闭前面
	listQ := r.baseQuery(ctx, f).
		Order("(status = 'open') DESC, created_at DESC, id DESC").
		Offset(f.Offset).
		Limit(f.Limit)
	if err := listQ.Find(&items).Error; err != nil {
		return nil, 0, err
	}
	return items, total, nil
}

// GetByID 按 ID 查询
func (r *LyricPlaceholderRepo) GetByID(
	ctx context.Context, id int64,
) (*model.LyricPlaceholder, error) {
	var ph model.LyricPlaceholder
	if err := r.db.WithContext(ctx).First(&ph, id).Error; err != nil {
		return nil, err
	}
	return &ph, nil
}

// CreateWithItems 创建占位与条目
func (r *LyricPlaceholderRepo) CreateWithItems(
	ctx context.Context, ph *model.LyricPlaceholder, items []model.LyricPlaceholderItem,
) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(ph).Error; err != nil {
			return err
		}
		for i := range items {
			items[i].PlaceholderID = ph.ID
			items[i].Position = i
		}
		if len(items) > 0 {
			if err := tx.Create(&items).Error; err != nil {
				return err
			}
		}
		ph.ItemCount = len(items)
		ph.DoneCount = 0
		return tx.Model(&model.LyricPlaceholder{}).
			Where("id = ?", ph.ID).
			Updates(map[string]any{"item_count": len(items), "done_count": 0}).Error
	})
}

// UpdateFields 按字段更新占位
func (r *LyricPlaceholderRepo) UpdateFields(
	ctx context.Context, id int64, fields map[string]any,
) error {
	if len(fields) == 0 {
		return nil
	}
	return r.db.WithContext(ctx).
		Model(&model.LyricPlaceholder{}).
		Where("id = ?", id).
		Updates(fields).Error
}

// Delete 删除占位（条目与关联由外键级联删除）
func (r *LyricPlaceholderRepo) Delete(ctx context.Context, id int64) error {
	return r.db.WithContext(ctx).Delete(&model.LyricPlaceholder{}, id).Error
}

// ListItems 查询占位条目，按占位与展示顺序排序
func (r *LyricPlaceholderRepo) ListItems(
	ctx context.Context, placeholderIDs []int64,
) ([]model.LyricPlaceholderItem, error) {
	if len(placeholderIDs) == 0 {
		return nil, nil
	}
	var items []model.LyricPlaceholderItem
	err := r.db.WithContext(ctx).
		Where("placeholder_id IN ?", placeholderIDs).
		Order("placeholder_id ASC, position ASC, id ASC").
		Find(&items).Error
	return items, err
}

// PlaceholderItemStat 条目 + 完成情况
type PlaceholderItemStat struct {
	ID            int64     `gorm:"column:id"`
	PlaceholderID int64     `gorm:"column:placeholder_id"`
	SongName      string    `gorm:"column:song_name"`
	Artist        string    `gorm:"column:artist"`
	Position      int       `gorm:"column:position"`
	CreatedAt     time.Time `gorm:"column:created_at"`
	LinkCount     int64     `gorm:"column:link_count"`
	Completed     bool      `gorm:"column:completed"`
	// SubmissionStatus 最近一条关联投稿的审核状态
	SubmissionStatus string `gorm:"column:submission_status"`
}

// ItemsWithStats 批量查询条目及完成情况（是否有通过审核的关联投稿）
func (r *LyricPlaceholderRepo) ItemsWithStats(
	ctx context.Context, placeholderIDs []int64,
) ([]PlaceholderItemStat, error) {
	if len(placeholderIDs) == 0 {
		return nil, nil
	}
	var rows []PlaceholderItemStat
	err := r.db.WithContext(ctx).Raw(`
		SELECT i.id, i.placeholder_id, i.song_name, i.artist, i.position, i.created_at,
		       COALESCE(agg.link_count, 0) AS link_count,
		       COALESCE(agg.completed, FALSE) AS completed,
		       COALESCE(latest.status, '') AS submission_status
		FROM lyric_placeholder_items i
		LEFT JOIN (
			SELECT l.placeholder_item_id,
			       COUNT(*) AS link_count,
			       BOOL_OR(s.status = 'approved') AS completed
			FROM submission_placeholder_links l
			JOIN submissions s ON s.id = l.submission_id
			WHERE l.placeholder_id IN (?)
			GROUP BY l.placeholder_item_id
		) agg ON agg.placeholder_item_id = i.id
		LEFT JOIN LATERAL (
			SELECT s.status
			FROM submission_placeholder_links l
			JOIN submissions s ON s.id = l.submission_id
			WHERE l.placeholder_item_id = i.id
			ORDER BY l.created_at DESC, l.id DESC
			LIMIT 1
		) latest ON TRUE
		WHERE i.placeholder_id IN (?)
		ORDER BY i.placeholder_id ASC, i.position ASC, i.id ASC`,
		placeholderIDs, placeholderIDs).Scan(&rows).Error
	return rows, err
}

// ListItemsByIDs 按 ID 批量查询条目及所属占位信息（投稿绑定校验用）
func (r *LyricPlaceholderRepo) ListItemsByIDs(
	ctx context.Context, ids []int64,
) ([]PlaceholderItemWithPlaceholder, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	var rows []PlaceholderItemWithPlaceholder
	err := r.db.WithContext(ctx).Raw(`
		SELECT i.id, i.placeholder_id, i.song_name, i.artist, i.position, i.created_at,
		       p.status AS placeholder_status, p.title AS placeholder_title,
		       p.owner_name, p.owner_info
		FROM lyric_placeholder_items i
		JOIN lyric_placeholders p ON p.id = i.placeholder_id
		WHERE i.id IN ?`, ids).Scan(&rows).Error
	return rows, err
}

// PlaceholderItemWithPlaceholder 条目 + 所属占位信息
type PlaceholderItemWithPlaceholder struct {
	ID                int64            `gorm:"column:id"`
	PlaceholderID     int64            `gorm:"column:placeholder_id"`
	SongName          string           `gorm:"column:song_name"`
	Artist            string           `gorm:"column:artist"`
	Position          int              `gorm:"column:position"`
	CreatedAt         time.Time        `gorm:"column:created_at"`
	PlaceholderStatus string           `gorm:"column:placeholder_status"`
	PlaceholderTitle  string           `gorm:"column:placeholder_title"`
	OwnerName         string           `gorm:"column:owner_name"`
	OwnerInfo         model.JSONObject `gorm:"column:owner_info"`
}

// ReplaceItems 用新的条目集合覆盖占位：保留 id 命中的条目并更新内容，未出现的删除，id 为 0 的新增
func (r *LyricPlaceholderRepo) ReplaceItems(
	ctx context.Context, placeholderID int64, items []model.LyricPlaceholderItem,
) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var existing []model.LyricPlaceholderItem
		if err := tx.Where("placeholder_id = ?", placeholderID).Find(&existing).Error; err != nil {
			return err
		}
		exists := make(map[int64]bool, len(existing))
		for _, it := range existing {
			exists[it.ID] = true
		}

		keep := make(map[int64]bool, len(items))
		for i := range items {
			items[i].PlaceholderID = placeholderID
			items[i].Position = i
			if items[i].ID > 0 && exists[items[i].ID] {
				keep[items[i].ID] = true
				if err := tx.Model(&model.LyricPlaceholderItem{}).
					Where("id = ? AND placeholder_id = ?", items[i].ID, placeholderID).
					Updates(map[string]any{
						"song_name": items[i].SongName,
						"artist":    items[i].Artist,
						"position":  i,
					}).Error; err != nil {
					return err
				}
				continue
			}
			items[i].ID = 0
			if err := tx.Create(&items[i]).Error; err != nil {
				return err
			}
		}

		removeIDs := make([]int64, 0, len(existing))
		for _, it := range existing {
			if !keep[it.ID] {
				removeIDs = append(removeIDs, it.ID)
			}
		}
		if len(removeIDs) > 0 {
			if err := tx.Where("placeholder_id = ? AND id IN ?", placeholderID, removeIDs).
				Delete(&model.LyricPlaceholderItem{}).Error; err != nil {
				return err
			}
		}

		return tx.Model(&model.LyricPlaceholder{}).
			Where("id = ?", placeholderID).
			Update("item_count", len(items)).Error
	})
}

// PlaceholderCounts 条目总数与已完成数
type PlaceholderCounts struct {
	ItemCount int `gorm:"column:item_count"`
	DoneCount int `gorm:"column:done_count"`
}

// RecalculateDone 重算占位的条目总数与已完成条目数
func (r *LyricPlaceholderRepo) RecalculateDone(
	ctx context.Context, placeholderID int64,
) (PlaceholderCounts, error) {
	var counts PlaceholderCounts
	err := r.db.WithContext(ctx).Raw(`
		SELECT COUNT(*) AS item_count,
		       COUNT(*) FILTER (WHERE EXISTS (
		           SELECT 1 FROM submission_placeholder_links l
		           JOIN submissions s ON s.id = l.submission_id
		           WHERE l.placeholder_item_id = i.id AND s.status = 'approved'
		       )) AS done_count
		FROM lyric_placeholder_items i
		WHERE i.placeholder_id = ?`, placeholderID).Scan(&counts).Error
	return counts, err
}

// UpdateCounts 写入条目计数
func (r *LyricPlaceholderRepo) UpdateCounts(
	ctx context.Context, id int64, counts PlaceholderCounts,
) error {
	return r.db.WithContext(ctx).
		Model(&model.LyricPlaceholder{}).
		Where("id = ?", id).
		Updates(map[string]any{
			"item_count": counts.ItemCount,
			"done_count": counts.DoneCount,
		}).Error
}

// SetClosed 手动关闭占位
func (r *LyricPlaceholderRepo) SetClosed(
	ctx context.Context, id int64, reason string, at time.Time,
) error {
	return r.db.WithContext(ctx).
		Model(&model.LyricPlaceholder{}).
		Where("id = ?", id).
		Updates(map[string]any{
			"status":       model.LyricPlaceholderClosed,
			"close_reason": reason,
			"closed_at":    at,
		}).Error
}

// AutoCloseIfOpen 仅在占位仍开放时自动关闭，避免覆盖创建者的手动关闭
func (r *LyricPlaceholderRepo) AutoCloseIfOpen(ctx context.Context, id int64) error {
	return r.db.WithContext(ctx).
		Model(&model.LyricPlaceholder{}).
		Where("id = ? AND status = ?", id, model.LyricPlaceholderOpen).
		Updates(map[string]any{
			"status":       model.LyricPlaceholderClosed,
			"close_reason": model.PlaceholderCloseAuto,
			"closed_at":    time.Now(),
		}).Error
}

// ReopenIfAutoClosed 自动关闭后若不再全部完成，则自动重开；手动关闭的不回退
func (r *LyricPlaceholderRepo) ReopenIfAutoClosed(ctx context.Context, id int64) error {
	return r.db.WithContext(ctx).
		Model(&model.LyricPlaceholder{}).
		Where("id = ? AND status = ? AND close_reason = ?",
			id, model.LyricPlaceholderClosed, model.PlaceholderCloseAuto).
		Updates(map[string]any{
			"status":       model.LyricPlaceholderOpen,
			"close_reason": "",
			"closed_at":    nil,
		}).Error
}

// PlaceholderMatchRow 命中条目及所属占位
type PlaceholderMatchRow struct {
	PlaceholderID    int64  `gorm:"column:placeholder_id"`
	PlaceholderTitle string `gorm:"column:placeholder_title"`
	ItemID           int64  `gorm:"column:item_id"`
	SongName         string `gorm:"column:song_name"`
	Artist           string `gorm:"column:artist"`
}

// MatchItems 按歌名 + 歌手模糊匹配开放占位中尚未完成的条目。
// 歌名 / 歌手均做双向包含匹配，兼容「歌名 (Live)」「多位歌手拼接」等写法；
// 歌手为空时只按歌名匹配。完全相等的排在前面，避免相似歌名把精确命中挤到后面。
func (r *LyricPlaceholderRepo) MatchItems(
	ctx context.Context, songName, artist string, limit int,
) ([]PlaceholderMatchRow, error) {
	if limit <= 0 {
		limit = 20
	}
	var rows []PlaceholderMatchRow
	err := r.db.WithContext(ctx).Raw(`
		SELECT p.id AS placeholder_id, p.title AS placeholder_title,
		       i.id AS item_id, i.song_name, i.artist
		FROM lyric_placeholder_items i
		JOIN lyric_placeholders p ON p.id = i.placeholder_id
		WHERE p.status = 'open'
		  AND (
		      LOWER(i.song_name) LIKE '%' || LOWER(?) || '%'
		      OR LOWER(?) LIKE '%' || LOWER(i.song_name) || '%'
		  )
		  AND (
		      ? = ''
		      OR LOWER(i.artist) LIKE '%' || LOWER(?) || '%'
		      OR LOWER(?) LIKE '%' || LOWER(i.artist) || '%'
		  )
		  AND NOT EXISTS (
		      SELECT 1 FROM submission_placeholder_links l
		      JOIN submissions s ON s.id = l.submission_id
		      WHERE l.placeholder_item_id = i.id AND s.status = 'approved'
		  )
		ORDER BY (
		      LOWER(i.song_name) = LOWER(?)
		      AND (? = '' OR LOWER(i.artist) = LOWER(?))
		  ) DESC,
		         p.created_at DESC, i.position ASC
		LIMIT ?`,
		songName, songName,
		artist, artist, artist,
		songName, artist, artist,
		limit).Scan(&rows).Error
	return rows, err
}

// ListComments 查询占位最新的 limit 条评论，返回时按时间正序
func (r *LyricPlaceholderRepo) ListComments(
	ctx context.Context, placeholderID int64, limit int,
) ([]model.LyricPlaceholderComment, error) {
	var comments []model.LyricPlaceholderComment
	err := r.db.WithContext(ctx).
		Where("placeholder_id = ?", placeholderID).
		Order("created_at DESC, id DESC").
		Limit(limit).
		Find(&comments).Error
	if err != nil {
		return comments, err
	}
	for i, j := 0, len(comments)-1; i < j; i, j = i+1, j-1 {
		comments[i], comments[j] = comments[j], comments[i]
	}
	return comments, nil
}

// AddComment 新增占位评论
func (r *LyricPlaceholderRepo) AddComment(
	ctx context.Context, comment *model.LyricPlaceholderComment,
) error {
	return r.db.WithContext(ctx).Create(comment).Error
}
