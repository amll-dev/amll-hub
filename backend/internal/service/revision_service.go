package service

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/sirupsen/logrus"
	"gorm.io/gorm"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
)

// RevisionService 审核员修订版流程
type RevisionService struct {
	subRepo      *repository.SubmissionRepo
	historyRepo  *repository.ReviewHistoryRepo
	reportRepo   *repository.ReviewReportRepo
	commentRepo  *repository.CommentRepo
	audioRepo    *repository.AudioRepo
	files        *FileService
	versions     *FileVersionService
	github       *GitHubService
	viewers      *ViewerService
	validate     *ValidateService
	notifier     Notifier
	db           *gorm.DB
	petitionSync func(ctx context.Context, submissionID int64) error
}

// SetNotifier 注入通知服务（main 装配阶段调用）
func (s *RevisionService) SetNotifier(n Notifier) {
	s.notifier = n
}

// SetValidateService 注入 TTML 校验服务（main 装配阶段调用）
func (s *RevisionService) SetValidateService(v *ValidateService) {
	s.validate = v
}

// NewRevisionService 创建审核修订服务
func NewRevisionService(
	subRepo *repository.SubmissionRepo,
	historyRepo *repository.ReviewHistoryRepo,
	reportRepo *repository.ReviewReportRepo,
	commentRepo *repository.CommentRepo,
	audioRepo *repository.AudioRepo,
	files *FileService,
	github *GitHubService,
	viewers *ViewerService,
	db *gorm.DB,
) *RevisionService {
	return &RevisionService{
		subRepo:     subRepo,
		historyRepo: historyRepo,
		reportRepo:  reportRepo,
		commentRepo: commentRepo,
		audioRepo:   audioRepo,
		files:       files,
		versions:    NewFileVersionService(db, repository.NewFileVersionRepo(db), files),
		github:      github,
		viewers:     viewers,
		db:          db,
	}
}

// SaveRevisionInput 审核员保存修订版入参
type SaveRevisionInput struct {
	UploadTTML  bool           `json:"uploadTtml"`
	TTMLContent string         `json:"ttmlContent"`
	Metadata    map[string]any `json:"metadata"`
	ReportMD    string         `json:"reportMd"`
	Structured  map[string]any `json:"structured"`
	Comment     string         `json:"comment"`
	Action      string         `json:"action"`
	HasEdit     bool           `json:"hasEdit"`
}

// SaveRevision 审核员在编辑器中上传
func (s *RevisionService) SaveRevision(ctx context.Context, user *SubmissionUser, id int64, in *SaveRevisionInput) error {
	sub, err := s.subRepo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrSubmissionNotFound
		}
		return err
	}
	reviewerInfo := model.UserInfo{
		Username:    user.Name,
		DisplayName: user.DisplayName,
		Avatar:      user.Avatar,
	}
	reportMD := strings.TrimSpace(in.ReportMD)
	comment := sanitize(in.Comment, 500)

	// 待投稿者确认阶段再次保存：直接更新当前待确认修订版，不新建修订版本与审核历史
	if sub.Status == model.StatusRevised {
		if !in.UploadTTML || (in.Action != "" && in.Action != ActionRevision) {
			return ErrInvalidStatus
		}
		return s.updatePendingRevision(ctx, sub, reviewerInfo, in)
	}
	switch sub.Status {
	case model.StatusPending, model.StatusReviewing, model.StatusNeedRevision, model.StatusMissingAudio:
	default:
		return ErrInvalidStatus
	}

	// 只有「需要修改」才生成修订版；接受 / 缺少音源等结论即使勾选了上传也不上传修订版
	if !in.UploadTTML || (in.Action != "" && in.Action != ActionRevision) {
		return s.saveWithoutRevision(ctx, sub, user, reviewerInfo, reportMD, comment, in)
	}
	return s.saveWithRevision(ctx, sub, user, reviewerInfo, reportMD, comment, in)
}

