package service

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/model"
)

type fakePluginAuthRepo struct {
	mu     sync.Mutex
	nextID int64
	rows   map[int64]*model.PluginAuthorization
}

func newFakePluginAuthRepo() *fakePluginAuthRepo {
	return &fakePluginAuthRepo{rows: map[int64]*model.PluginAuthorization{}}
}

func (r *fakePluginAuthRepo) clone(row *model.PluginAuthorization) *model.PluginAuthorization {
	cp := *row
	return &cp
}

func (r *fakePluginAuthRepo) Create(_ context.Context, auth *model.PluginAuthorization) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.nextID++
	auth.ID = r.nextID
	r.rows[auth.ID] = r.clone(auth)
	return nil
}

func (r *fakePluginAuthRepo) GetActiveByTokenHash(_ context.Context, tokenHash string) (*model.PluginAuthorization, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, row := range r.rows {
		if row.TokenHash == tokenHash && row.RevokedAt == nil {
			return r.clone(row), nil
		}
	}
	return nil, nil
}

func (r *fakePluginAuthRepo) TouchLastUsed(_ context.Context, id int64, at time.Time) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if row, ok := r.rows[id]; ok {
		t := at
		row.LastUsedAt = &t
	}
	return nil
}

func (r *fakePluginAuthRepo) ListActiveByUser(_ context.Context, userID string) ([]model.PluginAuthorization, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]model.PluginAuthorization, 0)
	for _, row := range r.rows {
		if row.UserID == userID && row.RevokedAt == nil {
			out = append(out, *r.clone(row))
		}
	}
	return out, nil
}

func (r *fakePluginAuthRepo) Revoke(_ context.Context, id int64, userID string, at time.Time) (bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	row, ok := r.rows[id]
	if !ok || row.UserID != userID || row.RevokedAt != nil {
		return false, nil
	}
	t := at
	row.RevokedAt = &t
	return true, nil
}

func (r *fakePluginAuthRepo) RevokeByID(_ context.Context, id int64, at time.Time) (bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	row, ok := r.rows[id]
	if !ok || row.RevokedAt != nil {
		return false, nil
	}
	t := at
	row.RevokedAt = &t
	return true, nil
}

type fakePluginDeviceStore struct {
	mu      sync.Mutex
	devices map[string][]byte
	codes   map[string]string
	locks   map[string]bool
}

func newFakePluginDeviceStore() *fakePluginDeviceStore {
	return &fakePluginDeviceStore{
		devices: map[string][]byte{},
		codes:   map[string]string{},
		locks:   map[string]bool{},
	}
}

func (s *fakePluginDeviceStore) SetDevice(_ context.Context, deviceKey string, state *PluginDeviceState, _ time.Duration) error {
	payload, err := json.Marshal(state)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.devices[deviceKey] = payload
	return nil
}

func (s *fakePluginDeviceStore) GetDevice(_ context.Context, deviceKey string) (*PluginDeviceState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	raw, ok := s.devices[deviceKey]
	if !ok {
		return nil, nil
	}
	var state PluginDeviceState
	if err := json.Unmarshal(raw, &state); err != nil {
		return nil, err
	}
	return &state, nil
}

func (s *fakePluginDeviceStore) DeleteDevice(_ context.Context, deviceKey string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.devices, deviceKey)
	return nil
}

func (s *fakePluginDeviceStore) SetCode(_ context.Context, userCode, deviceKey string, _ time.Duration) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.codes[userCode] = deviceKey
	return nil
}

func (s *fakePluginDeviceStore) ResolveCode(_ context.Context, userCode string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.codes[userCode], nil
}

func (s *fakePluginDeviceStore) DeleteCode(_ context.Context, userCode string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.codes, userCode)
	return nil
}

func (s *fakePluginDeviceStore) Lock(_ context.Context, deviceKey string, _ time.Duration) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.locks[deviceKey] {
		return false, nil
	}
	s.locks[deviceKey] = true
	return true, nil
}

func (s *fakePluginDeviceStore) Unlock(_ context.Context, deviceKey string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.locks, deviceKey)
}

func newTestPluginAuthService() (*PluginAuthService, *fakePluginAuthRepo, *fakePluginDeviceStore) {
	repo := newFakePluginAuthRepo()
	store := newFakePluginDeviceStore()
	return newPluginAuthServiceWithDeps(repo, store, "https://amllhub.example/"), repo, store
}

