package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/mail"
	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
	logrus "github.com/sirupsen/logrus"
	"gorm.io/gorm"
)

// ErrPlaceholderLinkNotFound 占位关联不存在
var ErrPlaceholderLinkNotFound = errors.New("placeholder link not found")

// maxPlaceholderLinksPerSubmission 单个投稿最多绑定的占位条目数
const maxPlaceholderLinksPerSubmission = 20

// 占位绑定通知邮件主题前缀，与 mail 包模板保持一致
const placeholderMailSubjectPrefix = "【AMLL Hub】"

// SubmissionPlaceholderLink 投稿详情里展示的关联占位
type SubmissionPlaceholderLink struct {
	ItemID           int64     `json:"itemId"`
	PlaceholderID    int64     `json:"placeholderId"`
	PlaceholderTitle string    `json:"placeholderTitle"`
	SongName         string    `json:"songName"`
	Artist           string    `json:"artist"`
	Status           string    `json:"status"`
	LinkedAt         time.Time `json:"linkedAt"`
}

// PlaceholderLinkService 投稿 ↔ 歌词制作占位关联
type PlaceholderLinkService struct {
	links  *repository.PlaceholderLinkRepo
	phRepo *repository.LyricPlaceholderRepo
	subs   *repository.SubmissionRepo

	sender  *mail.Sender
	emails  *mail.Resolver
	siteURL string
}

// NewPlaceholderLinkService 创建 PlaceholderLinkService
func NewPlaceholderLinkService(
	links *repository.PlaceholderLinkRepo,
	phRepo *repository.LyricPlaceholderRepo,
	subs *repository.SubmissionRepo,
) *PlaceholderLinkService {
	return &PlaceholderLinkService{links: links, phRepo: phRepo, subs: subs}
}

// SetMailer 注入邮件发送能力
func (s *PlaceholderLinkService) SetMailer(sender *mail.Sender, emails *mail.Resolver, siteURL string) {
	s.sender = sender
	s.emails = emails
	s.siteURL = strings.TrimRight(siteURL, "/")
}

// normalizeMatchText 归一化匹配文本：去首尾空白、合并连续空白、转小写
func normalizeMatchText(v string) string {
	return strings.ToLower(strings.Join(strings.Fields(v), " "))
}

// matchName 只允许「相等」或「条目名包含投稿名」。
// 投稿名过短（<4 字符）时只允许相等，避免把标题改成「歌」「a」就能绑定任意条目。
// 保留正向包含是为了兼容「歌名 (Live)」这类占位条目带后缀的差异。
func matchName(entry, submitted string) bool {
	if entry == "" || submitted == "" {
		return false
	}
	if entry == submitted {
		return true
	}
	return len([]rune(submitted)) >= 4 && strings.Contains(entry, submitted)
}

// placeholderMatchesSubmission 校验条目与投稿的歌曲信息一致，避免伪造绑定让条目被错误完成
func placeholderMatchesSubmission(
	item *repository.PlaceholderItemWithPlaceholder, sub *model.Submission,
) bool {
	song := normalizeMatchText(item.SongName)
	artist := normalizeMatchText(item.Artist)

	titles := append([]string{sub.Title}, extractStrings(sub.Metadata, "title")...)
	titleOK := false
	for _, t := range titles {
		if matchName(song, normalizeMatchText(t)) {
			titleOK = true
			break
		}
	}
	if !titleOK {
		return false
	}

	artists := extractStrings(sub.Metadata, "artist")
	if len(artists) == 0 {
		return true
	}
	for _, a := range artists {
		if matchName(artist, normalizeMatchText(a)) {
			return true
		}
	}
	return false
}

