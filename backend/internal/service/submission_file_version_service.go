package service

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
)

// FileVersion 歌词文件版本 DTO
type FileVersion struct {
	ID           int64     `json:"id"`
	SubmissionID int64     `json:"submissionId"`
	VersionNo    int       `json:"versionNo"`
	FileName     string    `json:"fileName"`
	Kind         string    `json:"kind"`
	Uploader     string    `json:"uploader"`
	UploaderInfo UserInfo  `json:"uploaderInfo"`
	CreatedAt    time.Time `json:"createdAt"`
}

// FileVersionListResult 版本列表
type FileVersionListResult struct {
	Items            []FileVersion `json:"items"`
	CurrentVersionID int64         `json:"currentVersionId"`
}

// FileVersionService 投稿歌词文件版本管理。
// 审核通过/不通过/关闭只修改状态，不再移动或删除任何对象存储文件。
type FileVersionService struct {
	db    *gorm.DB
	repo  *repository.FileVersionRepo
	files *FileService
}

// NewFileVersionService 创建文件版本服务
func NewFileVersionService(db *gorm.DB, repo *repository.FileVersionRepo, files *FileService) *FileVersionService {
	return &FileVersionService{db: db, repo: repo, files: files}
}

// NextVersionNo 返回投稿的下一个版本号
func (s *FileVersionService) NextVersionNo(ctx context.Context, submissionID int64) (int, error) {
	return s.repo.NextVersionNo(ctx, submissionID)
}

// NextVersionNoTx 在事务内锁行后计算下一个版本号（并发保存必须使用）
func (s *FileVersionService) NextVersionNoTx(ctx context.Context, tx *gorm.DB, submissionID int64) (int, error) {
	return s.repo.NextVersionNoTx(ctx, tx, submissionID)
}

// DeleteByID 删除单条版本记录（仅用于转正失败后的补偿回滚）
func (s *FileVersionService) DeleteByID(ctx context.Context, tx *gorm.DB, id int64) error {
	return s.repo.DeleteByID(ctx, tx, id)
}

// DeleteBySubmission 删除投稿下全部版本记录（仅用于新建投稿补偿回滚）
func (s *FileVersionService) DeleteBySubmission(ctx context.Context, tx *gorm.DB, submissionID int64) error {
	return s.repo.DeleteBySubmission(ctx, tx, submissionID)
}

// List 列出投稿的全部版本（版本号升序）及当前选中版本 id
func (s *FileVersionService) List(ctx context.Context, sub *model.Submission) (*FileVersionListResult, error) {
	rows, err := s.repo.ListBySubmission(ctx, sub.ID)
	if err != nil {
		return nil, err
	}
	items := make([]FileVersion, 0, len(rows))
	for _, row := range rows {
		items = append(items, convertFileVersion(row))
	}
	var currentID int64
	if sub.CurrentFileVersionID != nil {
		currentID = *sub.CurrentFileVersionID
	}
	return &FileVersionListResult{Items: items, CurrentVersionID: currentID}, nil
}

// Add 新增一个版本记录；setCurrent 为 true 时同时把该版本设为当前版本。
// 调用方负责决定对象 key（历史版本 key 唯一，不覆盖旧文件）。
func (s *FileVersionService) Add(
	ctx context.Context,
	tx *gorm.DB,
	sub *model.Submission,
	versionNo int,
	fileName, objectKey, kind string,
	uploader model.UserInfo,
	setCurrent bool,
) (*model.SubmissionFileVersion, error) {
	v := &model.SubmissionFileVersion{
		SubmissionID: sub.ID,
		VersionNo:    versionNo,
		FileName:     fileName,
		ObjectKey:    objectKey,
		Kind:         kind,
		Uploader:     uploader.Username,
		UploaderInfo: uploader,
		CreatedAt:    time.Now(),
	}
	if err := s.repo.Create(ctx, tx, v); err != nil {
		return nil, err
	}
	if setCurrent {
		if err := s.applyCurrent(ctx, tx, sub, v); err != nil {
			return nil, err
		}
	}
	return v, nil
}

// ReassignObjectKey 更新某版本记录的对象 key
func (s *FileVersionService) ReassignObjectKey(
	ctx context.Context,
	tx *gorm.DB,
	submissionID int64,
	oldKey, newKey string,
) error {
	return s.repo.ReassignObjectKey(ctx, tx, submissionID, oldKey, newKey)
}

