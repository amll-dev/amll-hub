package model

import "time"

// PluginAuthorization 外部插件设备码授权记录。
// 仅保存令牌的 SHA-256 摘要，明文令牌只在设备码轮询成功时一次性下发给插件。
type PluginAuthorization struct {
	ID            int64      `gorm:"primaryKey;autoIncrement" json:"id"`
	UserID        string     `gorm:"column:user_id;type:varchar(100);not null" json:"userId"`
	UserName      string     `gorm:"column:username;type:varchar(100);not null" json:"username"`
	DisplayName   string     `gorm:"column:display_name;type:varchar(200);not null;default:''" json:"displayName"`
	Avatar        string     `gorm:"column:avatar;type:varchar(500);not null;default:''" json:"avatar"`
	PluginID      string     `gorm:"column:plugin_id;type:varchar(100);not null" json:"pluginId"`
	PluginName    string     `gorm:"column:plugin_name;type:varchar(100);not null" json:"pluginName"`
	PluginVersion string     `gorm:"column:plugin_version;type:varchar(32);not null;default:''" json:"pluginVersion"`
	Scopes        string     `gorm:"column:scopes;type:varchar(255);not null;default:''" json:"scopes"`
	TokenHash     string     `gorm:"column:token_hash;type:varchar(64);not null" json:"-"`
	CreatedAt     time.Time  `gorm:"column:created_at;not null;default:CURRENT_TIMESTAMP" json:"createdAt"`
	LastUsedAt    *time.Time `gorm:"column:last_used_at" json:"lastUsedAt,omitempty"`
	RevokedAt     *time.Time `gorm:"column:revoked_at" json:"revokedAt,omitempty"`
}

func (PluginAuthorization) TableName() string { return "plugin_authorizations" }