// Bind 建立投稿与占位条目的关联，并对「别人的占位」异步发送邮件通知创建者。
// 仅投稿者本人可操作；条目必须存在、所属占位仍开放，且与投稿的歌曲信息匹配。
func (s *PlaceholderLinkService) Bind(
	ctx context.Context, submissionID int64, itemIDs []int64, actor string,
) (int, error) {
	if submissionID <= 0 || len(itemIDs) == 0 {
		return 0, nil
	}
	sub, err := s.subs.GetByID(ctx, submissionID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return 0, ErrSubmissionNotFound
		}
		return 0, fmt.Errorf("查询投稿失败: %w", err)
	}
	if sub.Submitter != actor {
		return 0, ErrForbidden
	}

	seen := make(map[int64]bool, len(itemIDs))
	unique := make([]int64, 0, len(itemIDs))
	for _, id := range itemIDs {
		if id <= 0 || seen[id] {
			continue
		}
		seen[id] = true
		unique = append(unique, id)
	}
	if len(unique) == 0 {
		return 0, nil
	}

	rows, err := s.phRepo.ListItemsByIDs(ctx, unique)
	if err != nil {
		return 0, fmt.Errorf("查询占位条目失败: %w", err)
	}
	byID := make(map[int64]repository.PlaceholderItemWithPlaceholder, len(rows))
	for _, row := range rows {
		byID[row.ID] = row
	}

	valid := make([]repository.PlaceholderItemWithPlaceholder, 0, len(unique))
	for _, id := range unique {
		item, ok := byID[id]
		if !ok {
			continue
		}
		// 已关闭的占位不再接受新绑定
		if item.PlaceholderStatus != model.LyricPlaceholderOpen {
			continue
		}
		if !placeholderMatchesSubmission(&item, sub) {
			continue
		}
		valid = append(valid, item)
	}
	if len(valid) == 0 {
		return 0, nil
	}

	existing, err := s.links.ExistingPlaceholderIDs(ctx, submissionID)
	if err != nil {
		return 0, fmt.Errorf("查询已有占位关联失败: %w", err)
	}
	inserted, skipped, err := s.links.BindMany(
		ctx, submissionID, valid, actor, maxPlaceholderLinksPerSubmission,
	)
	if err != nil {
		return 0, fmt.Errorf("关联占位失败: %w", err)
	}
	if skipped > 0 {
		logrus.WithFields(logrus.Fields{
			"submission_id": submissionID,
			"skipped":       skipped,
			"limit":         maxPlaceholderLinksPerSubmission,
		}).Warn("placeholder links truncated by per-submission limit")
	}

	if len(inserted) > 0 {
		// 同一投稿首次绑定某个占位时通知一次，避免同一首歌绑多个条目重复发信
		notify := make([]model.PlaceholderLink, 0, len(inserted))
		for _, link := range inserted {
			if !existing[link.PlaceholderID] {
				notify = append(notify, link)
			}
		}
		if len(notify) > 0 {
			s.sendBindEmailsAsync(ctx, sub, notify, byID)
		}
	}
	return skipped, nil
}

// Unbind 解除关联；投稿者本人或审核员/管理员可操作
func (s *PlaceholderLinkService) Unbind(
	ctx context.Context, submissionID, itemID int64, actor string, canManage bool,
) error {
	sub, err := s.subs.GetByID(ctx, submissionID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrSubmissionNotFound
		}
		return err
	}
	if !canManage && sub.Submitter != actor {
		return ErrForbidden
	}

	placeholderID, ok, err := s.links.Delete(ctx, submissionID, itemID)
	if err != nil {
		return fmt.Errorf("解除关联失败: %w", err)
	}
	if !ok {
		return ErrPlaceholderLinkNotFound
	}

	// 解除的若是已通过投稿的关联，对应条目会重新变为未完成，必要时自动重开占位
	if sub.Status == model.StatusApproved {
		if err := syncPlaceholderStatus(ctx, s.phRepo, placeholderID); err != nil {
			logrus.WithError(err).Warn("sync placeholder after unbind failed")
		}
	}
	return nil
}

// ListBySubmission 投稿详情展示用；可见范围 = 投稿者本人 + 审核员/管理员
func (s *PlaceholderLinkService) ListBySubmission(
	ctx context.Context, submissionID int64, viewer string, canManage bool,
) ([]SubmissionPlaceholderLink, error) {
	sub, err := s.subs.GetByID(ctx, submissionID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrSubmissionNotFound
		}
		return nil, err
	}
	if !canViewSubmission(sub, viewer, canManage) {
		return nil, ErrSubmissionNotFound
	}

	rows, err := s.links.ListDetailBySubmission(ctx, submissionID)
	if err != nil {
		return nil, fmt.Errorf("查询关联占位失败: %w", err)
	}
	out := make([]SubmissionPlaceholderLink, 0, len(rows))
	for _, row := range rows {
		out = append(out, SubmissionPlaceholderLink{
			ItemID:           row.ItemID,
			PlaceholderID:    row.PlaceholderID,
			PlaceholderTitle: row.PlaceholderTitle,
			SongName:         row.SongName,
			Artist:           row.Artist,
			Status:           row.PlaceholderStatus,
			LinkedAt:         row.LinkedAt,
		})
	}
	return out, nil
}

