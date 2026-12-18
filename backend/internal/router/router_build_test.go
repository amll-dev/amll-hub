package router

import "testing"

// 路由树构建回归：gin 要求静态段先于参数段注册，
// 顺序写错会在启动期 panic，这里把风险挡在测试里。
func TestNew_RegistersUserProfileRoutes(t *testing.T) {
	r := New(RouterDeps{})

	want := map[string]bool{
		"GET /api/v1/users/:name":                               false,
		"GET /api/v1/users/:name/submissions":                   false,
		"GET /api/v1/users/:name/feed":                          false,
		"GET /api/v1/users/:name/highlights":                    false,
		"GET /api/v1/users/:name/activity":                      false,
		"GET /api/v1/users/me/activity":                         false,
		"PUT /api/v1/users/me/profile":                          false,
		"POST /api/v1/users/me/banner":                          false,
		"GET /api/v1/users/me/preferences":                      false,
		"PUT /api/v1/users/me/preferences":                      false,
		"POST /api/v1/users/me/preferences/editor-background":   false,
		"DELETE /api/v1/users/me/preferences/editor-background": false,
		"GET /api/v1/users/search":                              false,
		"GET /api/v1/search":                                    false,
		"POST /api/v1/search-lyrics":                            false,
		"GET /api/v1/search/counts":                             false,
		"GET /api/v1/lyrics/versions/:filename":                 false,
		// AMLL TTML API 兼容接口
		"GET /v1/lyrics/search":  false,
		"GET /v1/lyrics/get":     false,
		"GET /v1/lrclib/search":  false,
		"GET /v1/lrclib/get":     false,
		"GET /v1/lrclib/get/:id": false,
		// 投稿广场 / 详情公开读取（静态段 stats 先于参数段注册）
		"GET /api/v1/submissions":                                false,
		"GET /api/v1/submissions/:id":                            false,
		"GET /api/v1/submissions/:id/ttml":                       false,
		"GET /api/v1/submissions/:id/versions":                   false,
		"GET /api/v1/submissions/:id/versions/:versionId/ttml":   false,
		"GET /api/v1/submissions/:id/comments":                   false,
		"GET /api/v1/submissions/:id/petitions":                  false,
		"GET /api/v1/submissions/:id/placeholders":               false,
		"GET /api/v1/submissions/stats":                          false,
		"POST /api/v1/submissions/:id/comments":                  false,
		"GET /api/v1/store/catalog.json":                         false,
		"GET /api/v1/store/artifacts/:file":                      false,
		"GET /api/v1/store/plugins":                              false,
		"GET /api/v1/store/plugins/:key":                         false,
		"POST /api/v1/store/submissions":                         false,
		"POST /api/v1/store/submissions/validate":                false,
		"GET /api/v1/store/my/plugins":                           false,
		"GET /api/v1/store/my/plugins/:key":                      false,
		"PUT /api/v1/store/my/plugins/:key":                      false,
		"GET /api/v1/store/review/queue":                         false,
		"POST /api/v1/store/admin/versions/:id/listing":          false,
		"GET /api/v1/docs":                                       false,
		"GET /api/v1/docs/:slug":                                 false,
		"GET /api/v1/manage/docs":                                false,
		"POST /api/v1/manage/docs/upload":                        false,
		"POST /api/v1/manage/docs/images":                        false,
		"GET /api/v1/manage/docs/:id/revisions":                  false,
		"POST /api/v1/manage/docs/:id/revisions/:revId/rollback": false,
	}
	for _, rt := range r.Routes() {
		key := rt.Method + " " + rt.Path
		if _, ok := want[key]; ok {
			want[key] = true
		}
	}
	for key, ok := range want {
		if !ok {
			t.Errorf("route not registered: %s", key)
		}
	}
}
