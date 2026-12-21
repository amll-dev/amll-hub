package router

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAMLLAPICORSAllowsAnyOrigin(t *testing.T) {
	t.Setenv("CORS_ALLOWED_ORIGINS", "https://amllhub.bikonoo.com,https://hub.amll.dev")
	r := New(RouterDeps{})

	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodOptions, "/v1/lyrics/search", nil)
	req.Header.Set("Origin", "https://player.amll.dev")
	req.Header.Set("Access-Control-Request-Method", http.MethodGet)
	req.Header.Set("Access-Control-Request-Headers", "X-Client-Header")
	r.ServeHTTP(w, req)

	if w.Code != http.StatusNoContent {
		t.Fatalf("preflight status = %d, want 204", w.Code)
	}
	if got := w.Header().Get("Access-Control-Allow-Origin"); got != "*" {
		t.Errorf("Access-Control-Allow-Origin = %q, want *", got)
	}
	if got := w.Header().Get("Access-Control-Allow-Headers"); got != "*" {
		t.Errorf("Access-Control-Allow-Headers = %q, want *", got)
	}

	// 未知的 /v1 路径也不应被站点白名单拒绝，而是正常进入路由返回 404
	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/v1/__cors_probe__", nil)
	req.Header.Set("Origin", "https://player.amll.dev")
	r.ServeHTTP(w, req)
	if w.Code == http.StatusForbidden {
		t.Fatalf("unexpected 403 for /v1 cross-origin request")
	}
	if got := w.Header().Get("Access-Control-Allow-Origin"); got != "*" {
		t.Errorf("GET Access-Control-Allow-Origin = %q, want *", got)
	}
}

func TestDocumentedPublicHubAPICORSAllowsAnyOrigin(t *testing.T) {
	t.Setenv("CORS_ALLOWED_ORIGINS", "https://amllhub.bikonoo.com")
	r := New(RouterDeps{})

	preflight := func(method, path, origin, reqMethod, reqHeaders string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(method, path, nil)
		req.Header.Set("Origin", origin)
		if reqMethod != "" {
			req.Header.Set("Access-Control-Request-Method", reqMethod)
		}
		if reqHeaders != "" {
			req.Header.Set("Access-Control-Request-Headers", reqHeaders)
		}
		r.ServeHTTP(w, req)
		return w
	}

	// 公开 GET 接口
	w := preflight(http.MethodOptions, "/api/v1/search", "https://third-party.example", http.MethodGet, "authorization")
	if w.Code != http.StatusNoContent {
		t.Fatalf("public GET preflight status = %d, want 204", w.Code)
	}
	if got := w.Header().Get("Access-Control-Allow-Origin"); got != "*" {
		t.Errorf("public GET ACAO = %q, want *", got)
	}
	if got := w.Header().Get("Access-Control-Allow-Headers"); !strings.Contains(got, "Authorization") {
		t.Errorf("public GET ACAH = %q, want Authorization allowed", got)
	}

	// 文档公开的只读 POST（歌词解析）
	w = preflight(http.MethodOptions, "/api/v1/lyrics/parse", "https://third-party.example", http.MethodPost, "content-type")
	if w.Code != http.StatusNoContent {
		t.Fatalf("public POST preflight status = %d, want 204", w.Code)
	}
	if got := w.Header().Get("Access-Control-Allow-Origin"); got != "*" {
		t.Errorf("public POST ACAO = %q, want *", got)
	}

	// 受保护的写接口不能借跨域白名单绕过
	w = preflight(http.MethodOptions, "/api/v1/submissions/123/review", "https://third-party.example", http.MethodPost, "authorization,content-type")
	if w.Code != http.StatusForbidden {
		t.Fatalf("protected POST preflight status = %d, want 403", w.Code)
	}

	// 私有资料 GET 不在公开只读白名单内
	w = preflight(http.MethodOptions, "/api/v1/users/me/preferences", "https://third-party.example", http.MethodGet, "authorization")
	if w.Code != http.StatusForbidden {
		t.Fatalf("private GET preflight status = %d, want 403", w.Code)
	}
}

func TestSiteAPICORSKeepsWhitelist(t *testing.T) {
	t.Setenv("CORS_ALLOWED_ORIGINS", "https://amllhub.bikonoo.com")
	r := New(RouterDeps{})

	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/__cors_probe__", nil)
	req.Header.Set("Origin", "https://evil.example")
	r.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("disallowed origin status = %d, want 403", w.Code)
	}

	w = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/__cors_probe__", nil)
	req.Header.Set("Origin", "https://amllhub.bikonoo.com")
	r.ServeHTTP(w, req)
	if w.Code == http.StatusForbidden {
		t.Fatalf("allowed origin got 403")
	}
	if got := w.Header().Get("Access-Control-Allow-Origin"); got != "https://amllhub.bikonoo.com" {
		t.Errorf("Access-Control-Allow-Origin = %q", got)
	}
}
