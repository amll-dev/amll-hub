package model

import "time"

// LyricPlayDaily 歌词播放量按天聚合（表 lyric_play_daily）
type LyricPlayDaily struct {
	GroupID   int64     `gorm:"column:group_id;primaryKey"`
	Day       time.Time `gorm:"column:day;primaryKey;type:date"`
	PlayCount int64     `gorm:"column:play_count;not null;default:0"`
}

func (LyricPlayDaily) TableName() string { return "lyric_play_daily" }

// LyricPlayTotal 歌词总播放量（表 lyric_play_totals）
type LyricPlayTotal struct {
	GroupID   int64     `gorm:"column:group_id;primaryKey"`
	PlayCount int64     `gorm:"column:play_count;not null;default:0"`
	UpdatedAt time.Time `gorm:"column:updated_at;not null"`
}

func (LyricPlayTotal) TableName() string { return "lyric_play_totals" }
