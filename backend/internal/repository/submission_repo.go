package repository

import (
	"context"
	"errors"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// SubmissionRepo 投稿数据访问层
type SubmissionRepo struct {
	db *gorm.DB
}

func NewSubmissionRepo(db *gorm.DB) *SubmissionRepo {
	return &SubmissionRepo{db: db}
}

// Create 创建投稿（在事务中调用）
func (r *SubmissionRepo) Create(ctx context.Context, tx *gorm.DB, s *model.Submission) error {
	if tx == nil {
		tx = r.db.WithContext(ctx)
	}
	return tx.WithContext(ctx).Create(s).Error
}

// DeleteByID 物理删除投稿（仅用于临时对象转正失败后的补偿回滚）
func (r *SubmissionRepo) DeleteByID(ctx context.Context, tx *gorm.DB, id int64) error {
	if tx == nil {
		tx = r.db.WithContext(ctx)
	}
	return tx.WithContext(ctx).Where("id = ?", id).Delete(&model.Submission{}).Error
}

// GetByID 查询投稿详情
func (r *SubmissionRepo) GetByID(ctx context.Context, id int64) (*model.Submission, error) {
	var s model.Submission
	if err := r.db.WithContext(ctx).First(&s, id).Error; err != nil {
		return nil, err
	}
	return &s, nil
}

// GetByIDForUpdate 加锁查询（事务内）
func (r *SubmissionRepo) GetByIDForUpdate(ctx context.Context, tx *gorm.DB, id int64) (*model.Submission, error) {
	if tx == nil {
		tx = r.db.WithContext(ctx)
	}
	var s model.Submission
	if err := tx.WithContext(ctx).
		Set("gorm:query_option", "FOR UPDATE").
		First(&s, id).Error; err != nil {
		return nil, err
	}
	return &s, nil
}

// UpdateStatus 更新投稿状态（事务内）
func (r *SubmissionRepo) UpdateStatus(ctx context.Context, tx *gorm.DB, s *model.Submission) error {
	if tx == nil {
		tx = r.db.WithContext(ctx)
	}
	return tx.WithContext(ctx).Model(&model.Submission{}).
		Where("id = ?", s.ID).
		Updates(map[string]any{
			"status":                s.Status,
			"reviewer":              s.Reviewer,
			"reviewed_at":           s.ReviewedAt,
			"review_comment":        s.ReviewComment,
			"revision_requested_at": s.RevisionRequestedAt,
			"closed_at":             s.ClosedAt,
			"closed_by":             s.ClosedBy,
			"closed_by_info":        s.ClosedByInfo,
			"file_updated_at":       s.FileUpdatedAt,
		}).Error
}

// UpdateStatusWhere 条件更新投稿状态：仅当当前状态在 fromStatuses 中才生效
func (r *SubmissionRepo) UpdateStatusWhere(ctx context.Context, tx *gorm.DB, s *model.Submission, fromStatuses []string) (bool, error) {
	if tx == nil {
		tx = r.db.WithContext(ctx)
	}
	res := tx.WithContext(ctx).Model(&model.Submission{}).
		Where("id = ? AND status IN ?", s.ID, fromStatuses).
		Updates(map[string]any{
			"status":                s.Status,
			"reviewer":              s.Reviewer,
			"reviewer_info":         s.ReviewerInfo,
			"reviewed_at":           s.ReviewedAt,
			"review_lease_at":       s.ReviewLeaseAt,
			"review_comment":        s.ReviewComment,
			"revision_requested_at": s.RevisionRequestedAt,
			"closed_at":             s.ClosedAt,
			"closed_by":             s.ClosedBy,
			"closed_by_info":        s.ClosedByInfo,
			"file_updated_at":       s.FileUpdatedAt,

			// 修订版（审核员提交后等投稿者确认）
			"revision_file_key":      s.RevisionFileKey,
			"revision_ttml":          s.RevisionTTML,
			"revision_metadata":      s.RevisionMetadata,
			"revision_at":            s.RevisionAt,
			"revision_reviewer":      s.RevisionReviewer,
			"revision_reviewer_info": s.RevisionReviewerInfo,
		})
	if res.Error != nil {
		return false, res.Error
	}
	return res.RowsAffected == 1, nil
}

// MarkFirstSubmissionIfEligible 首次投稿标识
func (r *SubmissionRepo) MarkFirstSubmissionIfEligible(ctx context.Context, tx *gorm.DB, s *model.Submission) (bool, error) {
	if tx == nil {
		tx = r.db.WithContext(ctx)
	}
	res := tx.WithContext(ctx).Model(&model.Submission{}).
		Where("id = ?", s.ID).
		Where(`NOT EXISTS (
			SELECT 1 FROM submissions s2
			WHERE s2.submitter = ? AND s2.id <> ? AND s2.status = ?
		)`, s.Submitter, s.ID, model.StatusApproved).
		Update("is_first_submission", true)
	if res.Error != nil {
		return false, res.Error
	}
	if res.RowsAffected == 1 {
		s.IsFirstSubmission = true
	}
	return res.RowsAffected == 1, nil
}

// RefreshReviewLease 刷新审核占用心跳时间，仅当该投稿仍由 reviewer 持有时生效
func (r *SubmissionRepo) RefreshReviewLease(ctx context.Context, id int64, reviewer string, at time.Time) (bool, error) {
	res := r.db.WithContext(ctx).Model(&model.Submission{}).
		Where("id = ? AND status = ? AND reviewer = ?", id, model.StatusReviewing, reviewer).
		// UpdateColumn：只刷心跳时间，不改 updated_at（避免列表“更新时间”被心跳刷屏）
		UpdateColumn("review_lease_at", at)
	if res.Error != nil {
		return false, res.Error
	}
	return res.RowsAffected == 1, nil
}

// ReleaseStaleReviewing 释放超时未心跳的审核占用（reviewing → pending）。
// cutoff 之前（或从未写入租约时间）的记录视为审核员已离开。
//
// 与 AutoReject 一致：在同一事务内先用 FOR UPDATE SKIP LOCKED 锁定候选批次，
// 多实例并发时各自处理不同批次；再用 UPDATE ... RETURNING id 只返回真正被
// 释放的行，避免对「两次查询之间已被心跳刷新」的候选误发状态变更广播。
func (r *SubmissionRepo) ReleaseStaleReviewing(ctx context.Context, cutoff time.Time) ([]model.Submission, error) {
	const batch = 200

	var releasedIDs []int64
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var candidates []model.Submission
		if err := tx.Model(&model.Submission{}).
			Select("id").
			Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
			Where("status = ? AND (review_lease_at IS NULL OR review_lease_at < ?)", model.StatusReviewing, cutoff).
			Order("id").
			Limit(batch).
			Find(&candidates).Error; err != nil {
			return err
		}
		if len(candidates) == 0 {
			return nil
		}

		ids := make([]int64, 0, len(candidates))
		for i := range candidates {
			ids = append(ids, candidates[i].ID)
		}

		// 条件更新 + RETURNING id：外层复核超时条件，保持原「条件更新」的防御语义，
		// 而返回值只包含此刻真正被 UPDATE 命中的行。
		return tx.Raw(`
			UPDATE submissions
			SET status = ?, reviewer = '', reviewer_info = NULL, review_lease_at = NULL
			WHERE id IN ?
			  AND status = ? AND (review_lease_at IS NULL OR review_lease_at < ?)
			RETURNING id`,
			model.StatusPending, ids, model.StatusReviewing, cutoff,
		).Scan(&releasedIDs).Error
	})
	if err != nil {
		return nil, err
	}

	released := make([]model.Submission, 0, len(releasedIDs))
	for _, id := range releasedIDs {
		released = append(released, model.Submission{ID: id})
	}
	return released, nil
}

