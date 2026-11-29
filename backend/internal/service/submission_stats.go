package service

import (
	"context"
	"encoding/json"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
)

// 看板统计：创作中心 / 审核中心首页的聚合口径。
// 只做给定窗口内的聚合，不做缓存——数据量可控，且首页需要相对实时。

// 允许的趋势窗口（天）
const (
	minTrendDays = 7
	maxTrendDays = 90
)

// TrendPoint 趋势图单日数据。
// creator 模式只填 Submitted / Approved，reviewer 模式只填另外三列，
// 前端按 mode 取用，避免返回两套结构。
type TrendPoint struct {
	Date      string `json:"date"`
	Submitted int64  `json:"submitted"`
	Approved  int64  `json:"approved"`
	Lyric     int64  `json:"lyric"`
	IP        int64  `json:"ip"`
	Plugin    int64  `json:"plugin"`
}

// TrendResponse 趋势接口返回
type TrendResponse struct {
	Mode           string       `json:"mode"`
	Days           int          `json:"days"`
	Points         []TrendPoint `json:"points"`
	TotalSubmitted int64        `json:"totalSubmitted"`
	TotalApproved  int64        `json:"totalApproved"`
	TotalHandled   int64        `json:"totalHandled"`
}

// ReviewerRankItem 今日处理榜条目
type ReviewerRankItem struct {
	Name        string `json:"name"`
	DisplayName string `json:"displayName"`
	Avatar      string `json:"avatar"`
	Count       int64  `json:"count"`
	IsMe        bool   `json:"isMe"`
}

// ReviewerRankResponse 今日处理榜
type ReviewerRankResponse struct {
	Total     int64              `json:"total"`
	Items     []ReviewerRankItem `json:"items"`
	MyRank    int                `json:"myRank"`
	MyCount   int64              `json:"myCount"`
	GapToPrev int64              `json:"gapToPrev"`
}

// QualityResponse 质量指标
type QualityResponse struct {
	Mode string `json:"mode"`
	Days int    `json:"days"`
	// PassRate 通过率：已出结果里最终通过的比例（0~1）
	PassRate float64 `json:"passRate"`
	// FirstPassRate 一次通过率：通过且从未被退回/驳回（0~1）
	FirstPassRate float64 `json:"firstPassRate"`
	// AvgReviewMinutes 平均时长（分钟）：creator 为提交到出结果，reviewer 为提交到我出结果
	AvgReviewMinutes float64 `json:"avgReviewMinutes"`
	Approved         int64   `json:"approved"`
	NeedRevision     int64   `json:"needRevision"`
	Rejected         int64   `json:"rejected"`
	MissingAudio     int64   `json:"missingAudio"`
	Handled          int64   `json:"handled"`
}

// trendSince 计算窗口起点：今天往前 days-1 天的零点（CST）
func trendSince(days int) time.Time {
	loc := time.FixedZone("CST", 8*3600)
	now := time.Now().In(loc)
	start := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)
	return start.AddDate(0, 0, -(days - 1))
}

// normDays 收敛窗口天数到合法区间
func normDays(days int) int {
	if days < minTrendDays {
		// days=1 用于「今日」场景，不强制抬到 7
		if days <= 0 {
			return 30
		}
		return days
	}
	if days > maxTrendDays {
		return maxTrendDays
	}
	return days
}

// dayLabels 生成窗口内每天的日期字符串（含今天）
func dayLabels(days int) []string {
	since := trendSince(days)
	labels := make([]string, 0, days)
	for i := 0; i < days; i++ {
		labels = append(labels, since.AddDate(0, 0, i).Format("2006-01-02"))
	}
	return labels
}

// Trend 组装趋势数据
func (s *SubmissionService) Trend(ctx context.Context, user *SubmissionUser, mode string, days int) (*TrendResponse, error) {
	days = normDays(days)
	since := trendSince(days)
	labels := dayLabels(days)

	resp := &TrendResponse{Mode: mode, Days: days, Points: make([]TrendPoint, 0, days)}
	byDate := make(map[string]*TrendPoint, days)
	for i := range labels {
		byDate[labels[i]] = &TrendPoint{Date: labels[i]}
	}

	if mode == "reviewer" {
		lyric, err := s.subRepo.DailyLyricReviewCounts(ctx, "", since)
		if err != nil {
			return nil, err
		}
		ip, err := s.subRepo.DailyIPReviewCounts(ctx, since)
		if err != nil {
			return nil, err
		}
		plugin, err := s.subRepo.DailyPluginReviewCounts(ctx, since)
		if err != nil {
			return nil, err
		}
		for _, row := range lyric {
			if p, ok := byDate[row.Day]; ok {
				p.Lyric = row.Cnt
				resp.TotalHandled += row.Cnt
			}
		}
		for _, row := range ip {
			if p, ok := byDate[row.Day]; ok {
				p.IP = row.Cnt
				resp.TotalHandled += row.Cnt
			}
		}
		for _, row := range plugin {
			if p, ok := byDate[row.Day]; ok {
				p.Plugin = row.Cnt
				resp.TotalHandled += row.Cnt
			}
		}
	} else {
		submitted, err := s.subRepo.DailySubmissionCounts(ctx, user.Name, since)
		if err != nil {
			return nil, err
		}
		approved, err := s.subRepo.DailyApprovedCounts(ctx, user.Name, since)
		if err != nil {
			return nil, err
		}
		for _, row := range submitted {
			if p, ok := byDate[row.Day]; ok {
				p.Submitted = row.Cnt
				resp.TotalSubmitted += row.Cnt
			}
		}
		for _, row := range approved {
			if p, ok := byDate[row.Day]; ok {
				p.Approved = row.Cnt
				resp.TotalApproved += row.Cnt
			}
		}
	}

	for _, label := range labels {
		resp.Points = append(resp.Points, *byDate[label])
	}
	return resp, nil
}

