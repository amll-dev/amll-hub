package router

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestIsPublicHubEndpoint(t *testing.T) {
	cases := []struct {
		method string
		path   string
		want   bool
	}{
		{http.MethodGet, "/health", true},
		{http.MethodGet, "/api/v1/search", true},
		{http.MethodGet, "/api/v1/search/counts", true},
		{http.MethodGet, "/api/v1/stats", true},
		{http.MethodGet, "/api/v1/latest-songs", true},
		{http.MethodGet, "/api/v1/sync/status", true},
		{http.MethodGet, "/api/v1/lyrics/raw-lyrics/a.ttml", true},
		{http.MethodHead, "/api/v1/lyrics/raw-lyrics/a.ttml", true},
		{http.MethodGet, "/api/v1/lyrics/versions/a.ttml", true},
		{http.MethodGet, "/api/v1/lyrics/view/a.ttml", true},
		{http.MethodPost, "/api/v1/lyrics/parse", true},
		{http.MethodPost, "/api/v1/songs/batch", true},
		{http.MethodPost, "/api/v1/search-lyrics", true},
		{http.MethodPost, "/api/v1/search-ip/match", true},
		{http.MethodGet, "/api/v1/submissions", true},
		{http.MethodGet, "/api/v1/submissions/123", true},
		{http.MethodGet, "/api/v1/submissions/123/ttml", true},
		{http.MethodGet, "/api/v1/submissions/123/versions", true},
		{http.MethodGet, "/api/v1/submissions/123/versions/9/ttml", true},
		{http.MethodGet, "/api/v1/submissions/123/comments", true},
		{http.MethodGet, "/api/v1/submissions/123/petitions", true},
		{http.MethodGet, "/api/v1/submissions/123/placeholders", true},
		{http.MethodGet, "/api/v1/submissions/stats", false},
		{http.MethodGet, "/api/v1/lyric-requests", true},
		{http.MethodGet, "/api/v1/lyric-requests/hot", true},
		{http.MethodGet, "/api/v1/lyric-requests/1", true},
		{http.MethodGet, "/api/v1/lyric-requests/1/comments", true},
		{http.MethodGet, "/api/v1/lyric-requests/mine", false},
		{http.MethodGet, "/api/v1/lyric-placeholders", true},
		{http.MethodGet, "/api/v1/lyric-placeholders/1", true},
		{http.MethodGet, "/api/v1/lyric-placeholders/1/comments", true},
		{http.MethodGet, "/api/v1/lyric-placeholders/mine", false},
		{http.MethodGet, "/api/v1/daily-recommendations", true},
		{http.MethodGet, "/api/v1/daily-recommendations/today", true},
		{http.MethodGet, "/api/v1/daily-recommendations/date/2026-12-17", true},
		{http.MethodGet, "/api/v1/daily-recommendations/image/k", true},
		{http.MethodGet, "/api/v1/daily-recommendations/like/1", false},
		{http.MethodGet, "/api/v1/users/search", true},
		{http.MethodGet, "/api/v1/users/roles", true},
		{http.MethodGet, "/api/v1/users/qynb114", true},
		{http.MethodGet, "/api/v1/users/qynb114/submissions", true},
		{http.MethodGet, "/api/v1/users/qynb114/feed", true},
		{http.MethodGet, "/api/v1/users/qynb114/github-lyrics", true},
		{http.MethodGet, "/api/v1/users/qynb114/highlights", true},
		{http.MethodGet, "/api/v1/users/qynb114/activity", true},
		{http.MethodGet, "/api/v1/users/me", false},
		{http.MethodGet, "/api/v1/users/me/preferences", false},
		{http.MethodGet, "/api/v1/users/me/activity", false},
		{http.MethodGet, "/api/v1/store/catalog.json", true},
		{http.MethodGet, "/api/v1/store/plugins", true},
		{http.MethodGet, "/api/v1/store/plugins/demo", true},
		{http.MethodGet, "/api/v1/store/plugins/demo/icon", true},
		{http.MethodGet, "/api/v1/store/plugins/demo/comments", true},
		{http.MethodGet, "/api/v1/store/stats", true},
		{http.MethodGet, "/api/v1/store/artifacts/a.zip", true},
		{http.MethodGet, "/api/v1/store/my/plugins", false},
		{http.MethodGet, "/api/v1/store/review/queue", false},
		{http.MethodGet, "/api/v1/docs", true},
		{http.MethodGet, "/api/v1/docs/nav", true},
		{http.MethodGet, "/api/v1/docs/api-overview", true},
		{http.MethodGet, "/api/v1/manage/docs", false},
		{http.MethodGet, "/api/v1/reviewer-recruitment/active", true},
		{http.MethodGet, "/api/v1/search-ip/image/k", true},
		{http.MethodGet, "/api/v1/index/raw-lyrics/a.ttml", true},
		{http.MethodGet, "/api/v1/uploads/file/k", true},
		// 非公开 / 写接口
		{http.MethodGet, "/api/v1/auth/profile", false},
		{http.MethodPost, "/api/v1/auth/login", false},
		{http.MethodPost, "/api/v1/submissions", false},
		{http.MethodPost, "/api/v1/submissions/123/comments", false},
		{http.MethodPost, "/api/v1/submissions/123/review", false},
		{http.MethodPost, "/api/v1/daily-recommendations/upload-temp", false},
		{http.MethodPut, "/api/v1/users/me/preferences", false},
		{http.MethodGet, "/api/v1/notifications", false},
		{http.MethodGet, "/api/v1/manage/docs", false},
		{http.MethodGet, "/api/v1/admin/reviewers", false},
		{http.MethodPost, "/api/v1/sync", false},
	}
	for _, tc := range cases {
		if got := isPublicHubEndpoint(tc.method, tc.path); got != tc.want {
			t.Errorf("isPublicHubEndpoint(%s %s) = %v, want %v", tc.method, tc.path, got, tc.want)
		}
	}
}

func TestPublicHUBPreflightUsesRequestedMethod(t *testing.T) {
	gin.SetMode(gin.TestMode)
	newCtx := func(method, path, reqMethod string) *gin.Context {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		req := httptest.NewRequest(method, path, nil)
		if reqMethod != "" {
			req.Header.Set("Access-Control-Request-Method", reqMethod)
		}
		c.Request = req
		return c
	}

	if !isPublicHubCORSRequest(newCtx(http.MethodOptions, "/api/v1/lyrics/parse", http.MethodPost)) {
		t.Error("POST preflight for /api/v1/lyrics/parse should be public")
	}
	if isPublicHubCORSRequest(newCtx(http.MethodOptions, "/api/v1/submissions", http.MethodPost)) {
		t.Error("POST preflight for /api/v1/submissions should stay private")
	}
}