// UpdateFile 更新投稿文件
func (r *SubmissionRepo) UpdateFile(ctx context.Context, tx *gorm.DB, id int64, fileName string, metadata *model.Submission, newStatus string) error {
	if tx == nil {
		tx = r.db.WithContext(ctx)
	}
	updates := map[string]any{
		"file_name":       fileName,
		"file_updated_at": time.Now(),
	}
	if newStatus != "" {
		updates["status"] = newStatus
	}
	if metadata != nil {
		updates["title"] = metadata.Title
		updates["artist"] = metadata.Artist
		updates["album"] = metadata.Album
		updates["ncm_id"] = metadata.NcmID
		updates["qq_id"] = metadata.QqID
		updates["am_id"] = metadata.AmID
		updates["spotify_id"] = metadata.SpotifyID
		updates["notes"] = metadata.Notes
		updates["tags"] = metadata.Tags
		updates["metadata"] = metadata.Metadata
		updates["language"] = metadata.Language
		// Languages 为 nil 表示本次更新没带多选语言，
		// 此时不动该列，避免把已有多选语言清空。
		if metadata.Languages != nil {
			updates["languages"] = metadata.Languages
		}
	}
	return tx.WithContext(ctx).Model(&model.Submission{}).
		Where("id = ?", id).
		Updates(updates).Error
}

