package repository

import (
	"context"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/model"
)

// 创作中心 / 审核中心的看板聚合

// cst 看板统计使用的时区
var cst = time.FixedZone("CST", 8*3600)

// DailyCount 按日聚合结果
type DailyCount struct {
	Day   string
	Label string
	Cnt   int64
}

// ReviewerCount 单个审核员的处理量
type ReviewerCount struct {
	Reviewer string
	Cnt      int64
	Info     string // reviewer_info 的 JSON 文本，由 service 解析
}

// Outcome 处理结果分布
type Outcome struct {
	Approved     int64
	NeedRevision int64
	Rejected     int64
	MissingAudio int64
	Pending      int64
	Reviewing    int64
}

// Handled 已出结果的总数
func (o Outcome) Handled() int64 {
	return o.Approved + o.NeedRevision + o.Rejected + o.MissingAudio
}

// DailySubmissionCounts 每日投稿量（creator 视角）
func (r *SubmissionRepo) DailySubmissionCounts(ctx context.Context, submitter string, since time.Time) ([]DailyCount, error) {
	var rows []DailyCount
	db := r.db.WithContext(ctx).Model(&model.Submission{}).
		Select("TO_CHAR(created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS day, COUNT(*) AS cnt").
		Where("created_at >= ?", since).
		Group("day")
	if submitter != "" {
		db = db.Where("submitter = ?", submitter)
	}
	err := db.Scan(&rows).Error
	return rows, err
}

// DailyApprovedCounts 每日通过量，按出结果时间（reviewed_at）归日
func (r *SubmissionRepo) DailyApprovedCounts(ctx context.Context, submitter string, since time.Time) ([]DailyCount, error) {
	var rows []DailyCount
	db := r.db.WithContext(ctx).Model(&model.Submission{}).
		Select("TO_CHAR(reviewed_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS day, COUNT(*) AS cnt").
		Where("status = ? AND reviewed_at >= ?", model.StatusApproved, since).
		Group("day")
	if submitter != "" {
		db = db.Where("submitter = ?", submitter)
	}
	err := db.Scan(&rows).Error
	return rows, err
}

// DailyLyricReviewCounts 每日歌词审核动作数（取自审核历史，reviewer 为空表示全团队）
func (r *SubmissionRepo) DailyLyricReviewCounts(ctx context.Context, reviewer string, since time.Time) ([]DailyCount, error) {
	var rows []DailyCount
	db := r.db.WithContext(ctx).Model(&model.ReviewHistory{}).
		Select("TO_CHAR(reviewed_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS day, COUNT(*) AS cnt").
		Where("reviewed_at >= ?", since).
		Group("day")
	if reviewer != "" {
		db = db.Where("reviewer = ?", reviewer)
	}
	err := db.Scan(&rows).Error
	return rows, err
}

// DailyIPReviewCounts 每日 IP 投稿处理数。
// search_ip_submissions 没有审核人/审核时间字段，只能用 status + updated_at 近似，
// 因此这里只做团队总量，不区分审核人。
func (r *SubmissionRepo) DailyIPReviewCounts(ctx context.Context, since time.Time) ([]DailyCount, error) {
	var rows []DailyCount
	err := r.db.WithContext(ctx).Model(&model.SearchIPSubmission{}).
		Select("TO_CHAR(updated_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS day, COUNT(*) AS cnt").
		Where("status IN ? AND updated_at >= ?", []string{model.StatusApproved, model.StatusRejected}, since).
		Group("day").
		Scan(&rows).Error
	return rows, err
}

// DailyPluginReviewCounts 每日插件审核动作数
func (r *SubmissionRepo) DailyPluginReviewCounts(ctx context.Context, since time.Time) ([]DailyCount, error) {
	var rows []DailyCount
	err := r.db.WithContext(ctx).Model(&model.PluginReviewHistory{}).
		Select("TO_CHAR(reviewed_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS day, COUNT(*) AS cnt").
		Where("reviewed_at >= ?", since).
		Group("day").
		Scan(&rows).Error
	return rows, err
}

// ReviewerCounts 时间窗口内各审核员的处理量，按处理量降序。
// reviewer_info 用 MAX(::text) 取一份样本，避免 jsonb 聚合扫描问题。
func (r *SubmissionRepo) ReviewerCounts(ctx context.Context, since time.Time) ([]ReviewerCount, error) {
	var rows []ReviewerCount
	err := r.db.WithContext(ctx).Model(&model.ReviewHistory{}).
		Select("reviewer, COUNT(*) AS cnt, MAX(reviewer_info::text) AS info").
		Where("reviewed_at >= ?", since).
		Group("reviewer").
		Order("cnt DESC, reviewer ASC").
		Scan(&rows).Error
	return rows, err
}

// creatorOutcome 投稿者在窗口内的结果分布（按 reviewed_at 归日）
type outcomeRow struct {
	Status string
	Cnt    int64
}