// saveWithRevision 写入修订版并把投稿推到 revised 待确认
func (s *RevisionService) saveWithRevision(
	ctx context.Context,
	sub *model.Submission,
	user *SubmissionUser,
	reviewerInfo model.UserInfo,
	reportMD, comment string,
	in *SaveRevisionInput,
) error {
	if sub.FileName == "" {
		return ErrMissingFile
	}
	if strings.TrimSpace(in.TTMLContent) == "" {
		return fmt.Errorf("%w: 修订版 TTML 内容为空", ErrInvalidInput)
	}
	if err := ValidateRepoTTMLFileName(sub.FileName); err != nil {
		return err
	}
	// 修订版一律由服务端校验并保存重排后的内容
	prepared, err := PrepareTTML(ctx, s.validate, []byte(in.TTMLContent), true)
	if err != nil {
		return err
	}

	// 修订版作为独立版本保存，不覆盖任何历史文件
	nextNo, err := s.versions.NextVersionNo(ctx, sub.ID)
	if err != nil {
		return err
	}
	key, err := s.files.UploadRevisionVersionTTML(ctx, sub.ID, nextNo, sub.FileName, prepared)
	if err != nil {
		return fmt.Errorf("上传修订版失败: %w", err)
	}

	now := time.Now()
	ttmlContent := string(prepared)
	metadata := model.JSONObject{}
	if in.Metadata != nil {
		metadata = model.JSONObject(in.Metadata)
	}
	sub.Status = model.StatusRevised
	sub.Reviewer = reviewerInfo.Username
	sub.ReviewedAt = &now
	if comment != "" {
		sub.ReviewComment = comment
	}
	sub.RevisionFileKey = key
	sub.RevisionTTML = &ttmlContent
	sub.RevisionMetadata = metadata
	sub.RevisionAt = &now
	sub.RevisionReviewer = reviewerInfo.Username
	info := reviewerInfo
	sub.RevisionReviewerInfo = &info

	fromStatuses := []string{
		model.StatusPending,
		model.StatusReviewing,
		model.StatusNeedRevision,
		model.StatusMissingAudio,
	}

	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		return claimAndRecord(ctx, tx, s.subRepo, s.historyRepo, sub, fromStatuses, &model.ReviewHistory{
			SubmissionID: sub.ID,
			Reviewer:     reviewerInfo.Username,
			ReviewerInfo: reviewerInfo,
			Status:       model.StatusRevised,
			Comment:      comment,
		}, func(tx *gorm.DB) error {
			if err := s.reportRepo.Insert(ctx, tx, &model.ReviewReport{
				SubmissionID: sub.ID,
				Reviewer:     reviewerInfo.Username,
				ReviewerInfo: reviewerInfo,
				Action:       ActionRevision,
				HasRevision:  true,
				ReportMD:     reportMD,
				Structured:   toJSONObject(in.Structured),
			}); err != nil {
				return err
			}
			// 修订版作为独立版本记录（标注修订版），待投稿者确认后才切换为当前版本。
			// 版本号在事务内锁行后分配：上传时用的 nextNo 只参与对象命名，
			// 并发保存下可能与实际版本号不同，不能直接写库。
			versionNo, err := s.versions.NextVersionNoTx(ctx, tx, sub.ID)
			if err != nil {
				return err
			}
			if _, err := s.versions.Add(ctx, tx, sub, versionNo, sub.FileName, key,
				model.FileVersionKindRevision, reviewerInfo, false); err != nil {
				return err
			}
			return s.postReportToComments(ctx, tx, sub.ID, reviewerInfo, reportMD, comment)
		})
	})
	if err != nil {
		return err
	}

	s.broadcast(ctx, sub.ID)
	s.notifyReviewResult(ctx, sub, comment)
	return nil
}