// Close 关闭投稿
func (r *SubmissionRepo) Close(ctx context.Context, tx *gorm.DB, id int64, closedBy string, closedByInfo *model.UserInfo) error {
	if tx == nil {
		tx = r.db.WithContext(ctx)
	}
	return tx.WithContext(ctx).Model(&model.Submission{}).
		Where("id = ?", id).
		Updates(map[string]any{
			"status":         model.StatusClosed,
			"closed_at":      time.Now(),
			"closed_by":      closedBy,
			"closed_by_info": closedByInfo,
		}).Error
}

// ListQuery 列表查询参数
type ListQuery struct {
	Mode     string // review / square / creator
	Status   string // all / pending / processing / rejected / approved / need_revision / missing_audio
	Language string // others / ja / zh / en / ko
	Search   string
	// Sort 排序：newest（默认）/ oldest / updated
	Sort  string
	Page  int
	Limit int
	// Submitter 仅 creator 模式有效，限定投稿人
	Submitter string
}

// ListResult 列表查询结果
type ListResult struct {
	Total int64
	Items []model.Submission
}

// List 列表查询
//
// processing 在原 JS 实现中是 pending+reviewing+need_revision+missing_audio 的合集
func (r *SubmissionRepo) List(ctx context.Context, q ListQuery) (*ListResult, error) {
	if q.Page < 1 {
		q.Page = 1
	}
	if q.Limit < 1 {
		q.Limit = 50
	}
	if q.Limit > 500 {
		q.Limit = 500
	}

	db := r.db.WithContext(ctx).Model(&model.Submission{})

	switch q.Mode {
	case "creator":
		// 创作中心：仅返回当前用户自己的投稿
		if q.Submitter == "" {
			return &ListResult{Items: []model.Submission{}}, nil
		}
		db = db.Where("submitter = ?", q.Submitter)
	case "square":
		// 广场：返回除 draft 外的可见投稿
		db = db.Where("status <> ?", model.StatusDraft)
	case "review":
		// 审核中心：返回所有非 draft 投稿
		db = db.Where("status <> ?", model.StatusDraft)
	default:
		// 默认 creator 行为
		if q.Submitter == "" {
			return &ListResult{Items: []model.Submission{}}, nil
		}
		db = db.Where("submitter = ?", q.Submitter)
	}

	if q.Status != "" && q.Status != "all" {
		if q.Status == "processing" {
			db = db.Where("status IN ?", []string{
				model.StatusPending,
				model.StatusReviewing,
				model.StatusNeedRevision,
				model.StatusMissingAudio,
			})
		} else {
			db = db.Where("status = ?", q.Status)
		}
	}

	if q.Language != "" && q.Language != "others" {
		db = db.Where("language = ?", q.Language)
	}

	if q.Search != "" {
		// 使用 GIN 索引的 to_tsvector 全文搜索
		db = db.Where(
			"to_tsvector('simple', coalesce(title,'') || ' ' || coalesce(artist,'') || ' ' || coalesce(album,'') || ' ' || coalesce(submitter,'')) @@ plainto_tsquery('simple', ?)",
			q.Search,
		)
	}

	var total int64
	if err := db.Count(&total).Error; err != nil {
		return nil, err
	}

	var items []model.Submission
	// Sort 只做白名单映射，绝不把外部传入的字符串拼进 Order
	order := "created_at DESC"
	switch q.Sort {
	case "oldest":
		order = "created_at ASC"
	case "updated":
		order = "updated_at DESC"
	}
	if err := db.
		Omit("DiffSnapshot").
		Order(order).
		Offset((q.Page - 1) * q.Limit).
		Limit(q.Limit).
		Find(&items).Error; err != nil {
		return nil, err
	}

	return &ListResult{Total: total, Items: items}, nil
}

