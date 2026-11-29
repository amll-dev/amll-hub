package service

import (
	"fmt"
	"sort"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
)

// TimelineActor 时间线事件的操作用户
type TimelineActor struct {
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Avatar      string `json:"avatar"`
}

// TimelineEvent 详情页时间线事件：关键节点由现有业务数据合成，编辑等显式操作来自事件表
type TimelineEvent struct {
	Type        string         `json:"type"`
	At          time.Time      `json:"at"`
	Title       string         `json:"title"`
	Description string         `json:"description,omitempty"`
	Actor       *TimelineActor `json:"actor,omitempty"`
}

// sortTimeline 按时间正序排列，同一时刻保持生成顺序
func sortTimeline(events []TimelineEvent) []TimelineEvent {
	sort.SliceStable(events, func(i, j int) bool {
		return events[i].At.Before(events[j].At)
	})
	return events
}

// timelineActor 从用户名与 JSONB 用户信息构造时间线操作人
func timelineActor(name string, info model.JSONObject) *TimelineActor {
	if name == "" {
		return nil
	}
	return &TimelineActor{
		Username:    name,
		DisplayName: jsonString(info, "displayName", name),
		Avatar:      jsonString(info, "avatar", ""),
	}
}

// appendEditEvents 把事件表里的编辑记录追加到时间线
func appendEditEvents(
	events []TimelineEvent, activity []model.LyricActivityEvent, title string,
) []TimelineEvent {
	for _, event := range activity {
		if event.EventType != model.LyricEventEdited {
			continue
		}
		events = append(events, TimelineEvent{
			Type:  "edited",
			At:    event.CreatedAt,
			Title: title,
			Actor: timelineActor(event.ActorName, event.ActorInfo),
		})
	}
	return events
}

// buildRequestTimeline 用请愿、关联投稿与显式操作事件合成时间线
func buildRequestTimeline(
	req *model.LyricRequest,
	rows []repository.RequestTimelineRow,
	activity []model.LyricActivityEvent,
) []TimelineEvent {
	events := []TimelineEvent{{
		Type:        "created",
		At:          req.CreatedAt,
		Title:       "发起了歌词请愿",
		Description: fmt.Sprintf("%s - %s", req.SongName, req.Artist),
		Actor:       timelineActor(req.RequesterName, req.RequesterInfo),
	}}
	events = appendEditEvents(events, activity, "编辑了歌词请愿")
	for _, row := range rows {
		events = append(events, TimelineEvent{
			Type:  "linked",
			At:    row.LinkedAt,
			Title: fmt.Sprintf("投稿《%s》已关联", row.Title),
		})
		if row.ReviewedAt == nil {
			continue
		}
		typ, title := "", ""
		switch row.Status {
		case model.StatusApproved:
			typ, title = "approved", fmt.Sprintf("投稿《%s》审核通过", row.Title)
		case model.StatusRejected:
			typ, title = "rejected", fmt.Sprintf("投稿《%s》未通过", row.Title)
		case model.StatusNeedRevision:
			typ, title = "need_revision", fmt.Sprintf("投稿《%s》需要修改", row.Title)
		case model.StatusMissingAudio:
			typ, title = "need_revision", fmt.Sprintf("投稿《%s》缺少音源", row.Title)
		case model.StatusClosed:
			typ, title = "closed", fmt.Sprintf("投稿《%s》已关闭", row.Title)
		}
		if title != "" {
			events = append(events, TimelineEvent{Type: typ, At: *row.ReviewedAt, Title: title})
		}
	}
	if req.CompletedAt != nil {
		events = append(events, TimelineEvent{
			Type:  "completed",
			At:    *req.CompletedAt,
			Title: "请愿已完成",
		})
	}
	return sortTimeline(events)
}

// buildPlaceholderTimeline 用占位、关联投稿、关闭时间与显式操作事件合成时间线
func buildPlaceholderTimeline(
	ph *model.LyricPlaceholder,
	rows []repository.PlaceholderLinkDetail,
	activity []model.LyricActivityEvent,
) []TimelineEvent {
	events := []TimelineEvent{{
		Type:        "created",
		At:          ph.CreatedAt,
		Title:       "创建了歌词占位",
		Description: ph.Title,
		Actor:       timelineActor(ph.OwnerName, ph.OwnerInfo),
	}}
	events = appendEditEvents(events, activity, "编辑了歌词占位")
	for _, row := range rows {
		events = append(events, TimelineEvent{
			Type:        "linked",
			At:          row.LinkedAt,
			Title:       fmt.Sprintf("投稿了《%s》", row.SongName),
			Description: row.Artist,
			Actor:       timelineActor(row.Submitter, row.SubmitterInfo),
		})
		if row.ReviewedAt == nil {
			continue
		}
		typ, title := "", ""
		switch row.Status {
		case model.StatusApproved:
			typ, title = "approved", fmt.Sprintf("《%s》已完成", row.SongName)
		case model.StatusRejected:
			typ, title = "rejected", fmt.Sprintf("《%s》的投稿未通过", row.SongName)
		case model.StatusNeedRevision:
			typ, title = "need_revision", fmt.Sprintf("《%s》的投稿需要修改", row.SongName)
		case model.StatusMissingAudio:
			typ, title = "need_revision", fmt.Sprintf("《%s》的投稿缺少音源", row.SongName)
		case model.StatusClosed:
			typ, title = "closed", fmt.Sprintf("《%s》的投稿已关闭", row.SongName)
		}
		if title != "" {
			events = append(events, TimelineEvent{Type: typ, At: *row.ReviewedAt, Title: title})
		}
	}
	if ph.ClosedAt != nil {
		desc := "创建者手动关闭"
		if ph.CloseReason == model.PlaceholderCloseAuto {
			desc = "全部条目完成后自动关闭"
		}
		events = append(events, TimelineEvent{
			Type:        "closed",
			At:          *ph.ClosedAt,
			Title:       "占位已关闭",
			Description: desc,
		})
	}
	return sortTimeline(events)
}