func (r *SubmissionRepo) CreatorOutcome(ctx context.Context, submitter string, since time.Time) (Outcome, error) {
	var rows []outcomeRow
	err := r.db.WithContext(ctx).Model(&model.Submission{}).
		Select("status, COUNT(*) AS cnt").
		Where("submitter = ? AND reviewed_at >= ?", submitter, since).
		Group("status").
		Scan(&rows).Error
	if err != nil {
		return Outcome{}, err
	}
	return foldOutcome(rows), nil
}

// ReviewerOutcome 窗口内的处理结果分布；reviewer 为空表示全团队
func (r *SubmissionRepo) ReviewerOutcome(ctx context.Context, reviewer string, since time.Time) (Outcome, error) {
	var rows []outcomeRow
	db := r.db.WithContext(ctx).Model(&model.ReviewHistory{}).
		Select("status, COUNT(*) AS cnt").
		Where("reviewed_at >= ?", since).
		Group("status")
	if reviewer != "" {
		db = db.Where("reviewer = ?", reviewer)
	}
	err := db.Scan(&rows).Error
	if err != nil {
		return Outcome{}, err
	}
	return foldOutcome(rows), nil
}

func foldOutcome(rows []outcomeRow) Outcome {
	var o Outcome
	for _, row := range rows {
		switch row.Status {
		case model.StatusApproved:
			o.Approved = row.Cnt
		case model.StatusNeedRevision:
			o.NeedRevision = row.Cnt
		case model.StatusRejected:
			o.Rejected = row.Cnt
		case model.StatusMissingAudio:
			o.MissingAudio = row.Cnt
		case model.StatusPending:
			o.Pending = row.Cnt
		case model.StatusReviewing:
			o.Reviewing = row.Cnt
		}
	}
	return o
}

// CreatorFirstPass 投稿者在窗口内通过的稿件里，从未被退回/驳回过的数量。
// 一次通过率 = 该值 / 通过数。
func (r *SubmissionRepo) CreatorFirstPass(ctx context.Context, submitter string, since time.Time) (int64, error) {
	var cnt int64
	err := r.db.WithContext(ctx).Model(&model.Submission{}).
		Where("submitter = ? AND status = ? AND reviewed_at >= ?", submitter, model.StatusApproved, since).
		Where("NOT EXISTS (SELECT 1 FROM submission_review_history h WHERE h.submission_id = submissions.id AND h.status IN ?)",
			[]string{model.StatusNeedRevision, model.StatusRejected}).
		Count(&cnt).Error
	return cnt, err
}

// ReviewerFirstPass 窗口内判定的“通过”里，此前没有更早的退回/驳回记录的数量；
// reviewer 为空表示全团队。
func (r *SubmissionRepo) ReviewerFirstPass(ctx context.Context, reviewer string, since time.Time) (int64, error) {
	var cnt int64
	db := r.db.WithContext(ctx).Model(&model.ReviewHistory{}).
		Where("status = ? AND reviewed_at >= ?", model.StatusApproved, since).
		Where("NOT EXISTS (SELECT 1 FROM submission_review_history h2 WHERE h2.submission_id = submission_review_history.submission_id AND h2.status IN ? AND h2.reviewed_at < submission_review_history.reviewed_at)",
			[]string{model.StatusNeedRevision, model.StatusRejected})
	if reviewer != "" {
		db = db.Where("reviewer = ?", reviewer)
	}
	err := db.Count(&cnt).Error
	return cnt, err
}

// AvgCreatorReviewMinutes 投稿从提交到出结果的平均时长（分钟）
func (r *SubmissionRepo) AvgCreatorReviewMinutes(ctx context.Context, submitter string, since time.Time) (float64, error) {
	var avg *float64
	err := r.db.WithContext(ctx).Model(&model.Submission{}).
		Select("AVG(EXTRACT(EPOCH FROM (reviewed_at - created_at)) / 60)").
		Where("submitter = ? AND reviewed_at >= ? AND reviewed_at > created_at", submitter, since).
		Scan(&avg).Error
	if err != nil || avg == nil {
		return 0, err
	}
	return *avg, nil
}

// AvgReviewerLatencyMinutes 稿件从提交到出结果的平均时长（分钟）；
// reviewer 为空表示全团队。
func (r *SubmissionRepo) AvgReviewerLatencyMinutes(ctx context.Context, reviewer string, since time.Time) (float64, error) {
	var avg *float64
	db := r.db.WithContext(ctx).Table("submission_review_history AS h").
		Select("AVG(EXTRACT(EPOCH FROM (h.reviewed_at - s.created_at)) / 60)").
		Joins("JOIN submissions AS s ON s.id = h.submission_id").
		Where("h.reviewed_at >= ? AND h.reviewed_at > s.created_at", since)
	if reviewer != "" {
		db = db.Where("h.reviewer = ?", reviewer)
	}
	err := db.Scan(&avg).Error
	if err != nil || avg == nil {
		return 0, err
	}
	return *avg, nil
}