// SubmittedFileNames 返回给定文件名中已存在于站内投稿记录（含 GitHub 迁移创建的投稿）的文件名集合。
//
// 审核通过的投稿会被推送到 GitHub 仓库并进入曲库，GitHub 迁移也会在站内创建投稿记录，
// 这些文件已经作为站内投稿展示，不应在「GitHub 投稿」列表里重复出现。
func (r *SubmissionRepo) SubmittedFileNames(
	ctx context.Context, files []string,
) (map[string]struct{}, error) {
	out := make(map[string]struct{})
	if len(files) == 0 {
		return out, nil
	}
	type fileRow struct {
		FileName string `gorm:"column:file_name"`
	}
	var rows []fileRow
	err := r.db.WithContext(ctx).Raw(`
		SELECT DISTINCT t.file_name
		  FROM (
			SELECT s.file_name FROM submissions s WHERE s.file_name IN ?
			UNION
			SELECT v.file_name FROM submission_file_versions v WHERE v.file_name IN ?
		  ) t`, files, files).Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.FileName] = struct{}{}
	}
	return out, nil
}

// CountApprovedBySubmitters 批量统计一批用户的已通过投稿数，返回 submitter → count
func (r *SubmissionRepo) CountApprovedBySubmitters(ctx context.Context, submitters []string) (map[string]int64, error) {
	out := make(map[string]int64, len(submitters))
	if len(submitters) == 0 {
		return out, nil
	}
	type row struct {
		Submitter string
		Cnt       int64
	}
	var rows []row
	if err := r.db.WithContext(ctx).Model(&model.Submission{}).
		Select("submitter, COUNT(*) AS cnt").
		Where("submitter IN ?", submitters).
		Where("status = ?", model.StatusApproved).
		Group("submitter").
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, item := range rows {
		out[item.Submitter] = item.Cnt
	}
	return out, nil
}

// Stats 各状态计数
type Stats struct {
	Pending      int64 `json:"pending"`
	Reviewing    int64 `json:"reviewing"`
	Approved     int64 `json:"approved"`
	Rejected     int64 `json:"rejected"`
	NeedRevision int64 `json:"needRevision"`
	MissingAudio int64 `json:"missingAudio"`
	Closed       int64 `json:"closed"`
	Draft        int64 `json:"draft"`
	// Revised 审核员已提交修订版、等待投稿者确认的数量
	Revised int64 `json:"revised"`
}

