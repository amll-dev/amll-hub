package repository

import (
	"context"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"gorm.io/gorm"
)

// PlaceholderLinkRepo 投稿-占位关联数据访问
type PlaceholderLinkRepo struct {
	db *gorm.DB
}

// NewPlaceholderLinkRepo 创建 PlaceholderLinkRepo
func NewPlaceholderLinkRepo(db *gorm.DB) *PlaceholderLinkRepo {
	return &PlaceholderLinkRepo{db: db}
}

// ExistingItemIDs 返回该投稿已绑定的占位条目 ID 集合
func (r *PlaceholderLinkRepo) ExistingItemIDs(
	ctx context.Context, submissionID int64,
) (map[int64]bool, error) {
	out := make(map[int64]bool)
	var ids []int64
	err := r.db.WithContext(ctx).
		Model(&model.PlaceholderLink{}).
		Where("submission_id = ?", submissionID).
		Pluck("placeholder_item_id", &ids).Error
	if err != nil {
		return out, err
	}
	for _, id := range ids {
		out[id] = true
	}
	return out, nil
}

// ExistingPlaceholderIDs 返回该投稿已绑定的占位 ID 集合
func (r *PlaceholderLinkRepo) ExistingPlaceholderIDs(
	ctx context.Context, submissionID int64,
) (map[int64]bool, error) {
	out := make(map[int64]bool)
	var ids []int64
	err := r.db.WithContext(ctx).
		Model(&model.PlaceholderLink{}).
		Where("submission_id = ?", submissionID).
		Pluck("placeholder_id", &ids).Error
	if err != nil {
		return out, err
	}
	for _, id := range ids {
		out[id] = true
	}
	return out, nil
}

// BindMany 批量建立关联，返回本次新增的关联与被忽略（超出单投稿上限）的数量
func (r *PlaceholderLinkRepo) BindMany(
	ctx context.Context,
	submissionID int64,
	items []PlaceholderItemWithPlaceholder,
	actor string,
	limit int,
) ([]model.PlaceholderLink, int, error) {
	if len(items) == 0 {
		return nil, 0, nil
	}
	existing, err := r.ExistingItemIDs(ctx, submissionID)
	if err != nil {
		return nil, 0, err
	}
	remaining := limit - len(existing)
	if remaining < 0 {
		remaining = 0
	}

	links := make([]model.PlaceholderLink, 0, len(items))
	inserted := make([]model.PlaceholderLink, 0, len(items))
	skipped := 0
	for _, item := range items {
		if existing[item.ID] {
			continue
		}
		if len(links) >= remaining {
			skipped++
			continue
		}
		existing[item.ID] = true
		link := model.PlaceholderLink{
			SubmissionID:      submissionID,
			PlaceholderItemID: item.ID,
			PlaceholderID:     item.PlaceholderID,
			LinkedBy:          actor,
		}
		links = append(links, link)
	}
	if len(links) == 0 {
		return nil, skipped, nil
	}
	if err := r.db.WithContext(ctx).Create(&links).Error; err != nil {
		return nil, 0, err
	}
	inserted = append(inserted, links...)
	return inserted, skipped, nil
}

// ListBySubmission 查询某投稿的全部关联
func (r *PlaceholderLinkRepo) ListBySubmission(
	ctx context.Context, submissionID int64,
) ([]model.PlaceholderLink, error) {
	var links []model.PlaceholderLink
	err := r.db.WithContext(ctx).
		Where("submission_id = ?", submissionID).
		Order("created_at ASC, id ASC").
		Find(&links).Error
	return links, err
}

// AffectedPlaceholderIDs 投稿关联的全部占位 ID
func (r *PlaceholderLinkRepo) AffectedPlaceholderIDs(
	ctx context.Context, submissionID int64,
) ([]int64, error) {
	var ids []int64
	err := r.db.WithContext(ctx).
		Model(&model.PlaceholderLink{}).
		Where("submission_id = ?", submissionID).
		Distinct().
		Pluck("placeholder_id", &ids).Error
	return ids, err
}