// SetCurrent 把指定版本设为投稿的当前版本
func (s *FileVersionService) SetCurrent(ctx context.Context, sub *model.Submission, versionID int64) error {
	v, err := s.repo.GetByID(ctx, versionID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrFileNotFound
		}
		return err
	}
	if v.SubmissionID != sub.ID {
		return ErrFileNotFound
	}
	return s.applyCurrent(ctx, nil, sub, v)
}

// applyCurrent 更新投稿的当前版本指针，同时把 file_name 镜像为当前版本的文件名
func (s *FileVersionService) applyCurrent(ctx context.Context, tx *gorm.DB, sub *model.Submission, v *model.SubmissionFileVersion) error {
	db := s.db
	if tx != nil {
		db = tx
	}
	if err := db.WithContext(ctx).Model(&model.Submission{}).
		Where("id = ?", sub.ID).
		Updates(map[string]any{
			"current_file_version_id": v.ID,
			"file_name":               v.FileName,
		}).Error; err != nil {
		return err
	}
	id := v.ID
	sub.CurrentFileVersionID = &id
	sub.FileName = v.FileName
	return nil
}

// Current 返回投稿当前选中的版本；没有版本记录时回退到 file_name 指向的待审核对象
func (s *FileVersionService) Current(ctx context.Context, sub *model.Submission) (*model.SubmissionFileVersion, error) {
	if sub.CurrentFileVersionID != nil {
		v, err := s.repo.GetByID(ctx, *sub.CurrentFileVersionID)
		if err == nil && v.SubmissionID == sub.ID {
			return v, nil
		}
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}
	}
	if sub.FileName == "" {
		return nil, ErrMissingFile
	}
	return &model.SubmissionFileVersion{
		SubmissionID: sub.ID,
		VersionNo:    1,
		FileName:     sub.FileName,
		ObjectKey:    PendingLyricKey(sub.FileName),
		Kind:         model.FileVersionKindInitial,
		Uploader:     sub.Submitter,
		UploaderInfo: sub.SubmitterInfo,
	}, nil
}

// GetByID 按 id 查询版本
func (s *FileVersionService) GetByID(ctx context.Context, id int64) (*model.SubmissionFileVersion, error) {
	return s.repo.GetByID(ctx, id)
}

// ReadContent 读取版本对应的 TTML 原文。
// 旧数据可能已被移动到已通过区/修订区，这里按文件名做一次兼容回退。
func (s *FileVersionService) ReadContent(ctx context.Context, v *model.SubmissionFileVersion) ([]byte, error) {
	keys := make([]string, 0, 4)
	if v.ObjectKey != "" {
		keys = append(keys, v.ObjectKey)
	}
	if v.FileName != "" {
		keys = append(keys, PendingLyricKey(v.FileName), ApprovedLyricKey(v.FileName), RevisionLyricKey(v.FileName))
	}
	for _, key := range keys {
		reader, err := s.files.Get(ctx, key)
		if err != nil {
			continue
		}
		data, readErr := ReadTTMLLimited(reader, s.files.MaxTTMLSize())
		_ = reader.Close()
		if readErr != nil {
			return nil, readErr
		}
		return data, nil
	}
	return nil, ErrFileNotFound
}

// EnsureRevisionVersion 返回修订版对应的版本记录；历史数据没有记录时就地补一条并设为当前
func (s *FileVersionService) EnsureRevisionVersion(
	ctx context.Context,
	sub *model.Submission,
	objectKey, fileName string,
	uploader model.UserInfo,
) (*model.SubmissionFileVersion, error) {
	if objectKey == "" {
		return nil, ErrFileNotFound
	}
	if v, err := s.repo.GetByObjectKey(ctx, sub.ID, objectKey); err == nil {
		if err := s.applyCurrent(ctx, nil, sub, v); err != nil {
			return nil, err
		}
		return v, nil
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}
	nextNo := 0
	var created *model.SubmissionFileVersion
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var err error
		nextNo, err = s.repo.NextVersionNoTx(ctx, tx, sub.ID)
		if err != nil {
			return err
		}
		created, err = s.Add(ctx, tx, sub, nextNo, fileName, objectKey, model.FileVersionKindRevision, uploader, true)
		return err
	})
	if err != nil {
		return nil, err
	}
	return created, nil
}

func convertFileVersion(v model.SubmissionFileVersion) FileVersion {
	return FileVersion{
		ID:           v.ID,
		SubmissionID: v.SubmissionID,
		VersionNo:    v.VersionNo,
		FileName:     v.FileName,
		Kind:         v.Kind,
		Uploader:     v.Uploader,
		UploaderInfo: convertUserInfo(v.UploaderInfo),
		CreatedAt:    v.CreatedAt,
	}
}