func (r *SubmissionRepo) Stats(ctx context.Context, submitter string) (*Stats, error) {
	type row struct {
		Status string
		Cnt    int64
	}
	var rows []row
	db := r.db.WithContext(ctx).Model(&model.Submission{}).
		Select("status, COUNT(*) AS cnt").
		Group("status")
	if submitter != "" {
		db = db.Where("submitter = ?", submitter)
	}
	if err := db.Scan(&rows).Error; err != nil {
		return nil, err
	}
	stats := &Stats{}
	for i := range rows {
		switch rows[i].Status {
		case model.StatusPending:
			stats.Pending = rows[i].Cnt
		case model.StatusReviewing:
			stats.Reviewing = rows[i].Cnt
		case model.StatusApproved:
			stats.Approved = rows[i].Cnt
		case model.StatusRejected:
			stats.Rejected = rows[i].Cnt
		case model.StatusNeedRevision:
			stats.NeedRevision = rows[i].Cnt
		case model.StatusMissingAudio:
			stats.MissingAudio = rows[i].Cnt
		case model.StatusClosed:
			stats.Closed = rows[i].Cnt
		case model.StatusDraft:
			stats.Draft = rows[i].Cnt
		case model.StatusRevised:
			stats.Revised = rows[i].Cnt
		}
	}
	return stats, nil
}

// ListNeedRevisionOverdue 查询 need_revision 且超过 cutoff 的投稿
func (r *SubmissionRepo) ListNeedRevisionOverdue(ctx context.Context, cutoff time.Time, limit int) ([]model.Submission, error) {
	if limit <= 0 {
		limit = 500
	}
	var items []model.Submission
	err := r.db.WithContext(ctx).
		Where("status = ? AND revision_requested_at < ?", model.StatusNeedRevision, cutoff).
		Order("revision_requested_at ASC").
		Limit(limit).
		Find(&items).Error
	return items, err
}

// AutoReject 系统自动拒绝（事务内更新 + 返回受影响记录）
func (r *SubmissionRepo) AutoReject(ctx context.Context, tx *gorm.DB, cutoff time.Time) ([]model.Submission, error) {
	if tx == nil {
		tx = r.db.WithContext(ctx)
	}
	const batch = 500

	// FOR UPDATE SKIP LOCKED：多实例并发时各自处理不同批次，
	// 避免重复写审核历史、重复删文件与重复通知
	var items []model.Submission
	if err := tx.WithContext(ctx).
		Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
		Where("status = ? AND revision_requested_at < ?", model.StatusNeedRevision, cutoff).
		Order("revision_requested_at ASC").
		Limit(batch).
		Find(&items).Error; err != nil {
		return nil, err
	}
	if len(items) == 0 {
		return nil, nil
	}

	ids := make([]int64, 0, len(items))
	for i := range items {
		ids = append(ids, items[i].ID)
	}

	// 条件更新：只更新仍处于 need_revision 的记录，避免覆盖并发的人工审核结果。
	// 注意：不要用 Table+Clauses(Returning)+Updates，GORM 在没有 Model 时会 panic。
	err := tx.WithContext(ctx).Model(&model.Submission{}).
		Where("id IN ?", ids).
		Where("status = ?", model.StatusNeedRevision).
		Updates(map[string]any{
			"status":          model.StatusRejected,
			"reviewer":        "system",
			"reviewer_info":   &model.UserInfo{Username: "system", DisplayName: "系统"},
			"reviewed_at":     time.Now(),
			"review_lease_at": nil,
			"review_comment":  gorm.Expr("COALESCE(review_comment,'') || E'\n[系统自动处理] 超过4天未修改，自动拒绝。'"),
		}).Error
	if err != nil {
		return nil, err
	}
	return items, nil
}

// ReviewHistoryRepo 审核历史
type ReviewHistoryRepo struct {
	db *gorm.DB
}

func NewReviewHistoryRepo(db *gorm.DB) *ReviewHistoryRepo {
	return &ReviewHistoryRepo{db: db}
}

// ListBySubmission 按时间倒序返回投稿的审核历史
func (r *ReviewHistoryRepo) ListBySubmission(ctx context.Context, submissionID int64) ([]model.ReviewHistory, error) {
	var items []model.ReviewHistory
	err := r.db.WithContext(ctx).
		Where("submission_id = ?", submissionID).
		Order("reviewed_at DESC").
		Find(&items).Error
	return items, err
}

