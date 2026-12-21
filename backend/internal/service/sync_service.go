package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/config"
	"github.com/amll-dev/amll-hub/backend/internal/infrastructure"
	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
	"github.com/google/uuid"
	logrus "github.com/sirupsen/logrus"
	"gorm.io/gorm"
)

// 与 Worker 约定的平台映射重建标记：老库升级后需要跑一次修复
const (
	platformMappingsRebuildKey     = "platform_mappings_rebuild"
	platformMappingsRebuildVersion = "v2"
)

// remoteCommitCacheTTL fetchRemoteCommit 结果缓存时长。
// 定时同步与外部触发会叠加调用，短时间内的重复触发没必要重复消耗 GitHub 配额。
const remoteCommitCacheTTL = 30 * time.Second

// SyncService 同步触发与状态查询
type SyncService struct {
	cfg          *config.Config
	syncRepo     *repository.SyncRepo
	progressRepo *repository.SyncProgressRepo
	rabbitMQ     *infrastructure.RabbitMQ
	httpClient   *http.Client

	remoteMu  sync.Mutex
	remoteSHA string
	remoteAt  time.Time
}

func NewSyncService(
	cfg *config.Config,
	syncRepo *repository.SyncRepo,
	progressRepo *repository.SyncProgressRepo,
	mq *infrastructure.RabbitMQ,
) *SyncService {
	return &SyncService{
		cfg:          cfg,
		syncRepo:     syncRepo,
		progressRepo: progressRepo,
		rabbitMQ:     mq,
		httpClient:   &http.Client{Timeout: 15 * time.Second},
	}
}

// TriggerSyncResult 触发同步结果
type TriggerSyncResult struct {
	Status           string `json:"status"`
	Message          string `json:"message"`
	RequestID        string `json:"requestId,omitempty"`
	PreviousCommit   string `json:"previousCommit,omitempty"`
	TargetCommit     string `json:"targetCommit,omitempty"`
	StartedAt        string `json:"startedAt,omitempty"`
	QueuePosition    int    `json:"queuePosition,omitempty"`
	CurrentSyncReqID string `json:"currentSyncRequestId,omitempty"`
	CurrentSyncStart string `json:"currentSyncStartedAt,omitempty"`
	LastSyncedCommit string `json:"lastSyncedCommit,omitempty"`
	LastSyncedAt     string `json:"lastSyncedAt,omitempty"`
}

// TriggerSync 触发同步
func (s *SyncService) TriggerSync(ctx context.Context, triggeredBy string) (*TriggerSyncResult, error) {
	return s.triggerSync(ctx, triggeredBy, false)
}

// TriggerFullSync 触发全量同步：忽略 commit 与本地差异，Worker 全量重建
func (s *SyncService) TriggerFullSync(ctx context.Context, triggeredBy string) (*TriggerSyncResult, error) {
	return s.triggerSync(ctx, triggeredBy, true)
}

func (s *SyncService) triggerSync(ctx context.Context, triggeredBy string, forceFull bool) (*TriggerSyncResult, error) {
	requestID := uuid.NewString()
	log := logrus.WithField("request_id", requestID)
	if forceFull {
		log = log.WithField("force_full", true)
	}

	remoteCommit, err := s.fetchRemoteCommit(ctx)
	if err != nil {
		log.WithError(err).Error("fetch remote commit failed")
		return nil, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}

	localCommit, err := s.syncRepo.GetLastSyncedCommit(ctx)
	if err != nil {
		logrus.WithError(err).Error("get last synced commit failed")
		return nil, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}
	lastSyncedAt, _ := s.syncRepo.GetLastSyncedAt(ctx)

	// 平台映射重建尚未完成时，即使 commit 一致也要让 Worker 跑一次：
	// 旧库的唯一约束会把多版本共享的平台 ID 收敛到一首歌上。
	rebuildState, _ := s.syncRepo.GetStateValue(ctx, platformMappingsRebuildKey)
	needsMappingsRebuild := rebuildState != platformMappingsRebuildVersion

	if !forceFull && localCommit != "" && localCommit == remoteCommit && !needsMappingsRebuild {
		return &TriggerSyncResult{
			Status:           "up_to_date",
			Message:          "当前已为最新版本",
			LastSyncedCommit: localCommit,
			LastSyncedAt:     lastSyncedAt,
		}, nil
	}

	running, err := s.syncRepo.GetLatestRunningHistory(ctx)
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		logrus.WithError(err).Error("check running sync failed")
		return nil, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}

	now := time.Now().UTC().Format(time.RFC3339)
	if running != nil {
		if err := s.enqueue(ctx, requestID, triggeredBy, forceFull); err != nil {
			return nil, err
		}
		message := "当前有同步任务进行中，已加入队列等待"
		if forceFull {
			message = "当前有同步任务进行中，全量同步已加入队列等待"
		}
		return &TriggerSyncResult{
			Status:           "queued",
			Message:          message,
			RequestID:        requestID,
			QueuePosition:    1,
			CurrentSyncReqID: "",
			CurrentSyncStart: running.StartedAt.UTC().Format(time.RFC3339),
		}, nil
	}

	if err := s.enqueue(ctx, requestID, triggeredBy, forceFull); err != nil {
		return nil, err
	}

	message := "同步任务已开始"
	if forceFull {
		message = "全量同步任务已开始"
	}
	return &TriggerSyncResult{
		Status:         "syncing",
		Message:        message,
		RequestID:      requestID,
		PreviousCommit: localCommit,
		TargetCommit:   remoteCommit,
		StartedAt:      now,
	}, nil
}