// SyncBySubmission 按投稿当前审核状态同步其关联占位的完成情况
func (s *PlaceholderLinkService) SyncBySubmission(ctx context.Context, submissionID int64) error {
	ids, err := s.links.AffectedPlaceholderIDs(ctx, submissionID)
	if err != nil {
		return fmt.Errorf("查询投稿关联占位失败: %w", err)
	}
	for _, id := range ids {
		if err := syncPlaceholderStatus(ctx, s.phRepo, id); err != nil {
			return err
		}
	}
	return nil
}

// ===== 邮件 =====

func (s *PlaceholderLinkService) mailReady() bool {
	return s != nil && s.sender != nil && s.sender.Enabled() && s.emails != nil
}

// sendBindEmailsAsync 投稿绑定到「别人的占位」时，通知占位创建者
func (s *PlaceholderLinkService) sendBindEmailsAsync(
	ctx context.Context,
	sub *model.Submission,
	links []model.PlaceholderLink,
	items map[int64]repository.PlaceholderItemWithPlaceholder,
) {
	if !s.mailReady() {
		return
	}

	type notifyGroup struct {
		placeholderID int64
		title         string
		owner         string
		ownerInfo     model.JSONObject
		items         []repository.PlaceholderItemWithPlaceholder
	}
	groups := make(map[int64]*notifyGroup)
	for _, link := range links {
		item, ok := items[link.PlaceholderItemID]
		if !ok {
			continue
		}
		g, ok := groups[link.PlaceholderID]
		if !ok {
			g = &notifyGroup{
				placeholderID: link.PlaceholderID,
				title:         item.PlaceholderTitle,
				owner:         item.OwnerName,
				ownerInfo:     item.OwnerInfo,
			}
			groups[link.PlaceholderID] = g
		}
		g.items = append(g.items, item)
	}
	if len(groups) == 0 {
		return
	}

	songArtist := ""
	if artists := extractStrings(sub.Metadata, "artist"); len(artists) > 0 {
		songArtist = strings.TrimSpace(artists[0])
	}
	songLine := strings.TrimSpace(sub.Title)
	if songArtist != "" {
		songLine = strings.TrimSpace(songLine + " - " + songArtist)
	}

	pkg.GoSafe("placeholder-bind-mail", func() {
		mailCtx := context.WithoutCancel(ctx)
		for _, g := range groups {
			// 自己绑定自己创建的占位不发信
			if g.owner == "" || g.owner == sub.Submitter {
				continue
			}
			displayName := jsonString(g.ownerInfo, "displayName", g.owner)
			lead := fmt.Sprintf("投稿《%s》已绑定到你创建的歌词占位《%s》。", songLine, g.title)
			if len(g.items) > 1 {
				lead = fmt.Sprintf("投稿《%s》中的 %d 个条目已绑定到你创建的歌词占位《%s》。",
					songLine, len(g.items), g.title)
			}

			perCtx, cancel := context.WithTimeout(mailCtx, s.sender.Timeout()+10*time.Second)
			email, err := s.emails.Resolve(perCtx, g.owner)
			if err != nil || email == "" {
				cancel()
				continue
			}
			subject, html, text, err := s.sender.RenderPetition(mail.PetitionParams{
				Kind:        "linked",
				DisplayName: displayName,
				Username:    g.owner,
				SongName:    g.title,
				Artist:      songLine,
				SongLabel:   "歌词占位",
				Category:    "歌词占位",
				Label:       "有新绑定",
				Headline:    "有人绑定了你的歌词占位",
				Lead:        lead,
				Tip:         "审核通过后对应条目会自动完成；全部条目都有通过审核的投稿后，占位会自动关闭。",
				Preheader:   "你的歌词占位有新的投稿绑定。",
				Subject:     fmt.Sprintf("%s你创建的歌词占位《%s》有新投稿绑定", placeholderMailSubjectPrefix, g.title),
				ButtonText:  "查看占位",
				DetailURL:   fmt.Sprintf("%s/creator/placeholders/%d", s.siteURL, g.placeholderID),
				SiteURL:     s.siteURL,
			})
			if err != nil {
				cancel()
				logrus.WithError(err).Warn("render placeholder mail failed")
				continue
			}
			if err := s.sender.Send(perCtx, email, subject, html, text); err != nil {
				logrus.WithError(err).WithField("username", g.owner).Warn("send placeholder mail failed")
			}
			cancel()
		}
	})
}