// Insert 插入审核历史（事务内）
func (r *ReviewHistoryRepo) Insert(ctx context.Context, tx *gorm.DB, h *model.ReviewHistory) error {
	if tx == nil {
		tx = r.db.WithContext(ctx)
	}
	return tx.WithContext(ctx).Create(h).Error
}

// FileHistoryRepo 文件更新历史
type FileHistoryRepo struct {
	db *gorm.DB
}

func NewFileHistoryRepo(db *gorm.DB) *FileHistoryRepo {
	return &FileHistoryRepo{db: db}
}

// ListBySubmission 按时间倒序返回投稿的文件更新历史
func (r *FileHistoryRepo) ListBySubmission(ctx context.Context, submissionID int64) ([]model.SubmissionFileHistory, error) {
	var items []model.SubmissionFileHistory
	err := r.db.WithContext(ctx).
		Where("submission_id = ?", submissionID).
		Order("uploaded_at DESC").
		Find(&items).Error
	return items, err
}

// Insert 插入文件更新历史（事务内）
func (r *FileHistoryRepo) Insert(ctx context.Context, tx *gorm.DB, h *model.SubmissionFileHistory) error {
	if tx == nil {
		tx = r.db.WithContext(ctx)
	}
	return tx.WithContext(ctx).Create(h).Error
}

// DeleteByID 删除一条文件更新历史（仅用于临时对象转正失败后的补偿回滚）
func (r *FileHistoryRepo) DeleteByID(ctx context.Context, tx *gorm.DB, id int64) error {
	if tx == nil {
		tx = r.db.WithContext(ctx)
	}
	return tx.WithContext(ctx).Where("id = ?", id).Delete(&model.SubmissionFileHistory{}).Error
}

// CommentRepo 评论
type CommentRepo struct {
	db *gorm.DB
}

func NewCommentRepo(db *gorm.DB) *CommentRepo {
	return &CommentRepo{db: db}
}

// ListBySubmission 按时间正序返回评论
func (r *CommentRepo) ListBySubmission(ctx context.Context, submissionID int64) ([]model.Comment, error) {
	var items []model.Comment
	err := r.db.WithContext(ctx).
		Where("submission_id = ?", submissionID).
		Order("created_at ASC").
		Find(&items).Error
	return items, err
}

// Insert 插入评论
func (r *CommentRepo) Insert(ctx context.Context, c *model.Comment) error {
	return r.db.WithContext(ctx).Create(c).Error
}

// InsertTx 在事务内插入评论。
// 事务若持有 submissions 行锁，另开连接插入评论会因外键行锁等待造成自锁，必须复用 tx。
func (r *CommentRepo) InsertTx(ctx context.Context, tx *gorm.DB, c *model.Comment) error {
	if tx == nil {
		return r.Insert(ctx, c)
	}
	return tx.WithContext(ctx).Create(c).Error
}

// ReviewReportRepo 审核报告
type ReviewReportRepo struct {
	db *gorm.DB
}

func NewReviewReportRepo(db *gorm.DB) *ReviewReportRepo {
	return &ReviewReportRepo{db: db}
}

// Insert 插入审核报告
func (r *ReviewReportRepo) Insert(ctx context.Context, tx *gorm.DB, rep *model.ReviewReport) error {
	if tx == nil {
		tx = r.db.WithContext(ctx)
	}
	return tx.WithContext(ctx).Create(rep).Error
}

// ListBySubmission 按时间倒序返回某投稿的审核报告（最近一份在前）
func (r *ReviewReportRepo) ListBySubmission(ctx context.Context, submissionID int64) ([]model.ReviewReport, error) {
	var items []model.ReviewReport
	err := r.db.WithContext(ctx).
		Where("submission_id = ?", submissionID).
		Order("created_at DESC").
		Find(&items).Error
	return items, err
}

