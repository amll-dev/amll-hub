package service

import (
	"context"
	"errors"
	"fmt"
	"html"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
	"github.com/sirupsen/logrus"
	"gorm.io/gorm"
)

// maxAudiosPerSubmission 单个投稿最多允许的音频附件数量，与前端 MAX_AUDIO_COUNT 保持一致
const maxAudiosPerSubmission = 5

// SubmissionUser 当前登录用户上下文信息（从 JWT Claims 提取）
type SubmissionUser struct {
	Name        string
	DisplayName string
	Avatar      string
}

// CreateSubmissionInput 创建投稿入参
type CreateSubmissionInput struct {
	Title    string         `json:"title"`
	Metadata map[string]any `json:"metadata"`
	FileName string         `json:"fileName"`
	// TempKey 上传接口返回的临时对象 key；提交成功后才转正，失败由 TTL 任务回收
	TempKey  string   `json:"tempKey"`
	Notes    string   `json:"notes"`
	Tags     []string `json:"tags"`
	Language string   `json:"language"`
	// Languages 多选语言（含自定义语言名），Language 仍作为主语言保留
	Languages []string `json:"languages"`
	// IsUnrearranged 上传的是未经重排的原始歌词
	IsUnrearranged bool `json:"isUnrearranged"`
	// UnrearrangedReason 未重排的原因说明（仅 IsUnrearranged 为 true 时有意义）
	UnrearrangedReason string `json:"unrearrangedReason"`
	// SubmissionType 投稿类型
	SubmissionType string `json:"submissionType"`
	// TargetSongID 修正目标曲库歌曲 id
	TargetSongID *int64 `json:"targetSongId"`
	// TargetRawLyricFile 修正目标原歌词文件名
	TargetRawLyricFile string `json:"targetRawLyricFile"`
	// DiffSnapshot 修正差异快照
	DiffSnapshot map[string]any `json:"diffSnapshot"`
	// PetitionIDs 关联的歌词请愿 ID
	PetitionIDs []int64 `json:"petitionIds"`
	// PlaceholderItemIDs 关联的歌词制作占位条目 ID
	PlaceholderItemIDs []int64 `json:"placeholderItemIds"`
	Type               string  `json:"type"`
	Status             string  `json:"status"`
} // Submission 投稿 DTO
type Submission struct {
	ID                   int64          `json:"id"`
	Title                string         `json:"title"`
	Artist               string         `json:"artist"`
	Album                string         `json:"album"`
	NcmID                string         `json:"ncmId"`
	QqID                 string         `json:"qqId"`
	AmID                 string         `json:"amId"`
	SpotifyID            string         `json:"spotifyId"`
	FileName             string         `json:"fileName"`
	Notes                string         `json:"notes"`
	Tags                 []string       `json:"tags"`
	Metadata             map[string]any `json:"metadata"`
	Language             string         `json:"language"`
	Languages            []string       `json:"languages"`
	IsUnrearranged       bool           `json:"isUnrearranged"`
	UnrearrangedReason   string         `json:"unrearrangedReason"`
	SubmissionType       string         `json:"submissionType"`
	TargetSongID         *int64         `json:"targetSongId,omitempty"`
	TargetRawLyricFile   string         `json:"targetRawLyricFile,omitempty"`
	DiffSnapshot         map[string]any `json:"diffSnapshot,omitempty"`
	Status               string         `json:"status"`
	IsFirstSubmission    bool           `json:"isFirstSubmission"`
	Submitter            string         `json:"submitter"`
	SubmitterInfo        UserInfo       `json:"submitterInfo"`
	Provider             string         `json:"provider"`
	CreatedAt            time.Time      `json:"createdAt"`
	UpdatedAt            time.Time      `json:"updatedAt"`
	FileUpdatedAt        *time.Time     `json:"fileUpdatedAt,omitempty"`
	RevisionRequestedAt  *time.Time     `json:"revisionRequestedAt,omitempty"`
	ClosedAt             *time.Time     `json:"closedAt,omitempty"`
	ClosedBy             string         `json:"closedBy,omitempty"`
	ClosedByInfo         *UserInfo      `json:"closedByInfo,omitempty"`
	Reviewer             string         `json:"reviewer,omitempty"`
	ReviewerInfo         *UserInfo      `json:"reviewerInfo,omitempty"`
	ReviewedAt           *time.Time     `json:"reviewedAt,omitempty"`
	ReviewComment        string         `json:"reviewComment,omitempty"`
	HasRevision          bool           `json:"hasRevision"`
	RevisionFileName     string         `json:"revisionFileName,omitempty"`
	RevisionMetadata     map[string]any `json:"revisionMetadata,omitempty"`
	RevisionAt           *time.Time     `json:"revisionAt,omitempty"`
	RevisionReviewer     string         `json:"revisionReviewer,omitempty"`
	RevisionReviewerInfo *UserInfo      `json:"revisionReviewerInfo,omitempty"`
	// CurrentFileVersionID 当前选中的歌词文件版本 id
	CurrentFileVersionID *int64 `json:"currentFileVersionId,omitempty"`
}

// UserInfo 用户信息（投稿者/审核员/关闭者）
type UserInfo struct {
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Avatar      string `json:"avatar"`
}

// ReviewHistory 审核历史
type ReviewHistory struct {
	ID           int64     `json:"id"`
	SubmissionID int64     `json:"submissionId"`
	Reviewer     string    `json:"reviewer"`
	ReviewerInfo UserInfo  `json:"reviewerInfo"`
	Status       string    `json:"status"`
	Comment      string    `json:"comment"`
	ReviewedAt   time.Time `json:"reviewedAt"`
}

// Comment 评论
type Comment struct {
	ID           int64     `json:"id"`
	SubmissionID int64     `json:"submissionId"`
	Author       UserInfo  `json:"author"`
	Content      string    `json:"content"`
	CreatedAt    time.Time `json:"createdAt"`
}

// SubmissionAudio 音频附件
type SubmissionAudio struct {
	ID           int64     `json:"id"`
	SubmissionID int64     `json:"submissionId"`
	FileName     string    `json:"fileName"`
	CoverURL     string    `json:"coverUrl,omitempty"`
	Title        string    `json:"title"`
	Artist       string    `json:"artist"`
	Album        string    `json:"album"`
	Platform     string    `json:"platform"`
	PlatformID   string    `json:"platformId"`
	UploadedBy   string    `json:"uploadedBy"`
	UploadedAt   time.Time `json:"uploadedAt"`
}

// FileHistory 文件更新历史
type FileHistory struct {
	ID           int64     `json:"id"`
	SubmissionID int64     `json:"submissionId"`
	Uploader     string    `json:"uploader"`
	UploaderInfo UserInfo  `json:"uploaderInfo"`
	FileName     string    `json:"fileName"`
	UploadedAt   time.Time `json:"uploadedAt"`
}

// SubmissionDetail 投稿详情（含审核历史、文件更新历史、评论、音频）
type SubmissionDetail struct {
	Submission
	ReviewHistory []ReviewHistory    `json:"reviewHistory"`
	FileHistory   []FileHistory      `json:"fileHistory"`
	Comments      []Comment          `json:"comments"`
	Audio         *SubmissionAudio   `json:"audio,omitempty"`
	Audios        []*SubmissionAudio `json:"audios,omitempty"`
}

// SubmissionListQuery 列表查询参数
type SubmissionListQuery struct {
	Mode     string
	Status   string
	Language string
	Search   string
	Page     int
	Limit    int
}