// updatePendingRevision 审核员在待投稿者确认阶段直接编辑并更新当前修订版
func (s *RevisionService) updatePendingRevision(
	ctx context.Context,
	sub *model.Submission,
	reviewerInfo model.UserInfo,
	in *SaveRevisionInput,
) error {
	if sub.FileName == "" {
		return ErrMissingFile
	}
	if strings.TrimSpace(in.TTMLContent) == "" {
		return fmt.Errorf("%w: 修订版 TTML 内容为空", ErrInvalidInput)
	}
	if sub.RevisionFileKey == "" {
		return ErrMissingFile
	}
	if err := ValidateRepoTTMLFileName(sub.FileName); err != nil {
		return err
	}
	prepared, err := PrepareTTML(ctx, s.validate, []byte(in.TTMLContent), true)
	if err != nil {
		return err
	}
	key, err := s.files.UploadRevisionEditTTML(ctx, sub.ID, sub.FileName, prepared)
	if err != nil {
		return fmt.Errorf("上传修订版失败: %w", err)
	}

	now := time.Now()
	ttmlContent := string(prepared)
	metadata := model.JSONObject{}
	if in.Metadata != nil {
		metadata = model.JSONObject(in.Metadata)
	}
	oldKey := sub.RevisionFileKey
	info := reviewerInfo
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		su, err := s.subRepo.GetByIDForUpdate(ctx, tx, sub.ID)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrSubmissionNotFound
			}
			return err
		}
		// 仅当仍处于待确认且修订版未被他人更新时覆盖
		if su.Status != model.StatusRevised || su.RevisionFileKey != oldKey {
			return ErrInvalidStatus
		}
		su.RevisionFileKey = key
		su.RevisionTTML = &ttmlContent
		su.RevisionMetadata = metadata
		su.RevisionAt = &now
		su.RevisionReviewer = reviewerInfo.Username
		su.RevisionReviewerInfo = &info
		ok, err := s.subRepo.UpdateStatusWhere(ctx, tx, su, []string{model.StatusRevised})
		if err != nil {
			return err
		}
		if !ok {
			return ErrInvalidStatus
		}
		return s.versions.ReassignObjectKey(ctx, tx, sub.ID, oldKey, key)
	})
	if err != nil {
		if delErr := s.files.Delete(ctx, key); delErr != nil {
			logrus.WithError(delErr).WithField("submission_id", sub.ID).Warn("cleanup updated revision object failed")
		}
		return err
	}

	sub.RevisionFileKey = key
	sub.RevisionTTML = &ttmlContent
	sub.RevisionMetadata = metadata
	sub.RevisionAt = &now
	sub.RevisionReviewer = reviewerInfo.Username
	sub.RevisionReviewerInfo = &info
	// 旧修订版对象不再被引用，尽力清理
	if oldKey != "" && oldKey != key {
		if delErr := s.files.Delete(ctx, oldKey); delErr != nil {
			logrus.WithError(delErr).WithField("submission_id", sub.ID).Warn("cleanup previous revision object failed")
		}
	}
	s.broadcast(ctx, sub.ID)
	return nil
}

