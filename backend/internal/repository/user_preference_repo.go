package repository

import (
	"context"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// UserPreferenceRepo 用户个性化配置数据访问层
type UserPreferenceRepo struct {
	db *gorm.DB
}

func NewUserPreferenceRepo(db *gorm.DB) *UserPreferenceRepo {
	return &UserPreferenceRepo{db: db}
}

// Get 查询用户偏好，不存在时返回 gorm.ErrRecordNotFound
func (r *UserPreferenceRepo) Get(ctx context.Context, username string) (*model.UserPreference, error) {
	var p model.UserPreference
	if err := r.db.WithContext(ctx).First(&p, "username = ?", username).Error; err != nil {
		return nil, err
	}
	return &p, nil
}

// Mutate 在事务内加行锁读取偏好（不存在时按默认值起步），
// 交给 fn 修改后整份写回，返回最终数据。
//
// 个性化配置会被「AMLL 设置」和「编辑器背景」两个入口并发保存，
// 只读后覆盖会把另一边的改动冲掉，所以统一走行锁 + 事务。
func (r *UserPreferenceRepo) Mutate(
	ctx context.Context, username string, fn func(*model.UserPreferences) error,
) (*model.UserPreferences, error) {
	var result model.UserPreferences
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// 先占位再锁行：记录不存在时 SELECT ... FOR UPDATE 锁不到任何行，
		// 两个入口并发首存会都从默认值起步，后提交的整份覆盖先提交的。
		if err := tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "username"}},
			DoNothing: true,
		}).Create(&model.UserPreference{
			Username: username,
			Data:     model.DefaultUserPreferences(),
		}).Error; err != nil {
			return err
		}

		var row model.UserPreference
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("username = ?", username).
			First(&row).Error; err != nil {
			return err
		}

		if err := fn(&row.Data); err != nil {
			return err
		}

		if err := tx.Model(&model.UserPreference{}).
			Where("username = ?", username).
			Update("data", row.Data).Error; err != nil {
			return err
		}

		result = row.Data
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &result, nil
}
