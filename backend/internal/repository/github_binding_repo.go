package repository

import (
	"context"
	"errors"
	"strings"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"gorm.io/gorm"
)

// GithubBindingRepo GitHub 绑定表数据访问
type GithubBindingRepo struct {
	db *gorm.DB
}

// NewGithubBindingRepo 创建 GithubBindingRepo
func NewGithubBindingRepo(db *gorm.DB) *GithubBindingRepo {
	return &GithubBindingRepo{db: db}
}

// GetByUsername 按站点用户名查询绑定，未找到返回 (nil, nil)
func (r *GithubBindingRepo) GetByUsername(ctx context.Context, username string) (*model.UserGithubBinding, error) {
	var b model.UserGithubBinding
	err := r.db.WithContext(ctx).Where("username = ?", username).First(&b).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &b, nil
}

// GetByGithubID 按 GitHub 数字 ID 查询绑定，未找到返回 (nil, nil)
func (r *GithubBindingRepo) GetByGithubID(ctx context.Context, githubID int64) (*model.UserGithubBinding, error) {
	var b model.UserGithubBinding
	err := r.db.WithContext(ctx).Where("github_id = ?", githubID).First(&b).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &b, nil
}

// Create 写入绑定记录
func (r *GithubBindingRepo) Create(ctx context.Context, b *model.UserGithubBinding) error {
	return r.db.WithContext(ctx).Create(b).Error
}

// DeleteByUsername 解绑
func (r *GithubBindingRepo) DeleteByUsername(ctx context.Context, username string) error {
	return r.db.WithContext(ctx).
		Where("username = ?", username).
		Delete(&model.UserGithubBinding{}).Error
}

// MapUsernamesByGithubLogins 批量把 GitHub login（不区分大小写）解析为绑定的站点用户名。
// 返回的 key 为小写 GitHub login；未绑定的 login 不出现在结果中。
func (r *GithubBindingRepo) MapUsernamesByGithubLogins(ctx context.Context, logins []string) (map[string]string, error) {
	out := make(map[string]string, len(logins))
	if len(logins) == 0 {
		return out, nil
	}
	normalized := make([]string, 0, len(logins))
	seen := make(map[string]struct{}, len(logins))
	for _, login := range logins {
		key := strings.ToLower(strings.TrimSpace(login))
		if key == "" {
			continue
		}
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		normalized = append(normalized, key)
	}
	if len(normalized) == 0 {
		return out, nil
	}
	type row struct {
		Username    string `gorm:"column:username"`
		GithubLogin string `gorm:"column:github_login"`
	}
	var rows []row
	if err := r.db.WithContext(ctx).
		Model(&model.UserGithubBinding{}).
		Select("username, github_login").
		Where("LOWER(github_login) IN ?", normalized).
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[strings.ToLower(strings.TrimSpace(row.GithubLogin))] = row.Username
	}
	return out, nil
}
