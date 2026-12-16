package middleware

import (
	"context"
	"net/http"
	"sync"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
	"github.com/gin-gonic/gin"
	"github.com/redis/go-redis/v9"
	logrus "github.com/sirupsen/logrus"
)

// ReviewerCacheKey context 中存储投稿模块用户身份的 key
const (
	SubmissionUserKey     = "submission_user"
	SubmissionUserInfoKey = "submission_user_info"
)

// maxReviewerCacheTTL 审核员名单缓存的硬上限。
// 名单变更会通过 Redis 广播到其它副本；TTL 只是广播丢失时的兜底。
const maxReviewerCacheTTL = 15 * time.Second

// reviewerCacheInvalidateChannel 名单变更广播频道
const reviewerCacheInvalidateChannel = "amll-hub:reviewer-cache-invalidate"

// cachedReviewer 审核员名单缓存
type cachedReviewer struct {
	mu         sync.RWMutex
	names      map[string]struct{}
	expireAt   time.Time
	ttl        time.Duration
	loaded     bool
	generation uint64 // Invalidate 递增，用于丢弃 in-flight 的旧查询结果
	loading    chan struct{}
}

// ReviewerCache 进程内审核员名单缓存
type ReviewerCache struct {
	repo *repository.ReviewerRepo
	c    cachedReviewer
	rdb  *redis.Client
}

// NewReviewerCache 创建审核员缓存
func NewReviewerCache(repo *repository.ReviewerRepo, ttl time.Duration) *ReviewerCache {
	// 缩短 TTL：无论配置传多大都收敛到硬上限；<=0 时按上限取默认值。
	if ttl <= 0 || ttl > maxReviewerCacheTTL {
		ttl = maxReviewerCacheTTL
	}
	return &ReviewerCache{
		repo: repo,
		c: cachedReviewer{
			ttl: ttl,
		},
	}
}

// nameListLoader 名单查询函数（供泛化缓存使用）
type nameListLoader func(ctx context.Context) ([]string, error)

// check 通用名单缓存检查（缓存未命中时查 DB）。
// 缓存过期时只允许一个调用方回源加载，其余并发请求等待同一次加载结果，
// 避免高并发下同时执行多份 ListAll() 全表查询。
func (rc *cachedReviewer) check(ctx context.Context, username string, load nameListLoader) (bool, error) {
	if username == "" {
		return false, nil
	}
	for {
		// fast path: 读锁只读缓存与 loading 标记
		rc.mu.RLock()
		now := time.Now()
		if rc.loaded && now.Before(rc.expireAt) {
			_, ok := rc.names[username]
			rc.mu.RUnlock()
			return ok, nil
		}
		wait := rc.loading
		rc.mu.RUnlock()

		if wait != nil {
			select {
			case <-wait:
				// 加载完成（或失效/失败）后重新检查；若缓存已填充可直接命中
				continue
			case <-ctx.Done():
				return false, ctx.Err()
			}
		}

		// slow path: 升级写锁后双重检查，确保只有一个调用方写入 loading
		rc.mu.Lock()
		now = time.Now()
		if rc.loaded && now.Before(rc.expireAt) {
			_, ok := rc.names[username]
			rc.mu.Unlock()
			return ok, nil
		}
		if rc.loading != nil {
			wait = rc.loading
			rc.mu.Unlock()
			select {
			case <-wait:
				continue
			case <-ctx.Done():
				return false, ctx.Err()
			}
		}
		generation := rc.generation
		done := make(chan struct{})
		rc.loading = done
		rc.mu.Unlock()

		return rc.loadAndStore(ctx, username, generation, done, load)
	}
}

// loadAndStore 执行回源查询并在锁内写回缓存、清理 loading 并唤醒等待者。
func (rc *cachedReviewer) loadAndStore(
	ctx context.Context,
	username string,
	generation uint64,
	done chan struct{},
	load nameListLoader,
) (bool, error) {
	defer func() {
		rc.mu.Lock()
		if rc.loading == done {
			rc.loading = nil
			close(done)
		}
		rc.mu.Unlock()
	}()

	names, err := load(ctx)
	if err != nil {
		return false, err
	}
	set := make(map[string]struct{}, len(names))
	for _, n := range names {
		set[n] = struct{}{}
	}

	rc.mu.Lock()
	// 撤权等变更在 load 期间发生：丢弃这份可能过期的名单，本次仍用刚查到的
	// DB 结果回答，下次请求会重新加载，避免旧结果把缓存「复活」。
	if rc.generation == generation {
		rc.names = set
		rc.expireAt = time.Now().Add(rc.ttl)
		rc.loaded = true
	}
	rc.mu.Unlock()

	_, ok := set[username]
	return ok, nil
}

// IsReviewer 检查是否审核员（缓存未命中时查 DB）
func (rc *ReviewerCache) IsReviewer(ctx context.Context, username string) (bool, error) {
	return rc.c.check(ctx, username, rc.repo.ListAll)
}

// Invalidate 主动失效本地缓存（添加/移除审核员时调用），并广播到其它副本。
// 递增 generation 让并发中尚未写回的旧查询结果作废，避免撤权后被回填复活。
func (rc *ReviewerCache) Invalidate() {
	rc.invalidateLocal()
	if rc.rdb == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := rc.rdb.Publish(ctx, reviewerCacheInvalidateChannel, "invalidate").Err(); err != nil {
		logrus.WithError(err).Warn("broadcast reviewer cache invalidation failed")
	}
}

// invalidateLocal 只清本实例缓存，不再广播（避免回声）
func (rc *ReviewerCache) invalidateLocal() {
	rc.c.mu.Lock()
	rc.c.loaded = false
	rc.c.names = nil
	rc.c.expireAt = time.Time{}
	rc.c.generation++
	rc.c.mu.Unlock()
}

// SubscribeInvalidation 订阅其它副本的失效广播；ctx 结束时停止。
// rdb 为空（未启用 Redis）时退化为纯进程内缓存。
func (rc *ReviewerCache) SubscribeInvalidation(ctx context.Context, rdb *redis.Client) {
	if rdb == nil {
		return
	}
	rc.rdb = rdb
	pkg.GoSafe("reviewer-cache-invalidate", func() {
		sub := rdb.Subscribe(ctx, reviewerCacheInvalidateChannel)
		defer func() {
			if err := sub.Close(); err != nil {
				logrus.WithError(err).Debug("close reviewer cache subscription failed")
			}
		}()
		for range sub.Channel() {
			rc.invalidateLocal()
		}
	})
}

// RequireReviewer 要求审核员权限（需先经过 Auth 中间件）
func RequireReviewer(rc *ReviewerCache) gin.HandlerFunc {
	return func(c *gin.Context) {
		username, _ := c.Get(UserNameKey)
		name, _ := username.(string)
		if name == "" {
			pkg.Unauthorized(c)
			c.Abort()
			return
		}

		ctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Second)
		defer cancel()

		ok, err := rc.IsReviewer(ctx, name)
		if err != nil {
			logrus.WithError(err).Error("query reviewer list failed")
			pkg.InternalError(c, "查询审核员名单失败")
			c.Abort()
			return
		}
		if !ok {
			pkg.Fail(c, http.StatusForbidden, http.StatusForbidden, "需要审核员权限")
			c.Abort()
			return
		}
		c.Next()
	}
}