// saveWithoutRevision 未上传修订版：只发报告
func (s *RevisionService) saveWithoutRevision(
	ctx context.Context,
	sub *model.Submission,
	user *SubmissionUser,
	reviewerInfo model.UserInfo,
	reportMD, comment string,
	in *SaveRevisionInput,
) error {
	action := in.Action
	if action == "" {
		action = ActionApprove
	}
	if err := validateAction(action); err != nil {
		return err
	}
	// 上传修订版才进revised，未上传时 revised 无意义
	if action == ActionRevision && !in.UploadTTML {
		action = ActionApprove
	}

	now := time.Now()
	origStatus := sub.Status
	sub.Status = conclusionStatus(action)
	sub.Reviewer = reviewerInfo.Username
	sub.ReviewedAt = &now
	if comment != "" {
		sub.ReviewComment = comment
	}
	fromStatuses := []string{
		model.StatusPending,
		model.StatusReviewing,
		model.StatusNeedRevision,
		model.StatusMissingAudio,
	}

	// 结论涉及的外部副作用（GitHub 上传 / 对象存储移动）复用 ReviewService 的实现，
	// 这里只负责额外把报告与评论写进同一个事务；抢占与回滚见 claim.go。
	claim := func(tx *gorm.DB) error {
		return claimAndRecord(ctx, tx, s.subRepo, s.historyRepo, sub, fromStatuses, &model.ReviewHistory{
			SubmissionID: sub.ID,
			Reviewer:     reviewerInfo.Username,
			ReviewerInfo: reviewerInfo,
			Status:       sub.Status,
			Comment:      comment,
		}, func(tx *gorm.DB) error {
			if err := s.reportRepo.Insert(ctx, tx, &model.ReviewReport{
				SubmissionID: sub.ID,
				Reviewer:     reviewerInfo.Username,
				ReviewerInfo: reviewerInfo,
				Action:       action,
				HasRevision:  false,
				ReportMD:     reportMD,
				Structured:   toJSONObject(in.Structured),
			}); err != nil {
				return err
			}
			return s.postReportToComments(ctx, tx, sub.ID, reviewerInfo, reportMD, comment)
		})
	}

	switch action {
	case ActionApprove, ActionReject:
		// 这两个动作的外部副作用在事务提交后执行（approve 发布 GitHub，reject 无文件操作）；
		// 上传失败时回滚状态
		if err := s.db.WithContext(ctx).Transaction(claim); err != nil {
			return err
		}
		if err := s.applyConclusionSideEffects(ctx, sub, action, user); err != nil {
			s.revertConclusion(ctx, sub, origStatus)
			return err
		}
	default:
		if action == ActionRevision {
			sub.RevisionRequestedAt = &now
		}
		if err := s.db.WithContext(ctx).Transaction(claim); err != nil {
			return err
		}
	}

	s.broadcast(ctx, sub.ID)
	s.notifyReviewResult(ctx, sub, comment)
	return nil
}

// conclusionStatus 把审核动作映射为投稿状态
func conclusionStatus(action string) string {
	switch action {
	case ActionApprove:
		return model.StatusApproved
	case ActionReject:
		return model.StatusRejected
	case ActionRevision:
		return model.StatusNeedRevision
	case ActionMissingAudio:
		return model.StatusMissingAudio
	default:
		return action
	}
}

// revertConclusion 外部副作用失败时回滚审核结论状态（实现见 claim.go）。
func (s *RevisionService) revertConclusion(ctx context.Context, sub *model.Submission, fromStatus string) {
	revertClaim(ctx, s.subRepo, sub, fromStatus, "revert revision conclusion failed, manual fix required")
}

// applyConclusionSideEffects 完成 approve/reject 的外部副作用。
// 审核通过只把当前选中版本发布到 GitHub；审核不通过只改状态。
// 两者都不再移动或删除对象存储中的歌词文件。
func (s *RevisionService) applyConclusionSideEffects(ctx context.Context, sub *model.Submission, action string, user *SubmissionUser) error {
	if action != ActionApprove {
		return nil
	}

	current, err := s.versions.Current(ctx, sub)
	if err != nil {
		return err
	}
	if err := ValidateRepoTTMLFileName(current.FileName); err != nil {
		return err
	}

	content, err := s.versions.ReadContent(ctx, current)
	if err != nil {
		return fmt.Errorf("读取待审核文件失败: %w", err)
	}
	prepared, err := PrepareTTML(ctx, s.validate, content, !sub.IsUnrearranged)
	if err != nil {
		return err
	}

	if err := s.github.UploadFile(ctx, current.FileName, bytes.NewReader(prepared), user.Name); err != nil {
		logrus.WithFields(logrus.Fields{
			"submission_id": sub.ID,
			"file":          current.FileName,
			"error":         err,
		}).Error("github upload failed on approve")
		return fmt.Errorf("上传 GitHub 失败: %w", err)
	}
	return nil
}

