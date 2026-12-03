package repository

import (
	"context"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"gorm.io/gorm"
)

// CommunitySearchHit 社区内容（投稿 / 歌词占位 / 歌词请愿）统一搜索行
type CommunitySearchHit struct {
	Kind         string           `gorm:"column:kind"`
	ID           int64            `gorm:"column:id"`
	Title        string           `gorm:"column:title"`
	Artist       string           `gorm:"column:artist"`
	Album        string           `gorm:"column:album"`
	Status       string           `gorm:"column:status"`
	CloseReason  string           `gorm:"column:close_reason"`
	OwnerName    string           `gorm:"column:owner_name"`
	OwnerInfo    model.JSONObject `gorm:"column:owner_info"`
	ItemCount    *int             `gorm:"column:item_count"`
	DoneCount    *int             `gorm:"column:done_count"`
	SupportCount *int             `gorm:"column:support_count"`
	RequestCount *int             `gorm:"column:request_count"`
	CreatedAt    time.Time        `gorm:"column:created_at"`
	Total        int64            `gorm:"column:total"`
}

// CommunitySearchRepo 社区内容搜索数据访问
type CommunitySearchRepo struct {
	db *gorm.DB
}

// NewCommunitySearchRepo 创建 CommunitySearchRepo
func NewCommunitySearchRepo(db *gorm.DB) *CommunitySearchRepo {
	return &CommunitySearchRepo{db: db}
}

// communitySearchUnion 把三类内容统一成同一行结构，便于混排分页
const communitySearchUnion = `
SELECT 'submission' AS kind, s.id, s.title, s.artist, s.album, s.status,
       '' AS close_reason, s.submitter AS owner_name, s.submitter_info AS owner_info,
       NULL::int AS item_count, NULL::int AS done_count,
       NULL::int AS support_count, NULL::int AS request_count,
       s.created_at
FROM submissions s
WHERE s.status NOT IN ('draft', 'closed', 'approved')
  AND (s.title ILIKE ? OR s.artist ILIKE ? OR s.album ILIKE ? OR s.submitter ILIKE ?
       OR s.ncm_id = ? OR s.qq_id = ? OR s.am_id = ? OR s.spotify_id = ?)
UNION ALL
SELECT 'placeholder', p.id, p.title, '', '', p.status,
       p.close_reason, p.owner_name, p.owner_info,
       p.item_count, p.done_count, NULL, NULL, p.created_at
FROM lyric_placeholders p
WHERE p.title ILIKE ? OR p.note ILIKE ? OR EXISTS (
    SELECT 1 FROM lyric_placeholder_items i
    WHERE i.placeholder_id = p.id AND (i.song_name ILIKE ? OR i.artist ILIKE ?))
UNION ALL
SELECT 'request', r.id, r.song_name, r.artist, r.album, r.status,
       '', r.requester_name, r.requester_info,
       NULL, NULL, r.support_count, r.request_count, r.created_at
FROM lyric_requests r
WHERE r.song_name ILIKE ? OR r.artist ILIKE ? OR r.album ILIKE ? OR r.requester_name ILIKE ?`

// communitySearchArgs 三类子查询共 16 个占位符：模糊匹配用 %kw%，平台 ID 用原值精确匹配
func communitySearchArgs(keyword string) []any {
	like := "%" + keyword + "%"
	return []any{
		like, like, like, like, keyword, keyword, keyword, keyword,
		like, like, like, like,
		like, like, like, like,
	}
}

// Search 分页查询社区内容命中，按创建时间倒序混排
func (r *CommunitySearchRepo) Search(
	ctx context.Context, keyword string, limit, offset int,
) ([]CommunitySearchHit, error) {
	var hits []CommunitySearchHit
	args := append(communitySearchArgs(keyword), limit, offset)
	err := r.db.WithContext(ctx).Raw(
		"SELECT * FROM ("+communitySearchUnion+") AS c "+
			"ORDER BY c.created_at DESC, c.kind ASC, c.id DESC LIMIT ? OFFSET ?",
		args...,
	).Scan(&hits).Error
	return hits, err
}

// SearchWithTotal 与 Search 相同，但用窗口函数同时返回总命中数，避免同一关键词跑两遍 UNION。
func (r *CommunitySearchRepo) SearchWithTotal(
	ctx context.Context, keyword string, limit, offset int,
) ([]CommunitySearchHit, int64, error) {
	var hits []CommunitySearchHit
	args := append(communitySearchArgs(keyword), limit, offset)
	err := r.db.WithContext(ctx).Raw(
		"SELECT c.*, COUNT(*) OVER() AS total FROM ("+communitySearchUnion+") AS c "+
			"ORDER BY c.created_at DESC, c.kind ASC, c.id DESC LIMIT ? OFFSET ?",
		args...,
	).Scan(&hits).Error
	if err != nil {
		return nil, 0, err
	}
	if len(hits) == 0 {
		return hits, 0, nil
	}
	return hits, hits[0].Total, nil
}

// Count 统计社区内容命中总数（与 Search 口径一致）
func (r *CommunitySearchRepo) Count(ctx context.Context, keyword string) (int64, error) {
	var total int64
	row := r.db.WithContext(ctx).Raw(
		"SELECT COUNT(*) FROM ("+communitySearchUnion+") AS c",
		communitySearchArgs(keyword)...,
	).Row()
	if err := row.Scan(&total); err != nil {
		return 0, err
	}
	return total, nil
}