// ReviewerRank 今日处理榜（按审核历史条数计，同一稿件多次处理计多次）
func (s *SubmissionService) ReviewerRank(ctx context.Context, me string, days, limit int) (*ReviewerRankResponse, error) {
	if days <= 0 {
		days = 1
	}
	if limit <= 0 {
		limit = 5
	}
	since := trendSince(days)

	rows, err := s.subRepo.ReviewerCounts(ctx, since)
	if err != nil {
		return nil, err
	}

	resp := &ReviewerRankResponse{Items: make([]ReviewerRankItem, 0, limit)}
	// 我的名次需要在裁剪前算
	myRank, myCount, gap := 0, int64(0), int64(0)
	for i, row := range rows {
		resp.Total += row.Cnt
		if row.Reviewer == me {
			myRank = i + 1
			myCount = row.Cnt
			if i > 0 {
				gap = rows[i-1].Cnt - row.Cnt
			}
		}
	}
	resp.MyRank = myRank
	resp.MyCount = myCount
	resp.GapToPrev = gap

	picked := rows
	if len(rows) > limit {
		picked = rows[:limit]
	}
	for _, row := range picked {
		resp.Items = append(resp.Items, toRankItem(row, me))
	}
	// 我不在前 limit 时补在末尾，首页要能看到自己的位置
	if myRank > limit {
		for _, row := range rows[limit:] {
			if row.Reviewer == me {
				resp.Items = append(resp.Items, toRankItem(row, me))
				break
			}
		}
	}
	return resp, nil
}

// toRankItem 把聚合行转成榜单条目，reviewer_info 解析失败时退回用户名
func toRankItem(row repository.ReviewerCount, me string) ReviewerRankItem {
	item := ReviewerRankItem{
		Name:  row.Reviewer,
		Count: row.Cnt,
		IsMe:  row.Reviewer == me,
	}
	var info model.UserInfo
	if row.Info != "" && json.Unmarshal([]byte(row.Info), &info) == nil {
		item.DisplayName = info.DisplayName
		item.Avatar = info.Avatar
	}
	if item.DisplayName == "" {
		item.DisplayName = row.Reviewer
	}
	return item
}

// Quality 质量指标
func (s *SubmissionService) Quality(ctx context.Context, user *SubmissionUser, mode string, days int) (*QualityResponse, error) {
	days = normDays(days)
	since := trendSince(days)

	resp := &QualityResponse{Mode: mode, Days: days}

	// reviewer 模式是「歌词质量」，看全团队而非个人：审核员的个人产出由处理榜承担
	if mode == "reviewer" {
		outcome, err := s.subRepo.ReviewerOutcome(ctx, "", since)
		if err != nil {
			return nil, err
		}
		firstPass, err := s.subRepo.ReviewerFirstPass(ctx, "", since)
		if err != nil {
			return nil, err
		}
		avg, err := s.subRepo.AvgReviewerLatencyMinutes(ctx, "", since)
		if err != nil {
			return nil, err
		}
		resp.Approved = outcome.Approved
		resp.NeedRevision = outcome.NeedRevision
		resp.Rejected = outcome.Rejected
		resp.MissingAudio = outcome.MissingAudio
		resp.Handled = outcome.Handled()
		resp.AvgReviewMinutes = avg
		if outcome.Handled() > 0 {
			resp.PassRate = float64(outcome.Approved) / float64(outcome.Handled())
		}
		if outcome.Approved > 0 {
			resp.FirstPassRate = float64(firstPass) / float64(outcome.Approved)
		}
		return resp, nil
	}

	outcome, err := s.subRepo.CreatorOutcome(ctx, user.Name, since)
	if err != nil {
		return nil, err
	}
	firstPass, err := s.subRepo.CreatorFirstPass(ctx, user.Name, since)
	if err != nil {
		return nil, err
	}
	avg, err := s.subRepo.AvgCreatorReviewMinutes(ctx, user.Name, since)
	if err != nil {
		return nil, err
	}
	resp.Approved = outcome.Approved
	resp.NeedRevision = outcome.NeedRevision
	resp.Rejected = outcome.Rejected
	resp.MissingAudio = outcome.MissingAudio
	resp.Handled = outcome.Handled()
	resp.AvgReviewMinutes = avg
	if outcome.Handled() > 0 {
		resp.PassRate = float64(outcome.Approved) / float64(outcome.Handled())
	}
	if outcome.Approved > 0 {
		resp.FirstPassRate = float64(firstPass) / float64(outcome.Approved)
	}
	return resp, nil
}
