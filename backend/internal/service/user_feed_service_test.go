package service

import (
	"context"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/google/uuid"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

// setupServiceTestDB 在独立 schema 里建表，测试结束自动清理。
//
// search_path 写进 DSN 而不是靠 `SET search_path`：后者只影响单条连接，
// 连接池换连接（并发 goroutine / AutoMigrate 之后的查询）就会丢 schema。
func setupServiceTestDB(t *testing.T, models ...any) *gorm.DB {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL to run PostgreSQL service tests")
	}

	admin, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatalf("connect test database: %v", err)
	}
	adminPool, err := admin.DB()
	if err != nil {
		t.Fatalf("get admin sql pool: %v", err)
	}

	schema := "service_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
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

// TestListFeedPaginationAndTotals 主页投稿列表：分支先排序取前 N 行再合并，
// 分页、总数与跨类型排序都必须保持正确。
func TestListFeedPaginationAndTotals(t *testing.T) {
	db := setupServiceTestDB(t,
		&model.Submission{},
		&model.DailyRecommendation{},
		&model.SearchIPSubmission{},
		&model.LyricRequest{},
		&model.LyricPlaceholder{},
		&model.Plugin{},
	)
	svc := NewUserHighlightService(db)
	base := time.Now().Add(-24 * time.Hour).Truncate(time.Second)

	for i := 0; i < 4; i++ {
		ts := base.Add(time.Duration(i) * time.Minute)
		sub := model.Submission{
			Title:     "approved-" + string(rune('a'+i)),
			FileName:  "approved.ttml",
			Submitter: "alice",
			Status:    model.StatusApproved,
			CreatedAt: ts,
			UpdatedAt: ts,
		}
		if err := db.Create(&sub).Error; err != nil {
			t.Fatalf("seed submission: %v", err)
		}
	}
	pendingTs := base.Add(10 * time.Minute)
	pending := model.Submission{
		Title:     "pending",
		FileName:  "pending.ttml",
		Submitter: "alice",
		Status:    model.StatusPending,
		CreatedAt: pendingTs,
		UpdatedAt: pendingTs,
	}
	if err := db.Create(&pending).Error; err != nil {
		t.Fatalf("seed pending submission: %v", err)
	}

	for i := 0; i < 2; i++ {
		ts := base.Add(time.Duration(20+i) * time.Minute)
		plugin := model.Plugin{
			PluginKey:     "plugin-" + string(rune('a'+i)),
			Name:          "plugin-" + string(rune('a'+i)),
			OwnerUsername: "alice",
			Status:        "active",
			CreatedAt:     ts,
			UpdatedAt:     ts,
		}
		if err := db.Create(&plugin).Error; err != nil {
			t.Fatalf("seed plugin: %v", err)
		}
	}

	ctx := context.Background()

	// 访客：4 条歌词 + 2 个插件，按 created_at 倒序
	page1, err := svc.ListFeed(ctx, "alice", false, PublicFeedQuery{Page: 1, Limit: 2})
	if err != nil {
		t.Fatalf("list feed page 1: %v", err)
	}
	if page1.Total != 6 {
		t.Fatalf("expected total 6, got %d", page1.Total)
	}
	if len(page1.Items) != 2 || page1.Items[0].Type != FeedTypePlugin || page1.Items[1].Type != FeedTypePlugin {
		t.Fatalf("unexpected first page order: %+v", page1.Items)
	}

	page2, err := svc.ListFeed(ctx, "alice", false, PublicFeedQuery{Page: 2, Limit: 2})
	if err != nil {
		t.Fatalf("list feed page 2: %v", err)
	}
	if len(page2.Items) != 2 || page2.Items[0].Type != FeedTypeLyric {
		t.Fatalf("unexpected second page: %+v", page2.Items)
	}

	page3, err := svc.ListFeed(ctx, "alice", false, PublicFeedQuery{Page: 3, Limit: 2})
	if err != nil {
		t.Fatalf("list feed page 3: %v", err)
	}
	if len(page3.Items) != 2 || page3.Total != 6 {
		t.Fatalf("unexpected third page: %+v", page3.Items)
	}

	page4, err := svc.ListFeed(ctx, "alice", false, PublicFeedQuery{Page: 4, Limit: 2})
	if err != nil {
		t.Fatalf("list feed page 4: %v", err)
	}
	if len(page4.Items) != 0 || page4.Total != 6 {
		t.Fatalf("expected empty page 4 with total 6, got %+v", page4)
	}

	// 深分页被夹住，不应产生负数 OFFSET 或 500
	deep, err := svc.ListFeed(ctx, "alice", false, PublicFeedQuery{Page: 1 << 40, Limit: 20})
	if err != nil {
		t.Fatalf("deep page should be clamped: %v", err)
	}
	if len(deep.Items) != 0 || deep.Total != 6 {
		t.Fatalf("unexpected deep page result: %+v", deep)
	}

	// 本人筛选：只有一条待审核歌词
	mine, err := svc.ListFeed(ctx, "alice", true, PublicFeedQuery{
		Type:   FeedTypeLyric,
		Status: model.StatusPending,
		Page:   1,
		Limit:  20,
	})
	if err != nil {
		t.Fatalf("list own pending feed: %v", err)
	}
	if mine.Total != 1 || len(mine.Items) != 1 || mine.Items[0].Title != "pending" {
		t.Fatalf("unexpected own pending feed: %+v", mine)
	}
}
