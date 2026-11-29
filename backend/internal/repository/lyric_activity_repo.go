package repository

import (
	"context"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"gorm.io/gorm"
)

// LyricActivityRepo 歌词请愿 / 占位时间线事件数据访问
type LyricActivityRepo struct {
	db *gorm.DB
}

// NewLyricActivityRepo 创建 LyricActivityRepo
func NewLyricActivityRepo(db *gorm.DB) *LyricActivityRepo {
	return &LyricActivityRepo{db: db}
}

// Add 记录一条操作事件
func (r *LyricActivityRepo) Add(
	ctx context.Context, event *model.LyricActivityEvent,
) error {
	return r.db.WithContext(ctx).Create(event).Error
}

// ListByTarget 查询某个目标（请愿 / 占位）的全部操作事件，按时间正序
func (r *LyricActivityRepo) ListByTarget(
	ctx context.Context, targetType string, targetID int64,
) ([]model.LyricActivityEvent, error) {
	var events []model.LyricActivityEvent
	err := r.db.WithContext(ctx).
		Where("target_type = ? AND target_id = ?", targetType, targetID).
		Order("created_at ASC, id ASC").
		Find(&events).Error
	return events, err
}