func TestPluginAuthDeviceFlowApproveAndPoll(t *testing.T) {
	ctx := context.Background()
	svc, repo, _ := newTestPluginAuthService()

	start, err := svc.StartDevice(ctx, StartDeviceInput{
		PluginID:      "amllhub.auth",
		PluginName:    "AMLL Hub",
		PluginVersion: "1.0.0",
		Scopes:        []string{PluginScopeLyricsSubmit, PluginScopeProfileRead, PluginScopeProfileRead},
	})
	if err != nil {
		t.Fatalf("StartDevice: %v", err)
	}
	if start.DeviceCode == "" || start.ExpiresIn <= 0 || start.Interval <= 0 {
		t.Fatalf("unexpected start result: %+v", start)
	}
	if !strings.HasPrefix(start.VerificationURL, "https://amllhub.example/plugin-auth?code=") {
		t.Fatalf("unexpected verification url: %s", start.VerificationURL)
	}
	if len(start.UserCode) != 9 || start.UserCode[4] != '-' {
		t.Fatalf("unexpected user code format: %q", start.UserCode)
	}

	info, err := svc.GetDevice(ctx, strings.ToLower(start.UserCode))
	if err != nil {
		t.Fatalf("GetDevice: %v", err)
	}
	if info.Status != PluginAuthStatusPending || info.PluginName != "AMLL Hub" || len(info.Scopes) != 2 {
		t.Fatalf("unexpected device info: %+v", info)
	}
	// 权限按固定顺序展示，且不包含未请求的 lyrics:search
	if info.Scopes[0].ID != PluginScopeProfileRead || info.Scopes[1].ID != PluginScopeLyricsSubmit {
		t.Fatalf("unexpected scope order: %+v", info.Scopes)
	}
	if info.Scopes[0].Description == "" {
		t.Fatal("scope description should be present for authorization page")
	}

	polled, err := svc.PollDevice(ctx, start.DeviceCode)
	if err != nil || polled.Status != PluginAuthStatusPending {
		t.Fatalf("expected pending poll, got %+v err=%v", polled, err)
	}

	approved, err := svc.ApproveDevice(ctx, start.UserCode, "org/alice", PluginAuthUser{
		Name:        "alice",
		DisplayName: "爱丽丝",
		Avatar:      "https://example.com/a.png",
	})
	if err != nil {
		t.Fatalf("ApproveDevice: %v", err)
	}
	if approved.Status != PluginAuthStatusApproved || approved.AuthorizationID == 0 {
		t.Fatalf("unexpected approve result: %+v", approved)
	}

	info, _ = svc.GetDevice(ctx, start.UserCode)
	if info.Status != PluginAuthStatusApproved {
		t.Fatalf("expected approved status, got %+v", info)
	}

	polled, err = svc.PollDevice(ctx, start.DeviceCode)
	if err != nil {
		t.Fatalf("PollDevice approved: %v", err)
	}
	if polled.Status != PluginAuthStatusApproved || !strings.HasPrefix(polled.Token, pluginAuthTokenPrefix) {
		t.Fatalf("unexpected approved poll: %+v", polled)
	}
	token := polled.Token
	if polled.User == nil || polled.User.Name != "alice" || polled.User.DisplayName != "爱丽丝" {
		t.Fatalf("unexpected user: %+v", polled.User)
	}
	// 令牌一次性下发，再轮询应为过期
	polled, err = svc.PollDevice(ctx, start.DeviceCode)
	if err != nil || polled.Status != PluginAuthStatusExpired {
		t.Fatalf("expected expired after consume, got %+v err=%v", polled, err)
	}

	// 数据库只保存令牌摘要
	row := repo.rows[approved.AuthorizationID]
	if row == nil || row.TokenHash == "" || row.TokenHash == token {
		t.Fatalf("authorization row should store token hash only: %+v", row)
	}
	if strings.Contains(row.TokenHash, token) {
		t.Fatal("token hash should not contain plaintext token")
	}

	identity, err := svc.ValidatePluginToken(ctx, token)
	if err != nil {
		t.Fatalf("ValidatePluginToken: %v", err)
	}
	if identity.UserName != "alice" || identity.PluginID != "amllhub.auth" || len(identity.Scopes) != 2 {
		t.Fatalf("unexpected identity: %+v", identity)
	}

	list, err := svc.ListAuthorizations(ctx, "org/alice")
	if err != nil || len(list) != 1 {
		t.Fatalf("ListAuthorizations: %+v err=%v", list, err)
	}
	if list[0].PluginName != "AMLL Hub" || len(list[0].Scopes) != 2 {
		t.Fatalf("unexpected list item: %+v", list[0])
	}

	// 其他用户不能撤销
	if err := svc.RevokeAuthorization(ctx, "org/bob", approved.AuthorizationID); !errors.Is(err, ErrPluginAuthNotFound) {
		t.Fatalf("expected not found for other user, got %v", err)
	}
	if err := svc.RevokeAuthorization(ctx, "org/alice", approved.AuthorizationID); err != nil {
		t.Fatalf("RevokeAuthorization: %v", err)
	}
	if _, err := svc.ValidatePluginToken(ctx, token); !errors.Is(err, ErrPluginTokenInvalid) {
		t.Fatalf("expected invalid token after revoke, got %v", err)
	}
	list, _ = svc.ListAuthorizations(ctx, "org/alice")
	if len(list) != 0 {
		t.Fatalf("expected empty list after revoke, got %+v", list)
	}
}

