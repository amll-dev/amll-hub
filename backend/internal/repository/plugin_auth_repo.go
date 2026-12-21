package repository

import (
	"context"
	"errors"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"gorm.io/gorm"
)

// PluginAuthRepo 外部插件授权表数据访问
type PluginAuthRepo struct {
	db *gorm.DB
}

// NewPluginAuthRepo 创建 PluginAuthRepo
func NewPluginAuthRepo(db *gorm.DB) *PluginAuthRepo {
	return &PluginAuthRepo{db: db}
}

// Create 写入授权记录
func (r *PluginAuthRepo) Create(ctx context.Context, auth *model.PluginAuthorization) error {
	return r.db.WithContext(ctx).Create(auth).Error
}

// GetActiveByTokenHash 按令牌摘要查询未撤销的授权，未找到返回 (nil, nil)
func (r *PluginAuthRepo) GetActiveByTokenHash(ctx context.Context, tokenHash string) (*model.PluginAuthorization, error) {
	var auth model.PluginAuthorization
	err := r.db.WithContext(ctx).
		Where("token_hash = ? AND revoked_at IS NULL", tokenHash).
		First(&auth).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &auth, nil
}

// TouchLastUsed 更新最近使用时间
func (r *PluginAuthRepo) TouchLastUsed(ctx context.Context, id int64, at time.Time) error {
	return r.db.WithContext(ctx).
		Model(&model.PluginAuthorization{}).
		Where("id = ? AND revoked_at IS NULL", id).
		Update("last_used_at", at).Error
}

// ListActiveByUser 查询用户当前有效的插件授权，按授权时间倒序
func (r *PluginAuthRepo) ListActiveByUser(ctx context.Context, userID string) ([]model.PluginAuthorization, error) {
	var list []model.PluginAuthorization
	err := r.db.WithContext(ctx).
		Where("user_id = ? AND revoked_at IS NULL", userID).
		Order("created_at DESC, id DESC").
		Find(&list).Error
	if err != nil {
		return nil, err
	}
	return list, nil
}

// Revoke 撤销指定用户的某条授权；返回是否命中有效记录
func (r *PluginAuthRepo) Revoke(ctx context.Context, id int64, userID string, at time.Time) (bool, error) {
	res := r.db.WithContext(ctx).
		Model(&model.PluginAuthorization{}).
		Where("id = ? AND user_id = ? AND revoked_at IS NULL", id, userID).
		Update("revoked_at", at)
	if res.Error != nil {
		return false, res.Error
	}
	return res.RowsAffected > 0, nil
}

// RevokeByID 撤销指定授权（供插件令牌主动退出登录），返回是否命中有效记录
func (r *PluginAuthRepo) RevokeByID(ctx context.Context, id int64, at time.Time) (bool, error) {
	res := r.db.WithContext(ctx).
		Model(&model.PluginAuthorization{}).
		Where("id = ? AND revoked_at IS NULL", id).
		Update("revoked_at", at)
	if res.Error != nil {
		return false, res.Error
	}
	return res.RowsAffected > 0, nil
}