// AdoptRevision 投稿者确认采用审核员的修订版，直接视为通过
func (s *RevisionService) AdoptRevision(ctx context.Context, user *SubmissionUser, id int64) error {
	sub, err := s.subRepo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrSubmissionNotFound
		}
		return err
	}
	// 只有投稿者本人能确认
	if sub.Submitter != user.Name {
		return ErrForbidden
	}
	if sub.Status != model.StatusRevised {
		return ErrInvalidStatus
	}
	if sub.RevisionFileKey == "" {
		return ErrMissingFile
	}
	if err := ValidateRepoTTMLFileName(sub.FileName); err != nil {
		return err
	}

	// 修订版字段在 ClearRevision 后会被清空，先保存局部值
	revFileKey := sub.RevisionFileKey
	revReviewer := sub.RevisionReviewer

	// 读取修订版并做服务端校验/重排；失败时保持 revised 状态
	reader, err := s.files.Get(ctx, revFileKey)
	if err != nil {
		return fmt.Errorf("读取修订版文件失败: %w", err)
	}
	content, err := ReadTTMLLimited(reader, s.files.MaxTTMLSize())
	_ = reader.Close()
	if err != nil {
		return err
	}
	prepared, err := PrepareTTML(ctx, s.validate, content, true)
	if err != nil {
		return err
	}

	now := time.Now()
	// 修订版快照：清空字段前先留一份，推 GitHub 失败时 revertAdopt 要靠它恢复
	revSnapshot := sub.SnapshotRevision()
	sub.Status = model.StatusApproved
	sub.ReviewedAt = &now
	sub.ClearRevision()

	ok, err := s.subRepo.UpdateStatusWhere(ctx, nil, sub, []string{model.StatusRevised})
	if err != nil {
		return err
	}
	if !ok {
		return ErrInvalidStatus
	}

	// 请愿联动
	s.syncPetition(ctx, sub.ID)

	// 推 GitHub：使用规范化后的修订版内容
	if err := s.github.UploadFile(ctx, sub.FileName, bytes.NewReader(prepared), revReviewer); err != nil {
		logrus.WithFields(logrus.Fields{
			"submission_id": sub.ID,
			"file":          sub.FileName,
			"error":         err,
		}).Error("github upload failed on adopt revision")
		s.revertAdopt(ctx, sub, revSnapshot)
		return fmt.Errorf("上传 GitHub 失败: %w", err)
	}

	// 采纳修订版：把它设为投稿当前版本，历史文件全部保留，不移动/删除
	adopter := model.UserInfo{Username: user.Name, DisplayName: user.DisplayName, Avatar: user.Avatar}
	if _, err := s.versions.EnsureRevisionVersion(ctx, sub, revFileKey, sub.FileName, adopter); err != nil {
		logrus.WithFields(logrus.Fields{
			"submission_id": sub.ID,
			"error":         err,
		}).Error("switch current version to adopted revision failed, rolling back")
		// GitHub 已上传新内容但本地版本切换失败：回滚采纳状态并返回错误，
		// 避免界面显示「已采纳」而详情仍是旧版本。
		s.revertAdopt(ctx, sub, revSnapshot)
		return fmt.Errorf("切换歌词版本失败: %w", err)
	}

	// 采纳记录进审核历史：操作者是投稿者本人
	if err := s.historyRepo.Insert(ctx, nil, &model.ReviewHistory{
		SubmissionID: sub.ID,
		Reviewer:     user.Name,
		ReviewerInfo: model.UserInfo{
			Username:    user.Name,
			DisplayName: user.DisplayName,
			Avatar:      user.Avatar,
		},
		Status:  model.ReviewStatusAdopted,
		Comment: "投稿者确认采用审核员修订版",
	}); err != nil {
		logrus.WithError(err).Warn("insert adopt history failed")
	}

	s.broadcast(ctx, sub.ID)
	return nil
}