func TestPluginAuthDenyFlow(t *testing.T) {
	ctx := context.Background()
	svc, _, store := newTestPluginAuthService()
	start, err := svc.StartDevice(ctx, StartDeviceInput{
		PluginID:   "amllhub.auth",
		PluginName: "AMLL Hub",
		Scopes:     []string{PluginScopeProfileRead},
	})
	if err != nil {
		t.Fatalf("StartDevice: %v", err)
	}
	if err := svc.DenyDevice(ctx, start.UserCode); err != nil {
		t.Fatalf("DenyDevice: %v", err)
	}
	info, _ := svc.GetDevice(ctx, start.UserCode)
	if info.Status != PluginAuthStatusDenied {
		t.Fatalf("expected denied status, got %+v", info)
	}
	polled, err := svc.PollDevice(ctx, start.DeviceCode)
	if err != nil || polled.Status != PluginAuthStatusDenied {
		t.Fatalf("expected denied poll, got %+v err=%v", polled, err)
	}
	if len(store.devices) != 0 || len(store.codes) != 0 {
		t.Fatalf("device state should be cleaned up after denied poll: %+v %+v", store.devices, store.codes)
	}
	polled, _ = svc.PollDevice(ctx, start.DeviceCode)
	if polled.Status != PluginAuthStatusExpired {
		t.Fatalf("expected expired after cleanup, got %+v", polled)
	}
}

func TestPluginAuthRejectsInvalidInputAndConflicts(t *testing.T) {
	ctx := context.Background()
	svc, _, _ := newTestPluginAuthService()

	cases := []StartDeviceInput{
		{PluginID: "Bad ID", PluginName: "x", Scopes: []string{PluginScopeProfileRead}},
		{PluginID: "amllhub.auth", PluginName: "", Scopes: []string{PluginScopeProfileRead}},
		{PluginID: "amllhub.auth", PluginName: "AMLL Hub", Scopes: nil},
		{PluginID: "amllhub.auth", PluginName: "AMLL Hub", Scopes: []string{"admin:all"}},
	}
	for _, in := range cases {
		if _, err := svc.StartDevice(ctx, in); !errors.Is(err, ErrInvalidInput) {
			t.Fatalf("expected invalid input for %+v, got %v", in, err)
		}
	}

	if info, err := svc.GetDevice(ctx, "NOPE-CODE"); err != nil || info.Status != PluginAuthStatusExpired {
		t.Fatalf("expected expired for unknown code, got %+v err=%v", info, err)
	}
	if _, err := svc.ApproveDevice(ctx, "AAAA-AAAA", "org/alice", PluginAuthUser{Name: "alice"}); !errors.Is(err, ErrPluginAuthCodeExpired) {
		t.Fatalf("expected expired approve, got %v", err)
	}

	start, err := svc.StartDevice(ctx, StartDeviceInput{
		PluginID:   "amllhub.auth",
		PluginName: "AMLL Hub",
		Scopes:     []string{PluginScopeProfileRead},
	})
	if err != nil {
		t.Fatalf("StartDevice: %v", err)
	}
	if _, err := svc.ApproveDevice(ctx, start.UserCode, "org/alice", PluginAuthUser{Name: "alice"}); err != nil {
		t.Fatalf("first approve: %v", err)
	}
	if _, err := svc.ApproveDevice(ctx, start.UserCode, "org/alice", PluginAuthUser{Name: "alice"}); !errors.Is(err, ErrPluginAuthCodeHandled) {
		t.Fatalf("expected handled conflict on second approve, got %v", err)
	}
	if err := svc.DenyDevice(ctx, start.UserCode); !errors.Is(err, ErrPluginAuthCodeHandled) {
		t.Fatalf("expected handled conflict on deny after approve, got %v", err)
	}
}

