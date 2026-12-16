package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/amll-dev/amll-hub/backend/internal/infrastructure"
	"github.com/amll-dev/amll-hub/backend/internal/middleware"
	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
)

// 用户搜索结果条数上限
const (
	userSearchDefaultLimit = 20
	userSearchMaxLimit     = 50
)

// UserSearchItem 用户搜索结果项
type UserSearchItem struct {
	Name          string `json:"name"`
	DisplayName   string `json:"displayName"`
	Avatar        string `json:"avatar"`
	Bio           string `json:"bio"`
	ApprovedCount int64  `json:"approvedCount"`
	CreatedTime   string `json:"createdTime,omitempty"`
	IsAdmin       bool   `json:"isAdmin"`
	IsReviewer    bool   `json:"isReviewer"`
}

// UserSearchResult 用户搜索结果
type UserSearchResult struct {
	Items []UserSearchItem `json:"items"`
	// Total 本次返回的条数；Casdoor 不提供命中总数，是否还有更多看 HasMore
	Total   int  `json:"total"`
	Limit   int  `json:"limit"`
	HasMore bool `json:"hasMore"`
}

// UserSearchService 按用户名 / 昵称搜索站点用户。
//
// 账号权威数据在 Casdoor（昵称、头像、注册时间），主页资料（签名）在 user_profiles，
// 投稿数从 submissions 聚合，三者按 username 合并。
type UserSearchService struct {
	casdoor       *infrastructure.CasdoorClient
	profiles      *repository.UserProfileRepo
	subs          *repository.SubmissionRepo
	reviewerCache *middleware.ReviewerCache
	adminCache    *middleware.AdminCache
}

// NewUserSearchService 创建服务
func NewUserSearchService(
	casdoor *infrastructure.CasdoorClient,
	profiles *repository.UserProfileRepo,
	subs *repository.SubmissionRepo,
	reviewerCache *middleware.ReviewerCache,
	adminCache *middleware.AdminCache,
) *UserSearchService {
	return &UserSearchService{
		casdoor:       casdoor,
		profiles:      profiles,
		subs:          subs,
		reviewerCache: reviewerCache,
		adminCache:    adminCache,
	}
}

// roleFlags 查询用户是否为管理员 / 审核员（查询失败按无身份处理）
func (s *UserSearchService) roleFlags(ctx context.Context, username string) (isAdmin, isReviewer bool) {
	if s.adminCache != nil {
		if ok, err := s.adminCache.IsAdmin(ctx, username); err == nil {
			isAdmin = ok
		}
	}
	if s.reviewerCache != nil {
		if ok, err := s.reviewerCache.IsReviewer(ctx, username); err == nil {
			isReviewer = ok
		}
	}
	return isAdmin, isReviewer
}

// Search 搜索用户，返回已聚合签名与已通过投稿数的结果
func (s *UserSearchService) Search(ctx context.Context, keyword string, limit int) (*UserSearchResult, error) {
	keyword = strings.TrimSpace(keyword)
	if keyword == "" {
		return &UserSearchResult{Items: []UserSearchItem{}, Limit: limit}, nil
	}
	if limit <= 0 {
		limit = userSearchDefaultLimit
	}
	if limit > userSearchMaxLimit {
		limit = userSearchMaxLimit
	}

	// 多取一条用于判断是否还有更多
	users, err := s.casdoor.SearchUsers(ctx, keyword, limit+1)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}
	hasMore := len(users) > limit
	if hasMore {
		users = users[:limit]
	}

	names := make([]string, 0, len(users))
	for i := range users {
		names = append(names, users[i].Name)
	}

	// 两个补充查询失败不应该让整个搜索失败，降级为空即可
	profiles, err := s.profiles.ListByUsernames(ctx, names)
	if err != nil {
		profiles = nil
	}
	counts, err := s.subs.CountApprovedBySubmitters(ctx, names)
	if err != nil {
		counts = nil
	}

	items := make([]UserSearchItem, 0, len(users))
	for i := range users {
		u := users[i]
		item := UserSearchItem{
			Name:        u.Name,
			DisplayName: u.DisplayName,
			Avatar:      u.Avatar,
			CreatedTime: u.CreatedTime,
		}
		if p, ok := profiles[u.Name]; ok && p != nil {
			item.Bio = p.Bio
		}
		item.ApprovedCount = counts[u.Name]
		item.IsAdmin, item.IsReviewer = s.roleFlags(ctx, u.Name)
		items = append(items, item)
	}

	return &UserSearchResult{
		Items:   items,
		Total:   len(items),
		Limit:   limit,
		HasMore: hasMore,
	}, nil
}

// GetInfos 按用户名批量取展示信息
func (s *UserSearchService) GetInfos(
	ctx context.Context, names []string,
) map[string]UserSearchItem {
	const maxConcurrency = 8

	out := make(map[string]UserSearchItem, len(names))
	if len(names) == 0 {
		return out
	}

	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, maxConcurrency)

	for _, name := range names {
		name := name
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-sem }()

			pkg.RunSafe("user-search-profile", func() {
				u, err := s.casdoor.GetUserProfile(ctx, name)
				if err != nil || u == nil {
					return
				}
				mu.Lock()
				item := UserSearchItem{
					Name:        u.Name,
					DisplayName: u.DisplayName,
					Avatar:      u.Avatar,
				}
				item.IsAdmin, item.IsReviewer = s.roleFlags(ctx, u.Name)
				out[name] = item
				mu.Unlock()
			})
		}()
	}
	wg.Wait()
	return out
}

// Exists 判断用户名在 Casdoor 中是否真实存在。
// 与 GetInfos 的区别：这里把「查不到」和「上游不可用」分开返回，
// 调用方（如添加审核员）需要据此给出完全不同的提示。
func (s *UserSearchService) Exists(ctx context.Context, username string) (bool, error) {
	if _, err := s.casdoor.GetUserProfile(ctx, username); err != nil {
		if errors.Is(err, infrastructure.ErrCasdoorUserNotFound) {
			return false, nil
		}
		return false, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}
	return true, nil
}

// Count 返回可枚举的匹配数（达到 cap 即认为「更多」，与前端 N+ 的展示约定一致）
func (s *UserSearchService) Count(ctx context.Context, keyword string, cap int) (int, bool, error) {
	keyword = strings.TrimSpace(keyword)
	if keyword == "" {
		return 0, false, nil
	}
	if cap <= 0 {
		cap = userSearchDefaultLimit
	}
	users, err := s.casdoor.SearchUsers(ctx, keyword, cap+1)
	if err != nil {
		if errors.Is(err, infrastructure.ErrCasdoorUserNotFound) {
			return 0, false, nil
		}
		return 0, false, err
	}
	if len(users) > cap {
		return cap, true, nil
	}
	return len(users), false, nil
}
