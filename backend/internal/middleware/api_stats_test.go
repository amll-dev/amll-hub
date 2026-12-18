package middleware

import (
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/gin-gonic/gin"
)

type fakeAPIStatsRecorder struct {
	mu      sync.Mutex
	records []model.APICallRecord
}

func (f *fakeAPIStatsRecorder) Record(rec model.APICallRecord) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.records = append(f.records, rec)
}

func (f *fakeAPIStatsRecorder) snapshot() []model.APICallRecord {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]model.APICallRecord(nil), f.records...)
}

func TestAPIStatsMiddleware_RecordsRouteAndStatus(t *testing.T) {
	gin.SetMode(gin.TestMode)
	recorder := &fakeAPIStatsRecorder{}
	r := gin.New()
	r.Use(APIStats(recorder))
	r.GET("/v1/lyrics/search", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})
	r.GET("/api/v1/lyrics/:folder/:filename", func(c *gin.Context) {
		c.Status(http.StatusNotFound)
	})

	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/v1/lyrics/search?q=hello", nil))

	w2 := httptest.NewRecorder()
	r.ServeHTTP(w2, httptest.NewRequest(http.MethodGet, "/api/v1/lyrics/raw-lyrics/demo.ttml", nil))

	records := recorder.snapshot()
	if len(records) != 2 {
		t.Fatalf("expected 2 records, got %d", len(records))
	}
	first := records[0]
	if first.Endpoint != "/v1/lyrics/search" || first.Method != http.MethodGet || first.Status != 200 {
		t.Errorf("unexpected first record: %+v", first)
	}
	if first.DurationMs < 0 || first.Time.IsZero() {
		t.Errorf("invalid time/duration: %+v", first)
	}
	second := records[1]
	if second.Endpoint != "/api/v1/lyrics/:folder/:filename" || second.Status != 404 {
		t.Errorf("unexpected second record: %+v", second)
	}
}

func TestAPIStatsMiddleware_NilRecorderNoop(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(APIStats(nil))
	r.GET("/v1/lyrics/search", func(c *gin.Context) { c.Status(http.StatusOK) })
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/v1/lyrics/search", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
}
