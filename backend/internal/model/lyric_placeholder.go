package model

import "time"

// 歌词制作占位状态
const (
	LyricPlaceholderOpen   = "open"   // 进行中
	LyricPlaceholderClosed = "closed" // 已关闭
)

// 占位关闭原因
const (
	PlaceholderCloseAuto   = "auto"   // 全部条目都有通过投稿，自动关闭
	PlaceholderCloseManual = "manual" // 创建者手动关闭
)

// LyricPlaceholder 歌词制作占位
type LyricPlaceholder struct {
	ID          int64      `gorm:"primaryKey;autoIncrement" json:"id"`
	Title       string     `gorm:"type:varchar(255);not null" json:"title"`
	Note        string     `gorm:"type:text;not null;default:''" json:"note"`
	Status      string     `gorm:"type:varchar(20);not null;default:'open'" json:"status"`
	CloseReason string     `gorm:"column:close_reason;type:varchar(20);not null;default:''" json:"closeReason"`
	OwnerName   string     `gorm:"column:owner_name;type:varchar(100);not null" json:"ownerName"`
	OwnerInfo   JSONObject `gorm:"column:owner_info;type:jsonb;not null;default:'{}'::jsonb" json:"ownerInfo"`
	ItemCount   int        `gorm:"column:item_count;not null;default:0" json:"itemCount"`
	DoneCount   int        `gorm:"column:done_count;not null;default:0" json:"doneCount"`
	ClosedAt    *time.Time `gorm:"column:closed_at" json:"closedAt"`
	CreatedAt   time.Time  `gorm:"not null;default:CURRENT_TIMESTAMP" json:"createdAt"`
	UpdatedAt   time.Time  `gorm:"not null;default:CURRENT_TIMESTAMP" json:"updatedAt"`
}

func (LyricPlaceholder) TableName() string { return "lyric_placeholders" }

// LyricPlaceholderItem 占位条目
type LyricPlaceholderItem struct {
	ID            int64     `gorm:"primaryKey;autoIncrement" json:"id"`
	PlaceholderID int64     `gorm:"column:placeholder_id;not null" json:"placeholderId"`
	SongName      string    `gorm:"column:song_name;type:varchar(255);not null" json:"songName"`
	Artist        string    `gorm:"type:varchar(255);not null" json:"artist"`
	Position      int       `gorm:"not null;default:0" json:"position"`
	CreatedAt     time.Time `gorm:"not null;default:CURRENT_TIMESTAMP" json:"createdAt"`
}

func (LyricPlaceholderItem) TableName() string { return "lyric_placeholder_items" }

// PlaceholderLink 投稿与占位条目的关联
type PlaceholderLink struct {
	ID                int64     `gorm:"primaryKey;autoIncrement" json:"id"`
	SubmissionID      int64     `gorm:"column:submission_id;not null;uniqueIndex:idx_sp_ph_link_unique,priority:1" json:"submissionId"`
	PlaceholderItemID int64     `gorm:"column:placeholder_item_id;not null;uniqueIndex:idx_sp_ph_link_unique,priority:2" json:"placeholderItemId"`
	PlaceholderID     int64     `gorm:"column:placeholder_id;not null" json:"placeholderId"`
	LinkedBy          string    `gorm:"column:linked_by;type:varchar(100);not null" json:"linkedBy"`
	CreatedAt         time.Time `gorm:"not null;default:CURRENT_TIMESTAMP" json:"createdAt"`
}

func (PlaceholderLink) TableName() string { return "submission_placeholder_links" }

// LyricPlaceholderComment 占位评论
type LyricPlaceholderComment struct {
	ID            int64      `gorm:"primaryKey;autoIncrement" json:"id"`
	PlaceholderID int64      `gorm:"column:placeholder_id;not null" json:"placeholderId"`
	UserName      string     `gorm:"column:user_name;type:varchar(100);not null" json:"userName"`
	UserInfo      JSONObject `gorm:"column:user_info;type:jsonb;not null;default:'{}'::jsonb" json:"userInfo"`
	Content       string     `gorm:"type:text;not null" json:"content"`
	CreatedAt     time.Time  `gorm:"not null;default:CURRENT_TIMESTAMP" json:"createdAt"`
}

func (LyricPlaceholderComment) TableName() string { return "lyric_placeholder_comments" }
