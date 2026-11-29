package service

import (
	"context"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/repository"
)

// CommunityHit 社区内容搜索命中（投稿 / 歌词占位 / 歌词请愿共用）
type CommunityHit struct {
	Kind             string    `json:"kind"` // submission / placeholder / request
	ID               int64     `json:"id"`
	Title            string    `json:"title"`
	Artist           string    `json:"artist"`
	Album            string    `json:"album"`
	Status           string    `json:"status"`
	CloseReason      string    `json:"closeReason,omitempty"`
	OwnerName        string    `json:"ownerName"`
	OwnerDisplayName string    `json:"ownerDisplayName"`
	OwnerAvatar      string    `json:"ownerAvatar"`
	ItemCount        int       `json:"itemCount"`
	DoneCount        int       `json:"doneCount"`
	SupportCount     int       `json:"supportCount"`
	RequestCount     int       `json:"requestCount"`
	CreatedAt        time.Time `json:"createdAt"`
}

// CommunitySearchService 社区内容搜索业务逻辑
type CommunitySearchService struct {
	repo *repository.CommunitySearchRepo
}

// NewCommunitySearchService 创建 CommunitySearchService
func NewCommunitySearchService(repo *repository.CommunitySearchRepo) *CommunitySearchService {
	return &CommunitySearchService{repo: repo}
}

// Search 按关键词搜索社区内容（仅元数据），返回当前页与命中总数
func (s *CommunitySearchService) Search(
	ctx context.Context, keyword string, limit, offset int,
) ([]CommunityHit, int64, error) {
	if keyword == "" {
		return []CommunityHit{}, 0, nil
	}
	rows, err := s.repo.Search(ctx, keyword, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	total, err := s.repo.Count(ctx, keyword)
	if err != nil {
		return nil, 0, err
	}
	hits := make([]CommunityHit, 0, len(rows))
	for _, row := range rows {
		hits = append(hits, convertCommunityHit(row))
	}
	return hits, total, nil
}

// Count 统计社区内容命中总数
func (s *CommunitySearchService) Count(ctx context.Context, keyword string) (int64, error) {
	if keyword == "" {
		return 0, nil
	}
	return s.repo.Count(ctx, keyword)
}

// convertCommunityHit 统一三类内容的负责人昵称与头像字段
func convertCommunityHit(row repository.CommunitySearchHit) CommunityHit {
	displayName, _ := row.OwnerInfo["displayName"].(string)
	avatar, _ := row.OwnerInfo["avatar"].(string)
	if displayName == "" {
		displayName = row.OwnerName
	}
	hit := CommunityHit{
		Kind:             row.Kind,
		ID:               row.ID,
		Title:            row.Title,
		Artist:           row.Artist,
		Album:            row.Album,
		Status:           row.Status,
		CloseReason:      row.CloseReason,
		OwnerName:        row.OwnerName,
		OwnerDisplayName: displayName,
		OwnerAvatar:      avatar,
		CreatedAt:        row.CreatedAt,
	}
	if row.ItemCount != nil {
		hit.ItemCount = *row.ItemCount
	}
	if row.DoneCount != nil {
		hit.DoneCount = *row.DoneCount
	}
	if row.SupportCount != nil {
		hit.SupportCount = *row.SupportCount
	}
	if row.RequestCount != nil {
		hit.RequestCount = *row.RequestCount
	}
	return hit
}