// revertAdopt 外部副作用失败时回滚 adopted 状态。
// 使用脱离请求取消的 context，避免客户端断开后补偿无法执行。
func (s *RevisionService) revertAdopt(ctx context.Context, sub *model.Submission, saved *model.Submission) {
	sub.Status = model.StatusRevised
	sub.ReviewedAt = nil
	sub.RestoreRevision(saved)
	c, cancel := pkg.DetachedTimeout(ctx, 5*time.Second)
	defer cancel()
	ok, err := s.subRepo.UpdateStatusWhere(c, nil, sub, []string{model.StatusApproved})
	if err != nil || !ok {
		logrus.WithFields(logrus.Fields{
			"submission_id": sub.ID,
			"error":         err,
		}).Error("revert adopt revision failed, manual fix required")
	}
}

// RejectRevision 投稿者选择保留原版，退回需修改状态
func (s *RevisionService) RejectRevision(ctx context.Context, user *SubmissionUser, id int64, reason string) error {
	sub, err := s.subRepo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrSubmissionNotFound
		}
		return err
	}
	if sub.Submitter != user.Name {
		return ErrForbidden
	}
	if sub.Status != model.StatusRevised {
		return ErrInvalidStatus
	}

	now := time.Now()
	comment := sanitize(reason, 500)
	sub.Status = model.StatusNeedRevision
	sub.RevisionRequestedAt = &now
	sub.ReviewedAt = &now
	sub.ClearRevision()
	ok, err := s.subRepo.UpdateStatusWhere(ctx, nil, sub, []string{model.StatusRevised})
	if err != nil {
		return err
	}
	if !ok {
		return ErrInvalidStatus
	}

	// 请愿联动
	s.syncPetition(ctx, sub.ID)

	if comment != "" {
		if err := s.commentRepo.Insert(ctx, &model.Comment{
			SubmissionID: sub.ID,
			Author: model.UserInfo{
				Username:    user.Name,
				DisplayName: user.DisplayName,
				Avatar:      user.Avatar,
			},
			Content: comment,
		}); err != nil {
			// 评论写失败不该回滚状态变更
			logrus.WithFields(logrus.Fields{
				"submission_id": sub.ID,
				"error":         err,
			}).Warn("insert submitter comment after keeping own revision failed")
		}
	}

	s.broadcast(ctx, sub.ID)
	return nil
}

// GetRevisionContent 读取审核员修订版 TTML 原文
// 投稿者本人与审核员/管理员均可查看，用于详情页对比。
func (s *RevisionService) GetRevisionContent(
	ctx context.Context,
	user *SubmissionUser,
	id int64,
	isReviewer bool,
) (string, error) {
	sub, err := s.subRepo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return "", ErrSubmissionNotFound
		}
		return "", err
	}
	if user == nil || (sub.Submitter != user.Name && !isReviewer) {
		return "", ErrForbidden
	}
	if sub.RevisionTTML == nil || *sub.RevisionTTML == "" {
		return "", ErrFileNotFound
	}
	return *sub.RevisionTTML, nil
}

// EditorReviewRequirement 最近一轮审核要求（结构化报告或文字意见）
type EditorReviewRequirement struct {
	// Source report / comment
	Source string `json:"source"`
	// Action 审核动作或历史状态
	Action string `json:"action"`
	// Comment 文字审核意见
	Comment string `json:"comment,omitempty"`
	// ReportMD 审核报告 Markdown
	ReportMD string `json:"reportMd,omitempty"`
	// Structured 结构化报告，前端从中取按行条目
	Structured   map[string]any `json:"structured,omitempty"`
	Reviewer     string         `json:"reviewer,omitempty"`
	ReviewerInfo model.UserInfo `json:"reviewerInfo"`
	CreatedAt    time.Time      `json:"createdAt"`
}

// EditorContext 审核员进入编辑器所需的上下文
type EditorContext struct {
	// TTML 原始投稿文件内容
	TTML string `json:"ttml"`
	// FileName 投稿文件名
	FileName string `json:"fileName"`
	// Audios 投稿关联的上传音频
	Audios []*model.SubmissionAudio `json:"audios"`
	// NcmIDs 网易云歌曲 ID
	NcmIDs []string `json:"ncmIds"`
	// QqIDs QQ 音乐歌曲 ID
	QqIDs []string `json:"qqIds"`
	// Status 当前状态
	Status string `json:"status"`
	// HasRevision 是否已存在待确认的修订版
	HasRevision bool `json:"hasRevision"`
	// Review 最近一轮审核要求
	Review *EditorReviewRequirement `json:"review,omitempty"`
}