func (s *SyncService) enqueue(ctx context.Context, requestID, triggeredBy string, forceFull bool) error {
	body, _ := json.Marshal(map[string]any{
		"request_id":   requestID,
		"triggered_by": triggeredBy,
		"triggered_at": time.Now().UTC().Format(time.RFC3339),
		"force_full":   forceFull,
	})
	if err := s.rabbitMQ.PublishSyncRequest(body, requestID, triggeredBy); err != nil {
		logrus.WithError(err).Error("publish sync request failed")
		return fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}
	return nil
}

func (s *SyncService) fetchRemoteCommit(ctx context.Context) (string, error) {
	s.remoteMu.Lock()
	if s.remoteSHA != "" && time.Since(s.remoteAt) < remoteCommitCacheTTL {
		sha := s.remoteSHA
		s.remoteMu.Unlock()
		return sha, nil
	}
	s.remoteMu.Unlock()

	apiURL := fmt.Sprintf("https://api.github.com/repos/%s/commits/%s",
		s.cfg.GitHub.Repo, s.cfg.GitHub.Branch)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, apiURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "amll-ttml-api")
	if s.cfg.GitHub.Token != "" {
		req.Header.Set("Authorization", "Bearer "+s.cfg.GitHub.Token)
	}

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer func() {
		if err := resp.Body.Close(); err != nil {
			logrus.Errorf("close response body: %v", err)
		}
	}()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", fmt.Errorf("github api status %d: %s", resp.StatusCode, string(body))
	}

	var data struct {
		SHA string `json:"sha"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&data); err != nil {
		return "", err
	}
	if data.SHA == "" {
		return "", errors.New("empty commit sha")
	}

	s.remoteMu.Lock()
	s.remoteSHA = data.SHA
	s.remoteAt = time.Now()
	s.remoteMu.Unlock()
	return data.SHA, nil
}

// SyncStatusResult 同步状态查询结果
type SyncStatusResult struct {
	Syncing          bool           `json:"syncing"`
	StartedAt        string         `json:"startedAt,omitempty"`
	LastSyncedAt     string         `json:"lastSyncedAt,omitempty"`
	LastSyncedCommit string         `json:"lastSyncedCommit,omitempty"`
	Progress         map[string]any `json:"progress,omitempty"`
}

// GetStatus 查询当前同步状态
func (s *SyncService) GetStatus(ctx context.Context) (*SyncStatusResult, error) {
	running, err := s.syncRepo.GetLatestRunningHistory(ctx)
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}

	if running != nil {
		progress, _ := s.progressRepo.GetProgressByHistoryID(ctx, running.ID)
		result := &SyncStatusResult{
			Syncing:   true,
			StartedAt: running.StartedAt.UTC().Format(time.RFC3339),
		}
		if progress != nil {
			result.Progress = map[string]any{
				"total":       progress.Total,
				"downloaded":  progress.Downloaded,
				"failed":      progress.Failed,
				"currentFile": progress.CurrentFile,
			}
		}
		return result, nil
	}

	lastAt, _ := s.syncRepo.GetLastSyncedAt(ctx)
	lastCommit, _ := s.syncRepo.GetLastSyncedCommit(ctx)
	return &SyncStatusResult{
		Syncing:          false,
		LastSyncedAt:     lastAt,
		LastSyncedCommit: lastCommit,
	}, nil
}

// SyncProgressResult 同步进度
type SyncProgressResult struct {
	Total       int    `json:"total"`
	Downloaded  int    `json:"downloaded"`
	Failed      int    `json:"failed"`
	CurrentFile string `json:"currentFile"`
	UpdatedAt   string `json:"updatedAt,omitempty"`
}

// SyncHistoryItem 同步历史条目
type SyncHistoryItem struct {
	ID             int64               `json:"id"`
	Status         string              `json:"status"`
	PreviousCommit string              `json:"previousCommit"`
	TargetCommit   string              `json:"targetCommit"`
	StartedAt      string              `json:"startedAt"`
	CompletedAt    string              `json:"completedAt,omitempty"`
	AddedCount     int                 `json:"addedCount"`
	UpdatedCount   int                 `json:"updatedCount"`
	DeletedCount   int                 `json:"deletedCount"`
	ErrorMessage   string              `json:"errorMessage"`
	TriggeredBy    string              `json:"triggeredBy"`
	Progress       *SyncProgressResult `json:"progress,omitempty"`
}

// LexiconStatusResult 审核中心词库状态查询结果
type LexiconStatusResult struct {
	Syncing          bool                `json:"syncing"`
	StartedAt        string              `json:"startedAt,omitempty"`
	Progress         *SyncProgressResult `json:"progress,omitempty"`
	LastSyncedAt     string              `json:"lastSyncedAt,omitempty"`
	LastSyncedCommit string              `json:"lastSyncedCommit,omitempty"`
	RemoteCommit     string              `json:"remoteCommit,omitempty"`
	RemoteError      string              `json:"remoteError,omitempty"`
	UpToDate         bool                `json:"upToDate"`
	LatestHistory    *SyncHistoryItem    `json:"latestHistory,omitempty"`
	Histories        []SyncHistoryItem   `json:"histories"`
}

// reviewHistoryLimit 审核中心展示的最近同步历史条数
const reviewHistoryLimit = 20

func progressResult(p *model.SyncProgress) *SyncProgressResult {
	if p == nil {
		return nil
	}
	return &SyncProgressResult{
		Total:       p.Total,
		Downloaded:  p.Downloaded,
		Failed:      p.Failed,
		CurrentFile: p.CurrentFile,
		UpdatedAt:   p.UpdatedAt.UTC().Format(time.RFC3339),
	}
}

func historyItem(h model.SyncHistory, p *model.SyncProgress) SyncHistoryItem {
	item := SyncHistoryItem{
		ID:             h.ID,
		Status:         h.Status,
		PreviousCommit: h.PreviousCommit,
		TargetCommit:   h.TargetCommit,
		StartedAt:      h.StartedAt.UTC().Format(time.RFC3339),
		AddedCount:     h.AddedCount,
		UpdatedCount:   h.UpdatedCount,
		DeletedCount:   h.DeletedCount,
		ErrorMessage:   h.ErrorMessage,
		TriggeredBy:    h.TriggeredBy,
		Progress:       progressResult(p),
	}
	if h.CompletedAt != nil {
		item.CompletedAt = h.CompletedAt.UTC().Format(time.RFC3339)
	}
	return item
}

// GetReviewStatus 查询词库同步详细状态（含上游最新 commit 与最近同步历史）
func (s *SyncService) GetReviewStatus(ctx context.Context) (*LexiconStatusResult, error) {
	running, err := s.syncRepo.GetLatestRunningHistory(ctx)
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}

	lastAt, _ := s.syncRepo.GetLastSyncedAt(ctx)
	lastCommit, _ := s.syncRepo.GetLastSyncedCommit(ctx)

	result := &LexiconStatusResult{
		LastSyncedAt:     lastAt,
		LastSyncedCommit: lastCommit,
		Histories:        []SyncHistoryItem{},
	}

	if running != nil {
		result.Syncing = true
		result.StartedAt = running.StartedAt.UTC().Format(time.RFC3339)
		if progress, _ := s.progressRepo.GetProgressByHistoryID(ctx, running.ID); progress != nil {
			result.Progress = progressResult(progress)
		}
	}

	remoteCommit, err := s.fetchRemoteCommit(ctx)
	if err != nil {
		result.RemoteError = err.Error()
	} else {
		result.RemoteCommit = remoteCommit
		result.UpToDate = lastCommit != "" && lastCommit == remoteCommit
	}

	histories, err := s.syncRepo.ListRecentHistory(ctx, reviewHistoryLimit)
	if err != nil {
		return nil, err
	}
	ids := make([]int64, len(histories))
	for i := range histories {
		ids[i] = histories[i].ID
	}
	progressByHistory := make(map[int64]*model.SyncProgress, len(histories))
	if len(ids) > 0 {
		progresses, err := s.progressRepo.ListByHistoryIDs(ctx, ids)
		if err != nil {
			return nil, err
		}
		for i := range progresses {
			p := &progresses[i]
			if prev, ok := progressByHistory[p.SyncHistoryID]; !ok || p.ID > prev.ID {
				progressByHistory[p.SyncHistoryID] = p
			}
		}
	}

	for _, h := range histories {
		result.Histories = append(result.Histories, historyItem(h, progressByHistory[h.ID]))
	}
	if len(result.Histories) > 0 {
		latest := result.Histories[0]
		result.LatestHistory = &latest
	}
	return result, nil
}