func TestPluginAuthTokenValidationAndSelfRevoke(t *testing.T) {
	ctx := context.Background()
	svc, repo, _ := newTestPluginAuthService()

	if _, err := svc.ValidatePluginToken(ctx, "not-a-token"); !errors.Is(err, ErrPluginTokenInvalid) {
		t.Fatalf("expected invalid token, got %v", err)
	}
	if _, err := svc.ValidatePluginToken(ctx, pluginAuthTokenPrefix); !errors.Is(err, ErrPluginTokenInvalid) {
		t.Fatalf("expected invalid token for prefix-only, got %v", err)
	}

	start, err := svc.StartDevice(ctx, StartDeviceInput{
		PluginID:      "amllhub.auth",
		PluginName:    "AMLL Hub",
		PluginVersion: "1.0.0",
		Scopes:        []string{PluginScopeProfileRead, PluginScopeLyricsSearch, PluginScopeLyricsSubmit},
	})
	if err != nil {
		t.Fatalf("StartDevice: %v", err)
	}
	approved, err := svc.ApproveDevice(ctx, start.UserCode, "org/alice", PluginAuthUser{Name: "alice"})
	if err != nil {
		t.Fatalf("ApproveDevice: %v", err)
	}
	polled, _ := svc.PollDevice(ctx, start.DeviceCode)

	if err := svc.RevokeSelf(ctx, approved.AuthorizationID); err != nil {
		t.Fatalf("RevokeSelf: %v", err)
	}
	if row := repo.rows[approved.AuthorizationID]; row == nil || row.RevokedAt == nil {
		t.Fatalf("expected revoked_at set, got %+v", row)
	}
	if _, err := svc.ValidatePluginToken(ctx, polled.Token); !errors.Is(err, ErrPluginTokenInvalid) {
		t.Fatalf("expected invalid token after self revoke, got %v", err)
	}
}

type fakePluginRegistry struct {
	err   error
	calls int
}

func (r *fakePluginRegistry) VerifyPluginForAuthorization(_ context.Context, _, _, _ string) error {
	r.calls++
	return r.err
}

func TestPluginAuthStartDeviceValidatesRegistry(t *testing.T) {
	ctx := context.Background()
	svc, _, _ := newTestPluginAuthService()
	registry := &fakePluginRegistry{}
	svc.SetRegistry(registry)
	start, err := svc.StartDevice(ctx, StartDeviceInput{
		PluginID:   "amllhub.auth",
		PluginName: "AMLL Hub",
		Scopes:     []string{PluginScopeProfileRead},
	})
	if err != nil || start.DeviceCode == "" {
		t.Fatalf("registered plugin should start: start=%+v err=%v", start, err)
	}
	if registry.calls != 1 {
		t.Fatalf("registry calls = %d, want 1", registry.calls)
	}
	registry.err = ErrInvalidInput
	if _, err := svc.StartDevice(ctx, StartDeviceInput{
		PluginID:   "evil.site",
		PluginName: "AMLL Hub",
		Scopes:     []string{PluginScopeLyricsSubmit},
	}); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("unregistered plugin should be rejected, got %v", err)
	}
}

func TestPluginAuthRoleScopesHelpers(t *testing.T) {
	if _, ok := normalizePluginScopes([]string{PluginScopeLyricsSearch, "unknown"}); ok {
		t.Fatal("unknown scope should be rejected")
	}
	scopes, ok := normalizePluginScopes([]string{PluginScopeLyricsSubmit, PluginScopeLyricsSearch, PluginScopeProfileRead})
	if !ok || strings.Join(scopes, ",") != "profile:read,lyrics:search,lyrics:submit" {
		t.Fatalf("unexpected normalized scopes: %v ok=%v", scopes, ok)
	}
	if code, ok := normalizePluginUserCode(" abcd-efgh "); !ok || code != "ABCDEFGH" {
		t.Fatalf("unexpected normalized code: %q ok=%v", code, ok)
	}
	if _, ok := normalizePluginUserCode("ABCD-EFG0"); ok {
		t.Fatal("ambiguous charset char 0 should be rejected")
	}
}
