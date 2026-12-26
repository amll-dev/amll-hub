package repository

import (
	"context"
	"time"

	"gorm.io/gorm"
)

// SeoRepo 只读查询：为 sitemap.xml 与预渲染提供轻量列表数据。
type SeoRepo struct {
	db *gorm.DB
}

func NewSeoRepo(db *gorm.DB) *SeoRepo {
	return &SeoRepo{db: db}
}

type SeoLyricSitemapRow struct {
	RawLyricFile string    `gorm:"column:raw_lyric_file"`
	UpdatedAt    time.Time `gorm:"column:updated_at"`
}

type SeoIDRow struct {
	ID        int64     `gorm:"column:id"`
	UpdatedAt time.Time `gorm:"column:updated_at"`
}

type SeoDailyRow struct {
	Date      string    `gorm:"column:date"`
	UpdatedAt time.Time `gorm:"column:updated_at"`
}

// ListLyricFiles 返回未删除歌词文件（按更新时间倒序），供 sitemap 收录 /lyric/:filename。
func (r *SeoRepo) ListLyricFiles(ctx context.Context, limit int) ([]SeoLyricSitemapRow, error) {
	var rows []SeoLyricSitemapRow
	err := r.db.WithContext(ctx).
		Table("songs").
		Select("raw_lyric_file, updated_at").
		Where("is_deleted = false AND raw_lyric_file <> ''").
		Order("updated_at DESC").
		Limit(limit).
		Scan(&rows).Error
	return rows, err
}

// ListSubmissionIDs 返回公开可读（非草稿、非驳回）的投稿，供 sitemap 收录投稿详情。
func (r *SeoRepo) ListSubmissionIDs(ctx context.Context, limit int) ([]SeoIDRow, error) {
	var rows []SeoIDRow
	err := r.db.WithContext(ctx).
		Table("submissions").
		Select("id, updated_at").
		Where("status NOT IN ?", []string{"draft", "rejected"}).
		Order("updated_at DESC").
		Limit(limit).
		Scan(&rows).Error
	return rows, err
}

// ListRequestIDs 返回未合并隐藏的歌词请愿 ID（公开详情页）。
func (r *SeoRepo) ListRequestIDs(ctx context.Context, limit int) ([]SeoIDRow, error) {
	var rows []SeoIDRow
	err := r.db.WithContext(ctx).
		Table("lyric_requests").
		Select("id, updated_at").
		Where("merged_into_id IS NULL").
		Order("updated_at DESC").
		Limit(limit).
		Scan(&rows).Error
	return rows, err
}

// ListPlaceholderIDs 返回歌词制作占位 ID（公开详情页）。
func (r *SeoRepo) ListPlaceholderIDs(ctx context.Context, limit int) ([]SeoIDRow, error) {
	var rows []SeoIDRow
	err := r.db.WithContext(ctx).
		Table("lyric_placeholders").
		Select("id, updated_at").
		Order("updated_at DESC").
		Limit(limit).
		Scan(&rows).Error
	return rows, err
}

// ListDailyDates 返回已通过的每日推荐日期。
func (r *SeoRepo) ListDailyDates(ctx context.Context, limit int) ([]SeoDailyRow, error) {
	var rows []SeoDailyRow
	err := r.db.WithContext(ctx).
		Table("daily_recommendations").
		Select("to_char(date, 'YYYY-MM-DD') AS date, updated_at").
		Where("status = ?", "approved").
		Order("date DESC").
		Limit(limit).
		Scan(&rows).Error
	return rows, err
}
