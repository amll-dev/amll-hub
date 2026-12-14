package repository

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

// setupRepositoryTestDB 在独立 schema 里建表，测试结束自动清理。
// 没有 TEST_DATABASE_URL 时跳过（本地无 PostgreSQL 也能跑其余单测）。
//
// search_path 必须写进 DSN：`SET search_path` 只对单个连接生效，
// 连接池换一条连接（并发事务、AutoMigrate 之后的查询）就会看不到测试表。
func setupRepositoryTestDB(t *testing.T, models ...any) *gorm.DB {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL to run PostgreSQL repository tests")
	}

	admin, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatalf("connect test database: %v", err)
	}
	adminPool, err := admin.DB()
	if err != nil {
		t.Fatalf("get admin sql pool: %v", err)
	}

	schema := "repo_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err := admin.Exec("CREATE SCHEMA " + schema).Error; err != nil {
		t.Fatalf("create schema: %v", err)
	}
	t.Cleanup(func() {
		admin.Exec("DROP SCHEMA " + schema + " CASCADE")
		adminPool.Close()
	})

	db, err := gorm.Open(postgres.Open(withSearchPath(dsn, schema)), &gorm.Config{})
	if err != nil {
		t.Fatalf("connect test schema: %v", err)
	}
	pool, err := db.DB()
	if err != nil {
		t.Fatalf("get sql pool: %v", err)
	}
	t.Cleanup(func() { pool.Close() })

	if err := db.AutoMigrate(models...); err != nil {
		t.Fatalf("auto migrate: %v", err)
	}
	return db
}

// withSearchPath 把 search_path 写进连接串，保证池里每条连接都指向测试 schema
func withSearchPath(dsn, schema string) string {
	u, err := url.Parse(dsn)
	if err != nil || u.Scheme == "" {
		return dsn + " search_path=" + schema
	}
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	return u.String()
}

// TestAutoRejectConcurrent 多个事务并发扫描同一批 need_revision 记录：
// FOR UPDATE SKIP LOCKED 必须保证每条投稿只会被一个事务取到，
// 否则会重复写审核历史、重复通知投稿人。
func TestAutoRejectConcurrent(t *testing.T) {
	db := setupRepositoryTestDB(t, &model.Submission{})
	repo := NewSubmissionRepo(db)

	const total = 40
	cutoff := time.Now().Add(-time.Hour)
	for i := 0; i < total; i++ {
		// 全部严格早于 cutoff：AutoReject 用 `< cutoff` 过滤，
		// 恰好等于 cutoff 的记录不会被选中。
		requestedAt := cutoff.Add(-time.Duration(i+1) * time.Minute)
		sub := model.Submission{
			Submitter:           "creator",
			FileName:            fmt.Sprintf("auto-reject-%d.ttml", i),
			Status:              model.StatusNeedRevision,
			RevisionRequestedAt: &requestedAt,
		}
		if err := db.Create(&sub).Error; err != nil {
			t.Fatalf("create submission: %v", err)
		}
	}

	const workers = 4
	results := make([][]model.Submission, workers)
	errs := make([]error, workers)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			<-start
			errs[w] = db.Transaction(func(tx *gorm.DB) error {
				items, err := repo.AutoReject(context.Background(), tx, cutoff)
				if err != nil {
					return err
				}
				results[w] = items
				// 事务里多停留一会，让并发事务真正撞上行锁而不是串行执行
				time.Sleep(50 * time.Millisecond)
				return nil
			})
		}(w)
	}
	close(start)
	wg.Wait()

	for w, err := range errs {
		if err != nil {
			t.Fatalf("worker %d auto reject failed: %v", w, err)
		}
	}

	seen := make(map[int64]int)
	for _, items := range results {
		for _, item := range items {
			seen[item.ID]++
		}
	}
	if len(seen) != total {
		t.Fatalf("expected %d submissions handled, got %d", total, len(seen))
	}
	for id, count := range seen {
		if count != 1 {
			t.Fatalf("submission %d was handled %d times", id, count)
		}
	}

	var rejected int64
	if err := db.Model(&model.Submission{}).
		Where("status = ?", model.StatusRejected).
		Count(&rejected).Error; err != nil {
		t.Fatalf("count rejected: %v", err)
	}
	if rejected != total {
		t.Fatalf("expected %d rejected submissions, got %d", total, rejected)
	}
}

// TestAutoRejectSkipsRecentlyRequested 只处理超过等待时长的记录，
// 且已人工审核离开 need_revision 的记录不会被覆盖。
func TestAutoRejectSkipsRecentlyRequested(t *testing.T) {
	db := setupRepositoryTestDB(t, &model.Submission{})
	repo := NewSubmissionRepo(db)

	cutoff := time.Now().Add(-time.Hour)
	expired := cutoff.Add(-time.Minute)
	fresh := cutoff.Add(time.Minute)
	rows := []model.Submission{
		{Submitter: "creator", FileName: "expired.ttml", Status: model.StatusNeedRevision, RevisionRequestedAt: &expired},
		{Submitter: "creator", FileName: "fresh.ttml", Status: model.StatusNeedRevision, RevisionRequestedAt: &fresh},
		{Submitter: "creator", FileName: "approved.ttml", Status: model.StatusApproved, RevisionRequestedAt: &expired},
	}
	for i := range rows {
		if err := db.Create(&rows[i]).Error; err != nil {
			t.Fatalf("create submission: %v", err)
		}
	}

	var got []model.Submission
	if err := db.Transaction(func(tx *gorm.DB) error {
		items, err := repo.AutoReject(context.Background(), tx, cutoff)
		got = items
		return err
	}); err != nil {
		t.Fatalf("auto reject: %v", err)
	}

	if len(got) != 1 || got[0].FileName != "expired.ttml" {
		t.Fatalf("expected only expired.ttml to be rejected, got %+v", got)
	}
}