// Delete 解除一条关联，返回该关联所属的占位 ID 与是否删除成功
func (r *PlaceholderLinkRepo) Delete(
	ctx context.Context, submissionID, itemID int64,
) (int64, bool, error) {
	var link model.PlaceholderLink
	err := r.db.WithContext(ctx).
		Where("submission_id = ? AND placeholder_item_id = ?", submissionID, itemID).
		First(&link).Error
	if err != nil {
		if err == gorm.ErrRecordNotFound {
			return 0, false, nil
		}
		return 0, false, err
	}
	res := r.db.WithContext(ctx).Delete(&model.PlaceholderLink{}, link.ID)
	if res.Error != nil {
		return 0, false, res.Error
	}
	return link.PlaceholderID, res.RowsAffected > 0, nil
}

// PlaceholderLinkDetail 投稿详情 / 占位详情里展示的关联
type PlaceholderLinkDetail struct {
	ItemID            int64            `gorm:"column:item_id"`
	PlaceholderID     int64            `gorm:"column:placeholder_id"`
	PlaceholderTitle  string           `gorm:"column:placeholder_title"`
	PlaceholderStatus string           `gorm:"column:placeholder_status"`
	SongName          string           `gorm:"column:song_name"`
	Artist            string           `gorm:"column:artist"`
	SubmissionID      int64            `gorm:"column:submission_id"`
	SubmissionTitle   string           `gorm:"column:submission_title"`
	Submitter         string           `gorm:"column:submitter"`
	SubmitterInfo     model.JSONObject `gorm:"column:submitter_info"`
	Status            string           `gorm:"column:status"`
	ReviewedAt        *time.Time       `gorm:"column:reviewed_at"`
	LinkedAt          time.Time        `gorm:"column:linked_at"`
}

// ListDetailByPlaceholder 查询某个占位的全部关联及投稿信息
func (r *PlaceholderLinkRepo) ListDetailByPlaceholder(
	ctx context.Context, placeholderID int64,
) ([]PlaceholderLinkDetail, error) {
	var rows []PlaceholderLinkDetail
	err := r.db.WithContext(ctx).Raw(`
		SELECT l.placeholder_item_id AS item_id,
		       l.placeholder_id,
		       p.title AS placeholder_title,
		       p.status AS placeholder_status,
		       i.song_name, i.artist,
		       l.submission_id,
		       s.title AS submission_title,
		       s.submitter,
		       s.submitter_info,
		       s.status,
		       s.reviewed_at,
		       l.created_at AS linked_at
		FROM submission_placeholder_links l
		JOIN lyric_placeholder_items i ON i.id = l.placeholder_item_id
		JOIN lyric_placeholders p ON p.id = l.placeholder_id
		JOIN submissions s ON s.id = l.submission_id
		WHERE l.placeholder_id = ?
		ORDER BY l.created_at DESC, l.id DESC`, placeholderID).Scan(&rows).Error
	return rows, err
}

// ListDetailBySubmission 查询某投稿的全部占位关联（投稿详情展示用）
func (r *PlaceholderLinkRepo) ListDetailBySubmission(
	ctx context.Context, submissionID int64,
) ([]PlaceholderLinkDetail, error) {
	var rows []PlaceholderLinkDetail
	err := r.db.WithContext(ctx).Raw(`
		SELECT l.placeholder_item_id AS item_id,
		       l.placeholder_id,
		       p.title AS placeholder_title,
		       p.status AS placeholder_status,
		       i.song_name, i.artist,
		       l.submission_id,
		       s.title AS submission_title,
		       s.submitter,
		       s.submitter_info,
		       s.status,
		       s.reviewed_at,
		       l.created_at AS linked_at
		FROM submission_placeholder_links l
		JOIN lyric_placeholder_items i ON i.id = l.placeholder_item_id
		JOIN lyric_placeholders p ON p.id = l.placeholder_id
		JOIN submissions s ON s.id = l.submission_id
		WHERE l.submission_id = ?
		ORDER BY l.created_at ASC, l.id ASC`, submissionID).Scan(&rows).Error
	return rows, err
}
