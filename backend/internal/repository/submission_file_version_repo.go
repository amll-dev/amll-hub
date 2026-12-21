package repository

import (
	"context"

	"gorm.io/gorm"

	"github.com/amll-dev/amll-hub/backend/internal/model"
)

// FileVersionRepo 投稿歌词文件版本仓储
type FileVersionRepo struct {
	db *gorm.DB
}

// NewFileVersionRepo 创建文件版本仓储
func NewFileVersionRepo(db *gorm.DB) *FileVersionRepo {
	return &FileVersionRepo{db: db}
}

// Create 新增版本记录
func (r *FileVersionRepo) Create(ctx context.Context, tx *gorm.DB, v *model.SubmissionFileVersion) error {
	db := r.db
	if tx != nil {
		db = tx
	}
	return db.WithContext(ctx).Create(v).Error
}

// ListBySubmission 按版本号升序返回投稿的全部版本
func (r *FileVersionRepo) ListBySubmission(ctx context.Context, submissionID int64) ([]model.SubmissionFileVersion, error) {
	items := make([]model.SubmissionFileVersion, 0, 8)
	err := r.db.WithContext(ctx).
		Where("submission_id = ?", submissionID).
		Order("version_no ASC").
		Find(&items).Error
	return items, err
}

// GetByID 按 id 查询版本
func (r *FileVersionRepo) GetByID(ctx context.Context, id int64) (*model.SubmissionFileVersion, error) {
	var v model.SubmissionFileVersion
	if err := r.db.WithContext(ctx).First(&v, id).Error; err != nil {
		return nil, err
	}
	return &v, nil
}

// GetByObjectKey 按对象 key 查询版本（用于定位审核员修订版对应的版本记录）
func (r *FileVersionRepo) GetByObjectKey(ctx context.Context, submissionID int64, objectKey string) (*model.SubmissionFileVersion, error) {
	var v model.SubmissionFileVersion
	err := r.db.WithContext(ctx).
		Where("submission_id = ? AND object_key = ?", submissionID, objectKey).
		First(&v).Error
	if err != nil {
		return nil, err
	}
	return &v, nil
}

// ReassignObjectKey 把指定旧对象 key 的版本记录指向新对象 key
func (r *FileVersionRepo) ReassignObjectKey(
	ctx context.Context,
	tx *gorm.DB,
	submissionID int64,
	oldKey, newKey string,
) error {
	db := r.db
	if tx != nil {
		db = tx
	}
	return db.WithContext(ctx).Model(&model.SubmissionFileVersion{}).
		Where("submission_id = ? AND object_key = ?", submissionID, oldKey).
		Update("object_key", newKey).Error
}

// DeleteByID 删除单条版本记录（仅用于临时对象转正失败后的补偿回滚）
func (r *FileVersionRepo) DeleteByID(ctx context.Context, tx *gorm.DB, id int64) error {
	db := r.db
	if tx != nil {
		db = tx
	}
	return db.WithContext(ctx).Where("id = ?", id).Delete(&model.SubmissionFileVersion{}).Error
}

// DeleteBySubmission 删除投稿下的全部版本记录（仅用于新建投稿补偿回滚）
func (r *FileVersionRepo) DeleteBySubmission(ctx context.Context, tx *gorm.DB, submissionID int64) error {
	db := r.db
	if tx != nil {
		db = tx
	}
	return db.WithContext(ctx).Where("submission_id = ?", submissionID).Delete(&model.SubmissionFileVersion{}).Error
}

// NextVersionNo 返回投稿的下一个版本号
func (r *FileVersionRepo) NextVersionNo(ctx context.Context, submissionID int64) (int, error) {
	var maxNo int
	err := r.db.WithContext(ctx).
		Model(&model.SubmissionFileVersion{}).
		Where("submission_id = ?", submissionID).
		Select("COALESCE(MAX(version_no), 0)").
		Scan(&maxNo).Error
	return maxNo + 1, err
}

// NextVersionNoTx 在事务内先锁住 submissions 行，再计算下一个版本号。
// 并发保存（审核员修订 vs 投稿者编辑器保存）必须走这个方法，
// 否则两边会读到相同的 MAX+1，后插入的一方撞唯一约束回滚。
func (r *FileVersionRepo) NextVersionNoTx(ctx context.Context, tx *gorm.DB, submissionID int64) (int, error) {
	var locked int
	if err := tx.WithContext(ctx).
		Raw("SELECT 1 FROM submissions WHERE id = ? FOR UPDATE", submissionID).
		Scan(&locked).Error; err != nil {
		return 0, err
	}
	var maxNo int
	err := tx.WithContext(ctx).
		Model(&model.SubmissionFileVersion{}).
		Where("submission_id = ?", submissionID).
		Select("COALESCE(MAX(version_no), 0)").
		Scan(&maxNo).Error
	return maxNo + 1, err
}