// GetEditorContext 审核员打开编辑器时拉取上下文
func (s *RevisionService) GetEditorContext(ctx context.Context, id int64) (*EditorContext, error) {
	sub, err := s.subRepo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrSubmissionNotFound
		}
		return nil, err
	}
	return s.buildEditorContext(ctx, sub)
}

// GetOwnerEditorContext 投稿者打开编辑器时拉取上下文
func (s *RevisionService) GetOwnerEditorContext(ctx context.Context, user *SubmissionUser, id int64) (*EditorContext, error) {
	sub, err := s.subRepo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrSubmissionNotFound
		}
		return nil, err
	}
	if user == nil || sub.Submitter != user.Name {
		return nil, ErrForbidden
	}
	return s.buildEditorContext(ctx, sub)
}

func (s *RevisionService) buildEditorContext(ctx context.Context, sub *model.Submission) (*EditorContext, error) {
	if sub.FileName == "" {
		return nil, ErrMissingFile
	}
	var raw, fileName string
	// 待确认修订版阶段直接加载修订版内容
	if sub.Status == model.StatusRevised && sub.RevisionFileKey != "" {
		if sub.RevisionTTML != nil && strings.TrimSpace(*sub.RevisionTTML) != "" {
			raw = *sub.RevisionTTML
		} else {
			reader, err := s.files.Get(ctx, sub.RevisionFileKey)
			if err != nil {
				return nil, fmt.Errorf("读取修订版文件失败: %w", err)
			}
			data, readErr := ReadTTMLLimited(reader, s.files.MaxTTMLSize())
			_ = reader.Close()
			if readErr != nil {
				return nil, readErr
			}
			raw = string(data)
		}
		fileName = sub.FileName
	}
	// 其余状态加载当前选中的歌词版本
	if fileName == "" {
		current, err := s.versions.Current(ctx, sub)
		if err != nil {
			return nil, err
		}
		rawBytes, err := s.versions.ReadContent(ctx, current)
		if err != nil {
			return nil, err
		}
		raw = string(rawBytes)
		fileName = current.FileName
	}

	audios, err := s.audioRepo.ListBySubmissionID(ctx, sub.ID)
	if err != nil {
		return nil, err
	}
	review, err := s.latestReviewRequirement(ctx, sub.ID)
	if err != nil {
		// 审核要求读取失败不影响编辑器打开
		logrus.WithError(err).Warn("load editor review requirement failed")
	}
	return &EditorContext{
		TTML:        raw,
		FileName:    fileName,
		Audios:      audios,
		NcmIDs:      mergePlatformIDs(sub.NcmID, extractPlatformIDs(map[string]any(sub.Metadata), "ncm_music_id")),
		QqIDs:       mergePlatformIDs(sub.QqID, extractPlatformIDs(map[string]any(sub.Metadata), "qq_music_id")),
		Status:      sub.Status,
		HasRevision: sub.RevisionFileKey != "",
		Review:      review,
	}, nil
}