// SubmissionListResult 列表查询结果
type SubmissionListResult struct {
	Total int64
	Items []Submission
}

// SubmissionStats 各状态计数
type SubmissionStats struct {
	Pending      int64 `json:"pending"`
	Reviewing    int64 `json:"reviewing"`
	Approved     int64 `json:"approved"`
	Rejected     int64 `json:"rejected"`
	NeedRevision int64 `json:"needRevision"`
	MissingAudio int64 `json:"missingAudio"`
	Closed       int64 `json:"closed"`
	Draft        int64 `json:"draft"`
	Revised      int64 `json:"revised"`
}

// AttachAudioInput 音频附件入参
type AttachAudioInput struct {
	FileName   string
	CoverURL   string
	Title      string
	Artist     string
	Album      string
	Platform   string
	PlatformID string
}

// SubmissionService 投稿业务逻辑
type SubmissionService struct {
	subRepo         *repository.SubmissionRepo
	audioRepo       *repository.AudioRepo
	historyRepo     *repository.ReviewHistoryRepo
	fileHistoryRepo *repository.FileHistoryRepo
	commentRepo     *repository.CommentRepo
	files           *FileService
	versions        *FileVersionService
	validate        *ValidateService
	notifier        Notifier
	db              *gorm.DB
	recruitment     *ReviewerRecruitmentService
}

func (s *SubmissionService) SetReviewerRecruitment(v *ReviewerRecruitmentService) { s.recruitment = v }

// SetNotifier 注入通知服务（main 装配阶段调用）
func (s *SubmissionService) SetNotifier(n Notifier) {
	s.notifier = n
}

// SetValidateService 注入 TTML 校验服务（main 装配阶段调用）
func (s *SubmissionService) SetValidateService(v *ValidateService) {
	s.validate = v
}

// NewSubmissionService 创建投稿服务
func NewSubmissionService(
	subRepo *repository.SubmissionRepo,
	audioRepo *repository.AudioRepo,
	historyRepo *repository.ReviewHistoryRepo,
	fileHistoryRepo *repository.FileHistoryRepo,
	commentRepo *repository.CommentRepo,
	files *FileService,
	db *gorm.DB,
) *SubmissionService {
	return &SubmissionService{
		subRepo:         subRepo,
		audioRepo:       audioRepo,
		historyRepo:     historyRepo,
		fileHistoryRepo: fileHistoryRepo,
		commentRepo:     commentRepo,
		files:           files,
		versions:        NewFileVersionService(db, repository.NewFileVersionRepo(db), files),
		db:              db,
	}
}

