package service

import (
	"encoding/json"
	"testing"

	"github.com/amll-dev/amll-hub/backend/internal/infrastructure"
	"github.com/amll-dev/amll-hub/backend/internal/infrastructure/device"
)

// 滚动升级期间 Redis 里同时存在新旧两种 OAuth state 值，解析必须都认
func TestParseGithubOAuthState(t *testing.T) {
	meta := infrastructure.LoginMeta{DeviceID: "dev-1", ClientIP: "1.2.3.4", UserAgent: "UA", Hints: device.Hints{Model: "SM-S938B", Platform: "Android", PlatformVersion: "15.0.0", Form: "mobile"}}
	payload, _ := json.Marshal(githubOAuthState{Username: "alice", Meta: meta})

	t.Run("新 JSON（匿名登录）", func(t *testing.T) {
		raw, _ := json.Marshal(githubOAuthState{Meta: meta})
		username, got := parseGithubOAuthState(string(raw))
		if username != "" || got.DeviceID != "dev-1" || got.UserAgent != "UA" || got.Hints.Model != "SM-S938B" {
			t.Fatalf("got username=%q meta=%+v", username, got)
		}
	})

	t.Run("新 JSON（已登录绑定）", func(t *testing.T) {
		username, got := parseGithubOAuthState(string(payload))
		if username != "alice" || got.ClientIP != "1.2.3.4" {
			t.Fatalf("got username=%q meta=%+v", username, got)
		}
	})

	t.Run("旧值纯用户名", func(t *testing.T) {
		username, got := parseGithubOAuthState("alice")
		if username != "alice" || got.DeviceID != "" {
			t.Fatalf("got username=%q meta=%+v", username, got)
		}
	})

	t.Run("旧值空串（匿名）", func(t *testing.T) {
		username, got := parseGithubOAuthState("")
		if username != "" || got.DeviceID != "" {
			t.Fatalf("got username=%q meta=%+v", username, got)
		}
	})
}
