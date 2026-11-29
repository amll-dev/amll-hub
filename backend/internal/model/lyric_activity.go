package model

import "time"

// 时间线事件目标类型
const (
	LyricActivityRequest     = "request"
	LyricActivityPlaceholder = "placeholder"
)

// 时间线事件类型（仅记录无法从业务数据推导的操作）
const (
	LyricEventEdited = "edited"
)

// LyricActivityEvent 歌词请愿 / 占位的操作事件
type LyricActivityEvent struct {
	ID         int64      `gorm:"primaryKey;autoIncrement" json:"id"`
	TargetType string     `gorm:"column:target_type;type:varchar(20);not null" json:"targetType"`
	TargetID   int64      `gorm:"column:target_id;not null" json:"targetId"`
	EventType  string     `gorm:"column:event_type;type:varchar(30);not null" json:"eventType"`
	ActorName  string     `gorm:"column:actor_name;type:varchar(100);not null" json:"actorName"`
	ActorInfo  JSONObject `gorm:"column:actor_info;type:jsonb;not null;default:'{}'::jsonb" json:"actorInfo"`
	CreatedAt  time.Time  `gorm:"not null;default:CURRENT_TIMESTAMP" json:"createdAt"`
}

func (LyricActivityEvent) TableName() string { return "lyric_activity_events" }