// Create 创建投稿
func (s *SubmissionService) Create(ctx context.Context, user *SubmissionUser, in *CreateSubmissionInput) (int64, error) {
	if in.FileName == "" {
		return 0, ErrMissingFile
	}
	// 文件名必须符合仓库命名规范
	if err := ValidateRepoTTMLFileName(in.FileName); err != nil {
		return 0, err
	}
	// 上传接口现在返回临时 key：校验、重排都在临时对象上完成，
	// 投稿事务成功后才转正，失败由 TempObjectCleanupJob 按 TTL 回收。
	srcKey := PendingLyricKey(in.FileName)
	tempKey := ""
	if in.TempKey != "" {
		if !IsTempLyricsKey(in.TempKey, in.FileName) {
			return 0, ErrInvalidInput
		}
		srcKey = in.TempKey
		tempKey = in.TempKey
		defer func() {
			if tempKey == "" {
				return
			}
			cleanupCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if delErr := s.files.Delete(cleanupCtx, tempKey); delErr != nil {
				logrus.WithFields(logrus.Fields{"temp_key": tempKey}).Warn("cleanup temp ttml failed")
			}
		}()
	}
	// 校验对象存储中是否存在该文件
	exists, err := s.files.Exists(ctx, srcKey)
	if err != nil {
		return 0, fmt.Errorf("check file exists: %w", err)
	}
	if !exists {
		return 0, ErrFileNotFound
	}
	// 服务端强制校验：正常模式保存重排结果，未重排模式仅校验并保留原文件
	prepared, err := s.readAndPrepareTTML(ctx, srcKey, !in.IsUnrearranged)
	if err != nil {
		return 0, err
	}
	// 兼容旧上传流程（无 tempKey）：仍先写正式 key；新流程在事务提交后转正
	if tempKey == "" {
		if err := s.files.PutTTMLAt(ctx, PendingLyricKey(in.FileName), prepared); err != nil {
			return 0, fmt.Errorf("保存重排歌词失败: %w", err)
		}
	}

	// 状态：默认 pending，允许 draft
	status := model.StatusPending
	if in.Status == model.StatusDraft {
		status = model.StatusDraft
	}

	// 字段清洗
	title := sanitize(in.Title, 200)
	notes := sanitize(in.Notes, 2000)
	languages, primaryLang := normalizeLanguages(in.Languages, in.Language)
	artists := extractStrings(in.Metadata, "artist")
	album := extractStrings(in.Metadata, "album")

	// 未重排原因强制必填：勾了却没写原因就拒绝，避免审核员拿到无说明的例外投稿
	if in.IsUnrearranged && strings.TrimSpace(in.UnrearrangedReason) == "" {
		return 0, ErrMissingUnrearrangedReason
	}

	// 提交类型：默认新歌词提交；修正投稿必须指明要修正的原歌词
	submissionType := model.SubmissionTypeNew
	targetFile := sanitize(in.TargetRawLyricFile, 255)
	if in.SubmissionType == model.SubmissionTypeRevision {
		submissionType = model.SubmissionTypeRevision
		if targetFile == "" {
			return 0, ErrMissingRevisionTarget
		}
		// 文件名只允许裸文件名，防止路径穿越到其他目录
		if strings.Contains(targetFile, "..") || strings.ContainsAny(targetFile, `/\`) {
			return 0, ErrInvalidInput
		}
	}

	sub := &model.Submission{
		Title:          title,
		Artist:         strings.Join(artists, ", "),
		Album:          strings.Join(album, ", "),
		NcmID:          extractPlatformId(in.Metadata, "ncm_music_id"),
		QqID:           extractPlatformId(in.Metadata, "qq_music_id"),
		AmID:           extractPlatformId(in.Metadata, "apple_music_id"),
		SpotifyID:      extractPlatformId(in.Metadata, "spotify_id"),
		FileName:       in.FileName,
		Notes:          notes,
		Tags:           normalizeTags(in.Tags),
		Metadata:       normalizeMetadata(in.Metadata),
		Language:       primaryLang,
		Languages:      languages,
		SubmissionType: submissionType,
		Status:         status,
		Submitter:      user.Name,
		SubmitterInfo:  model.UserInfo{Username: user.Name, DisplayName: user.DisplayName, Avatar: user.Avatar},
		Provider:       "casdoor",
	}

	// 未重排投稿：记录标记与原因说明
	if in.IsUnrearranged {
		sub.IsUnrearranged = true
		sub.UnrearrangedReason = sanitize(in.UnrearrangedReason, 500)
	}

	// 修正投稿：记录目标歌词与差异快照，详情页直接读快照渲染
	if submissionType == model.SubmissionTypeRevision {
		if in.TargetSongID != nil && *in.TargetSongID > 0 {
			sub.TargetSongID = in.TargetSongID
		}
		sub.TargetRawLyricFile = targetFile
		if in.DiffSnapshot != nil {
			sub.DiffSnapshot = model.JSONObject(in.DiffSnapshot)
		}
	}

	// 事务写入
	enrolled := false
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.subRepo.Create(ctx, tx, sub); err != nil {
			return err
		}
		// 初始文件登记为第一个版本，后续更新会追加新版本而不是覆盖
		if _, err := s.versions.Add(ctx, tx, sub, 1, sub.FileName, PendingLyricKey(sub.FileName),
			model.FileVersionKindInitial,
			model.UserInfo{Username: user.Name, DisplayName: user.DisplayName, Avatar: user.Avatar},
			true,
		); err != nil {
			return err
		}
		if sub.Status != model.StatusDraft {
			if _, err := s.subRepo.MarkFirstSubmissionIfEligible(ctx, tx, sub); err != nil {
				logrus.WithError(err).WithField("submission_id", sub.ID).
					Warn("mark first submission failed")
			}
		}
		if s.recruitment != nil {
			joined, err := s.recruitment.Enroll(tx, sub)
			if err != nil {
				return err
			}
			enrolled = joined
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	// 事务已提交，把临时对象转正；失败时保留 tempKey，由 defer 清理临时对象
	if tempKey != "" {
		if err := s.files.PutTTMLAt(ctx, PendingLyricKey(in.FileName), prepared); err != nil {
			// 转正失败：补偿回滚刚创建的投稿，避免留下指向不存在对象的记录
			if rbErr := s.rollbackCreatedSubmission(ctx, sub, enrolled); rbErr != nil {
				logrus.WithError(rbErr).WithField("submission_id", sub.ID).
					Error("rollback created submission failed, manual fix required")
			}
			if enrolled && s.recruitment != nil {
				s.recruitment.NotifyChanged(ctx)
			}
			return 0, fmt.Errorf("保存歌词文件失败: %w", err)
		}
		tempKey = ""
	}
	if enrolled && s.recruitment != nil {
		s.recruitment.NotifyChanged(ctx)
	}
	return sub.ID, nil
}

// rollbackCreatedSubmission 删除刚创建的投稿及其版本记录，并回退招募参与进度。
// 仅在临时对象转正失败时调用；补偿失败的详细信息由调用方记录。
func (s *SubmissionService) rollbackCreatedSubmission(ctx context.Context, sub *model.Submission, enrolled bool) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.versions.DeleteBySubmission(ctx, tx, sub.ID); err != nil {
			return err
		}
		if err := s.subRepo.DeleteByID(ctx, tx, sub.ID); err != nil {
			return err
		}
		if enrolled && s.recruitment != nil {
			return s.recruitment.AbortEnroll(tx, sub)
		}
		return nil
	})
}

// List 列表查询
func (s *SubmissionService) List(ctx context.Context, user *SubmissionUser, q SubmissionListQuery) (*SubmissionListResult, error) {
	rq := repository.ListQuery{
		Mode:     q.Mode,
		Status:   q.Status,
		Language: q.Language,
		Search:   q.Search,
		Page:     q.Page,
		Limit:    q.Limit,
	}
	// creator 模式必须指定 submitter；游客在 creator 模式下返回空列表
	if rq.Mode == "creator" || rq.Mode == "" {
		if user == nil {
			return &SubmissionListResult{Items: []Submission{}}, nil
		}
		rq.Submitter = user.Name
	}
	res, err := s.subRepo.List(ctx, rq)
	if err != nil {
		return nil, err
	}
	items := make([]Submission, len(res.Items))
	for i, m := range res.Items {
		items[i] = convertSubmission(m)
		// 列表不下发差异明细，避免单页响应过大；详情接口才返回完整快照
		items[i].DiffSnapshot = nil
	}
	return &SubmissionListResult{Total: res.Total, Items: items}, nil
}

// canViewSubmission 投稿详情的可见范围：投稿者本人、审核员，以及所有非草稿投稿。
// 草稿仍仅本人/审核员可见，避免未完成内容被外部访问。
func canViewSubmission(sub *model.Submission, viewer string, isReviewer bool) bool {
	if isReviewer || (viewer != "" && sub.Submitter == viewer) {
		return true
	}
	return sub.Status != model.StatusDraft
}

// GetTtmlContent 读取投稿的 TTML 文件内容
func (s *SubmissionService) GetTtmlContent(ctx context.Context, viewer string, id int64, isReviewer bool) (string, error) {
	sub, err := s.subRepo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return "", ErrSubmissionNotFound
		}
		return "", err
	}
	if !canViewSubmission(sub, viewer, isReviewer) {
		return "", ErrForbidden
	}
	if sub.FileName == "" {
		return "", ErrMissingFile
	}

	// 读取当前选中版本；旧数据自动回退到 file_name 指向的对象
	version, err := s.versions.Current(ctx, sub)
	if err != nil {
		return "", err
	}
	data, err := s.versions.ReadContent(ctx, version)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

// ListVersions 列出投稿的歌词文件版本（公开详情可见）
func (s *SubmissionService) ListVersions(ctx context.Context, viewer string, id int64, isReviewer bool) (*FileVersionListResult, error) {
	sub, err := s.subRepo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrSubmissionNotFound
		}
		return nil, err
	}
	if !canViewSubmission(sub, viewer, isReviewer) {
		return nil, ErrForbidden
	}
	return s.versions.List(ctx, sub)
}

// SetCurrentVersion 切换投稿当前选中的歌词版本（投稿者与审核员均可操作）
func (s *SubmissionService) SetCurrentVersion(ctx context.Context, user *SubmissionUser, id, versionID int64, isReviewer bool) error {
	sub, err := s.subRepo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrSubmissionNotFound
		}
		return err
	}
	if sub.Submitter != user.Name && !isReviewer {
		return ErrForbidden
	}
	// 已通过的投稿禁止切换版本：GitHub 已发布审核通过的那一版，
	// 切回历史版本会让详情展示与线上内容脱节；要改请新建修正投稿。
	if sub.Status == model.StatusApproved {
		return ErrInvalidStatus
	}
	// 审核中不允许投稿者切换版本，避免审核员正在核对的版本被替换
	if !isReviewer && sub.Status == model.StatusReviewing {
		return ErrInvalidStatus
	}
	return s.versions.SetCurrent(ctx, sub, versionID)
}

// GetVersionContent 读取指定版本的 TTML 原文
func (s *SubmissionService) GetVersionContent(ctx context.Context, viewer string, id, versionID int64, isReviewer bool) (string, error) {
	sub, err := s.subRepo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return "", ErrSubmissionNotFound
		}
		return "", err
	}
	if !canViewSubmission(sub, viewer, isReviewer) {
		return "", ErrForbidden
	}
	version, err := s.versions.GetByID(ctx, versionID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return "", ErrFileNotFound
		}
		return "", err
	}
	if version.SubmissionID != sub.ID {
		return "", ErrFileNotFound
	}
	data, err := s.versions.ReadContent(ctx, version)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

// GetDetail 查询详情（非草稿投稿公开可读）
func (s *SubmissionService) GetDetail(ctx context.Context, viewer string, id int64, isReviewer bool) (*SubmissionDetail, error) {
	sub, err := s.subRepo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrSubmissionNotFound
		}
		return nil, err
	}
	if !canViewSubmission(sub, viewer, isReviewer) {
		return nil, ErrForbidden
	}
	history, err := s.historyRepo.ListBySubmission(ctx, id)
	if err != nil {
		return nil, err
	}
	fileHistory, err := s.fileHistoryRepo.ListBySubmission(ctx, id)
	if err != nil {
		return nil, err
	}
	comments, err := s.commentRepo.ListBySubmission(ctx, id)
	if err != nil {
		return nil, err
	}
	audios, _ := s.audioRepo.ListBySubmissionID(ctx, id) // 不存在不报错

	detail := &SubmissionDetail{
		Submission:    convertSubmission(*sub),
		ReviewHistory: convertReviewHistory(history),
		FileHistory:   convertFileHistory(fileHistory),
		Comments:      convertComments(comments),
	}
	if len(audios) > 0 {
		converted := convertAudios(audios)
		detail.Audios = converted
		if len(converted) > 0 {
			detail.Audio = converted[0]
		}
	}
	return detail, nil
}

// Stats 状态计数
func (s *SubmissionService) Stats(ctx context.Context, user *SubmissionUser, mode string) (*SubmissionStats, error) {
	submitter := ""
	if mode == "creator" || mode == "" {
		submitter = user.Name
	}
	rs, err := s.subRepo.Stats(ctx, submitter)
	if err != nil {
		return nil, err
	}
	return &SubmissionStats{
		Pending:      rs.Pending,
		Reviewing:    rs.Reviewing,
		Approved:     rs.Approved,
		Rejected:     rs.Rejected,
		NeedRevision: rs.NeedRevision,
		MissingAudio: rs.MissingAudio,
		Closed:       rs.Closed,
		Draft:        rs.Draft,
		Revised:      rs.Revised,
	}, nil
}

// readAndPrepareTTML 从指定对象读取 TTML，做服务端校验/重排并返回最终内容。
// regenerate 为 true 时返回重排结果；为 false 时仅校验，返回原内容。
func (s *SubmissionService) readAndPrepareTTML(ctx context.Context, srcKey string, regenerate bool) ([]byte, error) {
	reader, err := s.files.Get(ctx, srcKey)
	if err != nil {
		return nil, fmt.Errorf("读取歌词文件失败: %w", err)
	}
	defer func() { _ = reader.Close() }()

	content, err := ReadTTMLLimited(reader, s.files.MaxTTMLSize())
	if err != nil {
		return nil, err
	}
	return PrepareTTML(ctx, s.validate, content, regenerate)
}

// UpdateFile 更新投稿的 TTML 文件
func (s *SubmissionService) UpdateFile(ctx context.Context, user *SubmissionUser, id int64, fileName, tempKey string, metadata *CreateSubmissionInput) error {
	if fileName == "" {
		return ErrMissingFile
	}
	if err := ValidateRepoTTMLFileName(fileName); err != nil {
		return err
	}
	srcKey := PendingLyricKey(fileName)
	if tempKey != "" {
		if !IsTempLyricsKey(tempKey, fileName) {
			return ErrInvalidInput
		}
		srcKey = tempKey
		defer func() {
			if tempKey == "" {
				return
			}
			cleanupCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if delErr := s.files.Delete(cleanupCtx, tempKey); delErr != nil {
				logrus.WithFields(logrus.Fields{"temp_key": tempKey}).Warn("cleanup temp ttml failed")
			}
		}()
	}
	exists, err := s.files.Exists(ctx, srcKey)
	if err != nil {
		return fmt.Errorf("check file exists: %w", err)
	}
	if !exists {
		return ErrFileNotFound
	}
	regenerate := true
	if metadata != nil && metadata.IsUnrearranged {
		regenerate = false
	}
	prepared, err := s.readAndPrepareTTML(ctx, srcKey, regenerate)
	if err != nil {
		return err
	}
	// 兼容旧上传流程（无 tempKey）：仍先写正式 key；新流程在事务提交后转正
	if tempKey == "" {
		if err := s.files.PutTTMLAt(ctx, PendingLyricKey(fileName), prepared); err != nil {
			return fmt.Errorf("保存重排歌词失败: %w", err)
		}
	}

	var sub *model.Submission
	// 更新前的版本指针与状态：转正失败时用它回滚，避免当前版本指向不存在的对象
	var prevVersionID *int64
	var prevFileName, prevStatus string
	var newVersionID, historyID int64
	var revisionSnapshot *model.Submission
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		su, err := s.subRepo.GetByIDForUpdate(ctx, tx, id)
		if err != nil {
			return err
		}
		if su.Submitter != user.Name {
			return ErrForbidden
		}
		// 除已关闭外都允许更新文件
		switch su.Status {
		case model.StatusClosed:
			return ErrInvalidStatus
		}
		prevFileName = su.FileName
		prevStatus = su.Status
		revisionSnapshot = su.SnapshotRevision()
		if su.CurrentFileVersionID != nil {
			prev := *su.CurrentFileVersionID
			prevVersionID = &prev
		}

		// need_revision / revised（待确认修订版）上传新文件后都重新回到 pending；
		// revised 的旧修订版字段与 SaveSubmitterContent 一致地清空
		newStatus := ""
		if su.Status == model.StatusNeedRevision || su.Status == model.StatusRevised {
			newStatus = model.StatusPending
		}

		// 组装元数据更新
		var metaUpdate *model.Submission
		if metadata != nil {
			artists := extractStrings(metadata.Metadata, "artist")
			album := extractStrings(metadata.Metadata, "album")
			metaUpdate = &model.Submission{
				Title:     sanitize(metadata.Title, 200),
				Artist:    strings.Join(artists, ", "),
				Album:     strings.Join(album, ", "),
				NcmID:     extractPlatformId(metadata.Metadata, "ncm_music_id"),
				QqID:      extractPlatformId(metadata.Metadata, "qq_music_id"),
				AmID:      extractPlatformId(metadata.Metadata, "apple_music_id"),
				SpotifyID: extractPlatformId(metadata.Metadata, "spotify_id"),
				Notes:     sanitize(metadata.Notes, 2000),
				Tags:      normalizeTags(metadata.Tags),
				Metadata:  normalizeMetadata(metadata.Metadata),
				Language:  validLanguage(metadata.Language),
			}
			if metadata.Languages != nil {
				langs, primary := normalizeLanguages(metadata.Languages, metadata.Language)
				metaUpdate.Languages = langs
				metaUpdate.Language = primary
			}
		}

		// 更新歌词同样支持「未重排」：客户端勾选后原样上传，这里按传入值写标记。
		// 不勾选时（走校验+重排流程）清掉旧标记，避免残留。
		unrearranged, reason := false, ""
		if metadata != nil && metadata.IsUnrearranged {
			if strings.TrimSpace(metadata.UnrearrangedReason) == "" {
				return ErrMissingUnrearrangedReason
			}
			unrearranged = true
			reason = sanitize(metadata.UnrearrangedReason, 500)
		}
		if err := tx.Model(&model.Submission{}).
			Where("id = ?", id).
			Updates(map[string]any{
				"is_unrearranged":     unrearranged,
				"unrearranged_reason": reason,
			}).Error; err != nil {
			return err
		}

		if err := s.subRepo.UpdateFile(ctx, tx, id, fileName, metaUpdate, newStatus); err != nil {
			return err
		}
		if su.Status == model.StatusRevised {
			if err := tx.WithContext(ctx).Model(&model.Submission{}).
				Where("id = ?", id).
				Updates(map[string]any{
					"revision_file_key":      "",
					"revision_ttml":          nil,
					"revision_metadata":      model.JSONObject{},
					"revision_at":            nil,
					"revision_reviewer":      "",
					"revision_reviewer_info": nil,
				}).Error; err != nil {
				return err
			}
		}
		// 新上传的文件追加为一个新版本，并设为当前版本
		nextNo, err := s.versions.NextVersionNoTx(ctx, tx, id)
		if err != nil {
			return err
		}
		added, err := s.versions.Add(ctx, tx, su, nextNo, fileName, PendingLyricKey(fileName),
			model.FileVersionKindUpload,
			model.UserInfo{Username: user.Name, DisplayName: user.DisplayName, Avatar: user.Avatar},
			true,
		)
		if err != nil {
			return err
		}
		newVersionID = added.ID
		// 记录文件更新历史（独立于审核历史），用于时间线展示多次更新
		history := &model.SubmissionFileHistory{
			SubmissionID: id,
			Uploader:     user.Name,
			UploaderInfo: model.UserInfo{Username: user.Name, DisplayName: user.DisplayName, Avatar: user.Avatar},
			FileName:     fileName,
			UploadedAt:   time.Now(),
		}
		if err := s.fileHistoryRepo.Insert(ctx, tx, history); err != nil {
			return err
		}
		historyID = history.ID
		sub = su
		return nil
	})
	if err != nil {
		return err
	}
	// 事务已提交，把临时对象转正；失败时保留 tempKey，由 defer 清理临时对象
	if tempKey != "" {
		if err := s.files.PutTTMLAt(ctx, PendingLyricKey(fileName), prepared); err != nil {
			// 转正失败：撤销刚追加的版本与文件历史，并把当前版本指针恢复为更新前的值
			if rbErr := s.rollbackFileUpdate(ctx, id, newVersionID, historyID, prevVersionID, prevFileName, prevStatus, revisionSnapshot); rbErr != nil {
				logrus.WithError(rbErr).WithField("submission_id", id).
					Error("rollback file update failed, manual fix required")
			}
			return fmt.Errorf("保存歌词文件失败: %w", err)
		}
		tempKey = ""
	}

	// 删除旧文件对象（如果文件名变更）
	_ = sub
	return nil
}

// rollbackFileUpdate 删除刚追加的版本与文件历史，并把当前版本指针、文件名、状态恢复为更新前的值。
// 仅在临时对象转正失败时调用。
func (s *SubmissionService) rollbackFileUpdate(
	ctx context.Context,
	submissionID, versionID, historyID int64,
	prevVersionID *int64,
	prevFileName, prevStatus string,
	prevRevision *model.Submission,
) error {
	revisionUpdates := map[string]any{}
	if prevRevision != nil {
		revisionUpdates["revision_file_key"] = prevRevision.RevisionFileKey
		revisionUpdates["revision_ttml"] = prevRevision.RevisionTTML
		revisionUpdates["revision_metadata"] = prevRevision.RevisionMetadata
		revisionUpdates["revision_at"] = prevRevision.RevisionAt
		revisionUpdates["revision_reviewer"] = prevRevision.RevisionReviewer
		revisionUpdates["revision_reviewer_info"] = prevRevision.RevisionReviewerInfo
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.versions.DeleteByID(ctx, tx, versionID); err != nil {
			return err
		}
		if err := s.fileHistoryRepo.DeleteByID(ctx, tx, historyID); err != nil {
			return err
		}
		updates := map[string]any{
			"current_file_version_id": prevVersionID,
			"file_name":               prevFileName,
			"status":                  prevStatus,
		}
		for k, v := range revisionUpdates {
			updates[k] = v
		}
		return tx.WithContext(ctx).Model(&model.Submission{}).
			Where("id = ?", submissionID).
			Updates(updates).Error
	})
}

// SaveSubmitterContentInput 投稿者通过编辑器保存歌词的入参
type SaveSubmitterContentInput struct {
	// TTML 编辑器导出的完整歌词内容
	TTML string `json:"ttml"`
	// Metadata 编辑器中的元数据（key → 多值），由后端映射回投稿元数据结构
	Metadata map[string][]string `json:"metadata"`
	// ReportMD 编辑器自动生成并可编辑的修改摘要
	ReportMD string `json:"reportMd"`
}

// SaveSubmitterContent 投稿者在编辑器中修改歌词后重新提交
func (s *SubmissionService) SaveSubmitterContent(ctx context.Context, user *SubmissionUser, id int64, in *SaveSubmitterContentInput) error {
	if strings.TrimSpace(in.TTML) == "" {
		return fmt.Errorf("%w: 歌词内容为空", ErrInvalidInput)
	}
	if int64(len(in.TTML)) > s.files.MaxTTMLSize() {
		return fmt.Errorf("%w: TTML 文件大小超过限制", ErrInvalidInput)
	}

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
	if err := ensureSubmitterEditable(sub.Status); err != nil {
		return err
	}
	if sub.FileName == "" {
		return ErrMissingFile
	}

	// 服务端强制校验与重排后再落对象存储
	prepared, err := PrepareTTML(ctx, s.validate, []byte(in.TTML), true)
	if err != nil {
		return err
	}

	// 每次保存生成独立版本对象；旧版本文件保留不覆盖。
	// 版本号在事务内锁行后分配，避免与审核员修订版并发保存撞唯一约束。
	var finalKey string
	// 更新前的版本指针、状态与修订版快照：Move 失败时用它回滚
	var prevVersionID *int64
	var prevFileName, prevStatus string
	var newVersionID, historyID int64
	revisionSnapshot := sub.SnapshotRevision()

	// 先写临时对象；事务成功后再写入正式版本对象，避免事务失败时留下无效版本
	tempKey, uploadErr := s.files.UploadTTMLTemp(ctx, sub.FileName, prepared)
	if uploadErr != nil {
		return fmt.Errorf("保存歌词文件失败: %w", uploadErr)
	}
	defer func() {
		if tempKey == "" {
			return
		}
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := s.files.Delete(cleanupCtx, tempKey); err != nil {
			logrus.WithFields(logrus.Fields{
				"submission_id": id,
				"temp_key":      tempKey,
				"error":         err,
			}).Warn("cleanup temp ttml failed")
		}
	}()

	metadata := mergeEditorMetadata(map[string]any(sub.Metadata), in.Metadata)
	artists := stringValues(metadata["artist"])
	album := stringValues(metadata["album"])
	title := firstStringValue(metadata["title"], sub.Title)
	now := time.Now()

	// 编辑器输出是结构化 TTML，不再保留「未重排」标记
	updates := map[string]any{
		"title":               sanitize(title, 200),
		"artist":              strings.Join(artists, ", "),
		"album":               strings.Join(album, ", "),
		"ncm_id":              platformID(metadata, "ncm_music_id"),
		"qq_id":               platformID(metadata, "qq_music_id"),
		"am_id":               platformID(metadata, "apple_music_id"),
		"spotify_id":          platformID(metadata, "spotify_id"),
		"metadata":            model.JSONObject(metadata),
		"is_unrearranged":     false,
		"unrearranged_reason": "",
		"file_updated_at":     now,
	}
	// missing_audio 的稿件保存后仍保持缺音频，等待补音频；其余状态重新排队
	if sub.Status != model.StatusMissingAudio {
		updates["status"] = model.StatusPending
	}

	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		su, err := s.subRepo.GetByIDForUpdate(ctx, tx, id)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrSubmissionNotFound
			}
			return err
		}
		if su.Submitter != user.Name {
			return ErrForbidden
		}
		// 事务内二次校验，避免读取后状态被并发改成终态
		if err := ensureSubmitterEditable(su.Status); err != nil {
			return err
		}
		// 记录更新前的指针与状态：Move 失败时用来回滚
		prevFileName = su.FileName
		prevStatus = su.Status
		if su.CurrentFileVersionID != nil {
			prev := *su.CurrentFileVersionID
			prevVersionID = &prev
		}
		// 投稿者在待确认修订版基础上修改并重新提交：清空旧修订版，回到待审核
		if su.Status == model.StatusRevised {
			updates["revision_file_key"] = ""
			updates["revision_ttml"] = nil
			updates["revision_metadata"] = model.JSONObject{}
			updates["revision_at"] = nil
			updates["revision_reviewer"] = ""
			updates["revision_reviewer_info"] = nil
		}
		if err := tx.WithContext(ctx).Model(&model.Submission{}).
			Where("id = ?", id).
			Updates(updates).Error; err != nil {
			return err
		}
		// 编辑器保存追加为新版本并设为当前版本
		nextNo, err := s.versions.NextVersionNoTx(ctx, tx, id)
		if err != nil {
			return err
		}
		finalKey = PendingVersionKey(id, nextNo, su.FileName)
		added, err := s.versions.Add(ctx, tx, su, nextNo, su.FileName, finalKey,
			model.FileVersionKindEdit,
			model.UserInfo{Username: user.Name, DisplayName: user.DisplayName, Avatar: user.Avatar},
			true,
		)
		if err != nil {
			return err
		}
		newVersionID = added.ID
		history := &model.SubmissionFileHistory{
			SubmissionID: id,
			Uploader:     user.Name,
			UploaderInfo: model.UserInfo{Username: user.Name, DisplayName: user.DisplayName, Avatar: user.Avatar},
			FileName:     su.FileName,
			UploadedAt:   now,
		}
		if err := s.fileHistoryRepo.Insert(ctx, tx, history); err != nil {
			return err
		}
		historyID = history.ID
		return nil
	})
	if err != nil {
		return err
	}

	// 事务已提交，再把临时对象写入新版本对象；失败时撤销本次版本并恢复原指针
	if err := s.files.Move(ctx, tempKey, finalKey); err != nil {
		if rbErr := s.rollbackFileUpdate(ctx, id, newVersionID, historyID, prevVersionID, prevFileName, prevStatus, revisionSnapshot); rbErr != nil {
			logrus.WithError(rbErr).WithField("submission_id", id).
				Error("rollback editor save failed, manual fix required")
		}
		return fmt.Errorf("保存歌词文件失败: %w", err)
	}
	tempKey = ""

	// 修改摘要作为投稿者评论留痕，写失败不影响保存结果
	reportMD := strings.TrimSpace(in.ReportMD)
	if reportMD != "" {
		if err := s.commentRepo.Insert(ctx, &model.Comment{
			SubmissionID: id,
			Author: model.UserInfo{
				Username:    user.Name,
				DisplayName: user.DisplayName,
				Avatar:      user.Avatar,
			},
			Content: "**投稿者修改摘要**\n\n" + reportMD,
		}); err != nil {
			logrus.WithFields(logrus.Fields{
				"submission_id": id,
				"error":         err,
			}).Warn("insert submitter edit report failed")
		}
	}
	return nil
}

// ensureSubmitterEditable 判断投稿者当前状态下能否在编辑器中保存。
// reviewing 状态不允许保存，避免审核员基于旧版本审核时投稿者改稿。
func ensureSubmitterEditable(status string) error {
	switch status {
	case model.StatusPending, model.StatusNeedRevision, model.StatusMissingAudio, model.StatusRevised:
		return nil
	default:
		return ErrInvalidStatus
	}
}

// mergeEditorMetadata 把编辑器元数据合并回投稿元数据结构。
// 保留 base 中与 TTML 无关的字段（如 language），并维持 platform_ids 的嵌套形状。
func mergeEditorMetadata(base map[string]any, editor map[string][]string) map[string]any {
	out := make(map[string]any, len(base)+4)
	for k, v := range base {
		out[k] = v
	}

	// 同一目标字段可能有多个编辑器 key（如 title / musicName）。
	// 用有序别名表明确优先级，避免 map 遍历顺序导致落库值不确定。
	aliases := []struct {
		target string
		keys   []string
	}{
		{target: "title", keys: []string{"title", "musicName"}},
		{target: "artist", keys: []string{"artists"}},
		{target: "album", keys: []string{"album"}},
		{target: "songwriters", keys: []string{"songwriters", "songwriter"}},
		{target: "isrc", keys: []string{"isrc"}},
		{target: "author_ids", keys: []string{"ttmlAuthorGithub"}},
		{target: "author_names", keys: []string{"ttmlAuthorGithubLogin"}},
	}
	known := make(map[string]struct{}, len(aliases)*2)
	for _, alias := range aliases {
		for _, key := range alias.keys {
			known[key] = struct{}{}
		}
	}
	for _, alias := range aliases {
		found := false
		var chosen []string
		// 按优先级取第一个非空值；都为空时清空目标字段
		for _, key := range alias.keys {
			values, ok := editor[key]
			if !ok {
				continue
			}
			found = true
			if filtered := filterNonEmpty(values); len(filtered) > 0 {
				chosen = filtered
				break
			}
		}
		if !found {
			continue
		}
		if len(chosen) > 0 {
			out[alias.target] = chosen
		} else {
			delete(out, alias.target)
		}
	}

	platformKeys := map[string]string{
		"ncmMusicId":   "ncm_music_id",
		"qqMusicId":    "qq_music_id",
		"spotifyId":    "spotify_id",
		"appleMusicId": "apple_music_id",
	}
	pids := map[string]any{}
	if raw, ok := out["platform_ids"].(map[string]any); ok {
		for k, v := range raw {
			pids[k] = v
		}
	}
	for editorKey, platformKey := range platformKeys {
		values, ok := editor[editorKey]
		if !ok {
			continue
		}
		if filtered := filterNonEmpty(values); len(filtered) > 0 {
			pids[platformKey] = filtered
		} else {
			delete(pids, platformKey)
		}
	}
	if len(pids) > 0 {
		out["platform_ids"] = pids
	} else {
		delete(out, "platform_ids")
	}

	// 其余自定义键维持 raw_properties 形状
	rawProps := map[string]any{}
	if raw, ok := out["raw_properties"].(map[string]any); ok {
		for k, v := range raw {
			rawProps[k] = v
		}
	}
	for key, values := range editor {
		if _, ok := known[key]; ok {
			continue
		}
		if _, ok := platformKeys[key]; ok {
			continue
		}
		if filtered := filterNonEmpty(values); len(filtered) > 0 {
			rawProps[key] = filtered
		} else {
			delete(rawProps, key)
		}
	}
	if len(rawProps) > 0 {
		out["raw_properties"] = rawProps
	} else {
		delete(out, "raw_properties")
	}
	return out
}

// filterNonEmpty 过滤空字符串并去除首尾空白
func filterNonEmpty(values []string) []string {
	out := make([]string, 0, len(values))
	for _, value := range values {
		if s := strings.TrimSpace(value); s != "" {
			out = append(out, s)
		}
	}
	return out
}

// stringValues 把 metadata 中的值转成字符串数组
func stringValues(value any) []string {
	switch val := value.(type) {
	case []string:
		return val
	case []any:
		out := make([]string, 0, len(val))
		for _, item := range val {
			if s, ok := item.(string); ok && s != "" {
				out = append(out, s)
			}
		}
		return out
	case string:
		if val != "" {
			return []string{val}
		}
	}
	return nil
}

// firstStringValue 返回第一个非空字符串，用于标题兜底
func firstStringValue(value any, fallback string) string {
	for _, s := range stringValues(value) {
		if strings.TrimSpace(s) != "" {
			return s
		}
	}
	return fallback
}

// platformID 从合并后的 metadata 中取平台 ID 的第一个值
func platformID(metadata map[string]any, key string) string {
	raw, ok := metadata["platform_ids"].(map[string]any)
	if !ok {
		return ""
	}
	values := stringValues(raw[key])
	if len(values) == 0 {
		return ""
	}
	return values[0]
}

// Close 关闭投稿
func (s *SubmissionService) Close(ctx context.Context, user *SubmissionUser, id int64, isReviewer bool) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		su, err := s.subRepo.GetByIDForUpdate(ctx, tx, id)
		if err != nil {
			return err
		}
		if su.Submitter != user.Name && !isReviewer {
			return ErrForbidden
		}
		// 已 closed / approved / rejected 不允许再关闭
		switch su.Status {
		case model.StatusClosed, model.StatusApproved, model.StatusRejected:
			return ErrInvalidStatus
		}
		info := &model.UserInfo{Username: user.Name, DisplayName: user.DisplayName, Avatar: user.Avatar}
		return s.subRepo.Close(ctx, tx, id, user.Name, info)
	})
}

// AddComment 新增评论。
// 所有登录用户均可评论非草稿投稿；草稿仅投稿者本人与审核员/管理员可评论，
// 越权返回 ErrSubmissionNotFound（对外 404），不泄露投稿是否存在。
func (s *SubmissionService) AddComment(
	ctx context.Context, user *SubmissionUser, id int64, content string, isReviewer bool,
) error {
	if content == "" {
		return errors.New("评论内容不能为空")
	}
	if len(content) > 2000 {
		return errors.New("评论内容过长")
	}
	// 检查投稿是否存在
	sub, err := s.subRepo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrSubmissionNotFound
		}
		return err
	}
	if !canViewSubmission(sub, user.Name, isReviewer) {
		return ErrSubmissionNotFound
	}
	c := &model.Comment{
		SubmissionID: id,
		Author: model.UserInfo{
			Username:    user.Name,
			DisplayName: user.DisplayName,
			Avatar:      user.Avatar,
		},
		Content: sanitize(content, 2000),
	}
	if err := s.commentRepo.Insert(ctx, c); err != nil {
		return err
	}
	// T3：他人评论时通知投稿人（失败不影响评论）
	if s.notifier != nil {
		if err := s.notifier.NotifyNewComment(ctx, sub, user.Name); err != nil {
			logrus.WithFields(logrus.Fields{
				"submission_id": id,
				"error":         err,
			}).Warn("notify new comment failed")
		}
	}
	return nil
}

// CanManageSubmission 判断用户是否为审核员或管理员，用于评论/关联等接口的可见范围判定。
// 直接查库，避免依赖 handler 注入缓存实例；查询失败由调用方按 fail-closed 处理。
func (s *SubmissionService) CanManageSubmission(ctx context.Context, username string) (bool, error) {
	if username == "" {
		return false, nil
	}
	var cnt int64
	if err := s.db.WithContext(ctx).Model(&model.Reviewer{}).
		Where("username = ?", username).Count(&cnt).Error; err != nil {
		return false, err
	}
	if cnt > 0 {
		return true, nil
	}
	if err := s.db.WithContext(ctx).Model(&model.Admin{}).
		Where("username = ?", username).Count(&cnt).Error; err != nil {
		return false, err
	}
	return cnt > 0, nil
}

// ListComments 评论列表。
// 可见范围 = 投稿者本人 + 审核员/管理员；越权返回 ErrSubmissionNotFound
// （对外 404，不泄露投稿是否存在），而不是 403。
func (s *SubmissionService) ListComments(
	ctx context.Context, id int64, viewer string, isReviewer bool,
) ([]Comment, error) {
	sub, err := s.subRepo.GetByID(ctx, id)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrSubmissionNotFound
		}
		return nil, err
	}
	if !canViewSubmission(sub, viewer, isReviewer) {
		return nil, ErrSubmissionNotFound
	}
	comments, err := s.commentRepo.ListBySubmission(ctx, id)
	if err != nil {
		return nil, err
	}
	return convertComments(comments), nil
}

// CheckAudioQuota 在上传音频文件前校验投稿者身份与数量上限，避免无效上传占用对象存储。
func (s *SubmissionService) CheckAudioQuota(ctx context.Context, user *SubmissionUser, id int64) error {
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
	return s.checkAudioCount(ctx, id)
}

func (s *SubmissionService) checkAudioCount(ctx context.Context, id int64) error {
	audios, err := s.audioRepo.ListBySubmissionID(ctx, id)
	if err != nil {
		return fmt.Errorf("查询音频附件失败: %w", err)
	}
	if len(audios) >= maxAudiosPerSubmission {
		return ErrTooManyAudios
	}
	return nil
}

// AttachAudio 关联音频附件
func (s *SubmissionService) AttachAudio(ctx context.Context, user *SubmissionUser, id int64, in *AttachAudioInput) error {
	// 检查投稿者是否本人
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
	if err := s.checkAudioCount(ctx, id); err != nil {
		return err
	}
	audio := &model.SubmissionAudio{
		FileName:   in.FileName,
		CoverURL:   in.CoverURL,
		Title:      in.Title,
		Artist:     in.Artist,
		Album:      in.Album,
		Platform:   in.Platform,
		PlatformID: in.PlatformID,
	}
	audio.SubmissionID = id
	audio.UploadedBy = user.Name

	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.audioRepo.Append(ctx, audio); err != nil {
			return err
		}
		// missing_audio 状态下上传音频后重置为 pending
		if sub.Status == model.StatusMissingAudio {
			if err := s.subRepo.UpdateStatus(ctx, tx, &model.Submission{
				ID:     sub.ID,
				Status: model.StatusPending,
			}); err != nil {
				return err
			}
		}
		return nil
	})
}

// ---- 工具函数 ----

// sanitize 按 rune 截断 + HTML 转义（按字节截断会切碎多字节 UTF-8 字符产生乱码）
func sanitize(s string, max int) string {
	if len(s) > max {
		r := []rune(s)
		if len(r) > max {
			s = string(r[:max])
		}
	}
	return html.EscapeString(s)
}

func validLanguage(lang string) string {
	switch lang {
	case model.LangOthers, model.LangJa, model.LangZh, model.LangEn, model.LangKo:
		return lang
	}
	return model.LangOthers
}

// normalizeLanguages 清洗多选语言，返回清洗后的数组, 主语言
func normalizeLanguages(list []string, legacy string) (model.JSONStringArray, string) {
	out := make(model.JSONStringArray, 0, model.MaxLanguages)
	seen := make(map[string]bool, model.MaxLanguages)
	for _, raw := range list {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		if utf8.RuneCountInString(s) > model.MaxLanguageLen {
			s = string([]rune(s)[:model.MaxLanguageLen])
		}
		key := strings.ToLower(s)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, s)
		if len(out) >= model.MaxLanguages {
			break
		}
	}
	if len(out) == 0 {
		out = model.JSONStringArray{model.LangOthers}
	}

	// 主语言必须是合法枚举：数组第一项若不是内置代码，就用老字段的合法值兜底
	primary := validLanguage(out[0])
	if !isBuiltinLanguage(out[0]) {
		if l := validLanguage(legacy); l != model.LangOthers {
			primary = l
		}
	}
	return out, primary
}

// isBuiltinLanguage 判断是否内置语言代码
func isBuiltinLanguage(s string) bool {
	switch s {
	case model.LangZh, model.LangEn, model.LangJa, model.LangKo:
		return true
	}
	return false
}

func extractStrings(m map[string]any, key string) []string {
	if m == nil {
		return nil
	}
	v, ok := m[key]
	if !ok {
		return nil
	}
	switch val := v.(type) {
	case []string:
		return val
	case []any:
		out := make([]string, 0, len(val))
		for _, item := range val {
			if s, ok := item.(string); ok && s != "" {
				out = append(out, s)
			}
		}
		return out
	}
	return nil
}

// extractPlatformId 从 metadata.platform_ids 嵌套 map 中提取指定平台 ID 的第一个值
func extractPlatformId(m map[string]any, platformKey string) string {
	if m == nil {
		return ""
	}
	rawPids, ok := m["platform_ids"]
	if !ok {
		return ""
	}
	pids, ok := rawPids.(map[string]any)
	if !ok {
		return ""
	}
	rawIds, ok := pids[platformKey]
	if !ok {
		return ""
	}
	switch val := rawIds.(type) {
	case string:
		return val
	case []any:
		for _, item := range val {
			if s, ok := item.(string); ok && s != "" {
				return s
			}
		}
	case []string:
		for _, s := range val {
			if s != "" {
				return s
			}
		}
	}
	return ""
}

// extractPlatformIDs 从 metadata.platform_ids 嵌套 map 中提取指定平台的全部 ID。
func extractPlatformIDs(m map[string]any, platformKey string) []string {
	if m == nil {
		return nil
	}
	rawPids, ok := m["platform_ids"]
	if !ok {
		return nil
	}
	pids, ok := rawPids.(map[string]any)
	if !ok {
		return nil
	}
	rawIds, ok := pids[platformKey]
	if !ok {
		return nil
	}
	var out []string
	switch val := rawIds.(type) {
	case string:
		if s := strings.TrimSpace(val); s != "" {
			out = append(out, s)
		}
	case []any:
		for _, item := range val {
			if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
				out = append(out, strings.TrimSpace(s))
			}
		}
	case []string:
		for _, s := range val {
			if s = strings.TrimSpace(s); s != "" {
				out = append(out, s)
			}
		}
	}
	return out
}

func normalizeTags(tags []string) model.JSONStringArray {
	out := make(model.JSONStringArray, 0, len(tags))
	for _, t := range tags {
		t = strings.TrimSpace(t)
		if t != "" {
			out = append(out, t)
		}
	}
	return out
}

func normalizeMetadata(m map[string]any) model.JSONObject {
	if m == nil {
		return model.JSONObject{}
	}
	return model.JSONObject(m)
}

// ParseSubmissionUserFromClaims 从 pkg.Claims 构造 SubmissionUser
func ParseSubmissionUserFromClaims(claims *pkg.Claims) *SubmissionUser {
	if claims == nil {
		return &SubmissionUser{}
	}
	return &SubmissionUser{
		Name:        claims.Name,
		DisplayName: claims.DisplayName,
		Avatar:      claims.Avatar,
	}
}

// ---- model -> service DTO 转换 ----

func convertSubmission(m model.Submission) Submission {
	return Submission{
		ID:                  m.ID,
		Title:               m.Title,
		Artist:              m.Artist,
		Album:               m.Album,
		NcmID:               m.NcmID,
		QqID:                m.QqID,
		AmID:                m.AmID,
		SpotifyID:           m.SpotifyID,
		FileName:            m.FileName,
		Notes:               m.Notes,
		Tags:                ensureStringSlice(m.Tags),
		Metadata:            map[string]any(m.Metadata),
		Language:            m.Language,
		Languages:           ensureStringSlice(m.Languages),
		IsUnrearranged:      m.IsUnrearranged,
		UnrearrangedReason:  m.UnrearrangedReason,
		SubmissionType:      m.SubmissionType,
		TargetSongID:        m.TargetSongID,
		TargetRawLyricFile:  m.TargetRawLyricFile,
		DiffSnapshot:        map[string]any(m.DiffSnapshot),
		Status:              m.Status,
		IsFirstSubmission:   m.IsFirstSubmission,
		Submitter:           m.Submitter,
		SubmitterInfo:       convertUserInfo(m.SubmitterInfo),
		Provider:            m.Provider,
		CreatedAt:           m.CreatedAt,
		UpdatedAt:           m.UpdatedAt,
		FileUpdatedAt:       m.FileUpdatedAt,
		RevisionRequestedAt: m.RevisionRequestedAt,
		ClosedAt:            m.ClosedAt,
		ClosedBy:            m.ClosedBy,
		ClosedByInfo:        convertUserInfoPtr(m.ClosedByInfo),
		Reviewer:            m.Reviewer,
		ReviewerInfo:        convertUserInfoPtr(m.ReviewerInfo),
		ReviewedAt:          m.ReviewedAt,
		ReviewComment:       m.ReviewComment,

		HasRevision:          m.RevisionFileKey != "",
		RevisionFileName:     m.FileName,
		RevisionMetadata:     map[string]any(m.RevisionMetadata),
		RevisionAt:           m.RevisionAt,
		RevisionReviewer:     m.RevisionReviewer,
		RevisionReviewerInfo: convertUserInfoPtr(m.RevisionReviewerInfo),
		CurrentFileVersionID: m.CurrentFileVersionID,
	}
}

func convertUserInfo(u model.UserInfo) UserInfo {
	return UserInfo{Username: u.Username, DisplayName: u.DisplayName, Avatar: u.Avatar}
}

func convertUserInfoPtr(u *model.UserInfo) *UserInfo {
	if u == nil {
		return nil
	}
	out := convertUserInfo(*u)
	return &out
}

func convertReviewHistory(items []model.ReviewHistory) []ReviewHistory {
	out := make([]ReviewHistory, len(items))
	for i, h := range items {
		out[i] = ReviewHistory{
			ID:           h.ID,
			SubmissionID: h.SubmissionID,
			Reviewer:     h.Reviewer,
			ReviewerInfo: convertUserInfo(h.ReviewerInfo),
			Status:       h.Status,
			Comment:      h.Comment,
			ReviewedAt:   h.ReviewedAt,
		}
	}
	return out
}

func convertFileHistory(items []model.SubmissionFileHistory) []FileHistory {
	out := make([]FileHistory, len(items))
	for i, h := range items {
		out[i] = FileHistory{
			ID:           h.ID,
			SubmissionID: h.SubmissionID,
			Uploader:     h.Uploader,
			UploaderInfo: convertUserInfo(h.UploaderInfo),
			FileName:     h.FileName,
			UploadedAt:   h.UploadedAt,
		}
	}
	return out
}

func convertComments(items []model.Comment) []Comment {
	out := make([]Comment, len(items))
	for i, c := range items {
		out[i] = Comment{
			ID:           c.ID,
			SubmissionID: c.SubmissionID,
			Author:       convertUserInfo(c.Author),
			Content:      c.Content,
			CreatedAt:    c.CreatedAt,
		}
	}
	return out
}

func convertAudio(a *model.SubmissionAudio) *SubmissionAudio {
	if a == nil {
		return nil
	}
	return &SubmissionAudio{
		ID:           a.ID,
		SubmissionID: a.SubmissionID,
		FileName:     a.FileName,
		CoverURL:     a.CoverURL,
		Title:        a.Title,
		Artist:       a.Artist,
		Album:        a.Album,
		Platform:     a.Platform,
		PlatformID:   a.PlatformID,
		UploadedBy:   a.UploadedBy,
		UploadedAt:   a.UploadedAt,
	}
}

func convertAudios(items []*model.SubmissionAudio) []*SubmissionAudio {
	out := make([]*SubmissionAudio, 0, len(items))
	for _, a := range items {
		if c := convertAudio(a); c != nil {
			out = append(out, c)
		}
	}
	return out
}