// LatestBySubmission 返回最新一份审核报告，无则返回 nil
func (r *ReviewReportRepo) LatestBySubmission(ctx context.Context, submissionID int64) (*model.ReviewReport, error) {
	var item model.ReviewReport
	err := r.db.WithContext(ctx).
		Where("submission_id = ?", submissionID).
		Order("created_at DESC").
		Limit(1).
		First(&item).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &item, nil
}

// AudioRepo 音频附件
type AudioRepo struct {
	db *gorm.DB
}

func NewAudioRepo(db *gorm.DB) *AudioRepo {
	return &AudioRepo{db: db}
}

// GetBySubmissionID 查询投稿的第一条音频（兼容旧调用）
func (r *AudioRepo) GetBySubmissionID(ctx context.Context, submissionID int64) (*model.SubmissionAudio, error) {
	var a model.SubmissionAudio
	if err := r.db.WithContext(ctx).Where("submission_id = ?", submissionID).Order("uploaded_at ASC").First(&a).Error; err != nil {
		return nil, err
	}
	return &a, nil
}

// ListBySubmissionID 查询投稿的全部音频（按上传时间升序）
func (r *AudioRepo) ListBySubmissionID(ctx context.Context, submissionID int64) ([]*model.SubmissionAudio, error) {
	var list []*model.SubmissionAudio
	if err := r.db.WithContext(ctx).Where("submission_id = ?", submissionID).Order("uploaded_at ASC").Find(&list).Error; err != nil {
		return nil, err
	}
	return list, nil
}

// Append 插入一条音频附件（支持每个投稿多条）
func (r *AudioRepo) Append(ctx context.Context, a *model.SubmissionAudio) error {
	return r.db.WithContext(ctx).Create(a).Error
}

// ReviewerRepo 审核员名单
type ReviewerRepo struct {
	db *gorm.DB
}

func NewReviewerRepo(db *gorm.DB) *ReviewerRepo {
	return &ReviewerRepo{db: db}
}

// ListAll 返回所有审核员用户名
func (r *ReviewerRepo) ListAll(ctx context.Context) ([]string, error) {
	var names []string
	err := r.db.WithContext(ctx).Model(&model.Reviewer{}).
		Pluck("username", &names).Error
	return names, err
}

// IsReviewer 判断是否审核员
func (r *ReviewerRepo) IsReviewer(ctx context.Context, username string) (bool, error) {
	if username == "" {
		return false, nil
	}
	var cnt int64
	err := r.db.WithContext(ctx).Model(&model.Reviewer{}).
		Where("username = ?", username).
		Count(&cnt).Error
	return cnt > 0, err
}

// Add 添加审核员
func (r *ReviewerRepo) Add(ctx context.Context, username string) error {
	if username == "" {
		return errors.New("username required")
	}
	rv := model.Reviewer{Username: username}
	// ON CONFLICT DO NOTHING
	return r.db.WithContext(ctx).
		Clauses(clause.OnConflict{DoNothing: true}).
		Create(&rv).Error
}

// Remove 移除审核员
func (r *ReviewerRepo) Remove(ctx context.Context, username string) error {
	return r.db.WithContext(ctx).
		Where("username = ?", username).
		Delete(&model.Reviewer{}).Error
}

// AdminRepo 超级管理员名单
type AdminRepo struct {
	db *gorm.DB
}

func NewAdminRepo(db *gorm.DB) *AdminRepo {
	return &AdminRepo{db: db}
}

// ListAll 返回所有超级管理员用户名
func (r *AdminRepo) ListAll(ctx context.Context) ([]string, error) {
	var names []string
	err := r.db.WithContext(ctx).Model(&model.Admin{}).
		Pluck("username", &names).Error
	return names, err
}

// IsAdmin 判断是否超级管理员
func (r *AdminRepo) IsAdmin(ctx context.Context, username string) (bool, error) {
	if username == "" {
		return false, nil
	}
	var cnt int64
	err := r.db.WithContext(ctx).Model(&model.Admin{}).
		Where("username = ?", username).
		Count(&cnt).Error
	return cnt > 0, err
}