// mergePlatformIDs 合并投稿列里的单值 ID 与元数据里的多值 ID，去重并保留顺序。
func mergePlatformIDs(single string, ids []string) []string {
	out := make([]string, 0, len(ids)+1)
	seen := make(map[string]struct{}, len(ids)+1)
	add := func(id string) {
		id = strings.TrimSpace(id)
		if id == "" {
			return
		}
		if _, ok := seen[id]; ok {
			return
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	add(single)
	for _, id := range ids {
		add(id)
	}
	return out
}

// latestReviewRequirement 取最近一轮审核要求：
// 优先结构化审核报告；若之后又有带文字的新审核意见，则用文字意见。
func (s *RevisionService) latestReviewRequirement(ctx context.Context, submissionID int64) (*EditorReviewRequirement, error) {
	report, err := s.reportRepo.LatestBySubmission(ctx, submissionID)
	if err != nil {
		return nil, err
	}
	history, err := s.historyRepo.ListBySubmission(ctx, submissionID)
	if err != nil {
		return nil, err
	}
	// 不依赖仓储排序实现，Service 层显式按审核时间倒序兜底
	sort.SliceStable(history, func(i, j int) bool {
		return history[i].ReviewedAt.After(history[j].ReviewedAt)
	})
	var latest *model.ReviewHistory
	if len(history) > 0 {
		latest = &history[0]
	}

	if report != nil {
		hasNewerComment := latest != nil &&
			strings.TrimSpace(latest.Comment) != "" &&
			latest.ReviewedAt.After(report.CreatedAt)
		if !hasNewerComment {
			return reviewRequirementFromReport(report), nil
		}
	}
	if latest != nil && strings.TrimSpace(latest.Comment) != "" {
		return &EditorReviewRequirement{
			Source:       "comment",
			Action:       latest.Status,
			Comment:      latest.Comment,
			Reviewer:     latest.Reviewer,
			ReviewerInfo: latest.ReviewerInfo,
			CreatedAt:    latest.ReviewedAt,
		}, nil
	}
	if report != nil {
		return reviewRequirementFromReport(report), nil
	}
	return nil, nil
}

func reviewRequirementFromReport(report *model.ReviewReport) *EditorReviewRequirement {
	return &EditorReviewRequirement{
		Source:       "report",
		Action:       report.Action,
		ReportMD:     report.ReportMD,
		Structured:   map[string]any(report.Structured),
		Reviewer:     report.Reviewer,
		ReviewerInfo: report.ReviewerInfo,
		CreatedAt:    report.CreatedAt,
	}
}

// postReportToComments 把审核报告发到评论区（事务内调用，必须复用 tx）
func (s *RevisionService) postReportToComments(
	ctx context.Context,
	tx *gorm.DB,
	submissionID int64,
	reviewerInfo model.UserInfo,
	reportMD, comment string,
) error {
	content := strings.TrimSpace(comment)
	if reportMD != "" {
		if content != "" {
			content += "\n\n"
		}
		content += reportMD
	}
	if content == "" {
		// 报告和说明都为空时不留空评论
		return nil
	}
	return s.commentRepo.InsertTx(ctx, tx, &model.Comment{
		SubmissionID: submissionID,
		Author:       reviewerInfo,
		Content:      content,
	})
}

func (s *RevisionService) broadcast(ctx context.Context, id int64) {
	if s.viewers != nil {
		_ = s.viewers.NotifySubmissionChanged(ctx, id)
	}
}

func (s *RevisionService) notifyReviewResult(ctx context.Context, sub *model.Submission, comment string) {
	if s.notifier == nil {
		return
	}
	if err := s.notifier.NotifyReviewResult(ctx, sub, comment); err != nil {
		logrus.WithFields(logrus.Fields{
			"submission_id": sub.ID,
			"error":         err,
		}).Warn("notify review result failed")
	}
}

func toJSONObject(m map[string]any) model.JSONObject {
	if m == nil {
		return model.JSONObject{}
	}
	return model.JSONObject(m)
}

// SetPetitionSync 注入请愿状态同步
func (s *RevisionService) SetPetitionSync(fn func(ctx context.Context, submissionID int64) error) {
	s.petitionSync = fn
}

// syncPetition 状态变化后同步关联请愿
func (s *RevisionService) syncPetition(ctx context.Context, submissionID int64) {
	if s.petitionSync == nil {
		return
	}
	if err := s.petitionSync(ctx, submissionID); err != nil {
		logrus.WithFields(logrus.Fields{
			"submission_id": submissionID,
			"error":         err,
		}).Warn("sync petition status failed")
	}
}
