package handler

import (
	"context"
	"errors"
	"net/http"
	"strconv"

	"github.com/amll-dev/amll-hub/backend/internal/middleware"
	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/service"
	"github.com/gin-gonic/gin"
	logrus "github.com/sirupsen/logrus"
)

// SubmissionHandler 投稿 handler
type SubmissionHandler struct {
	svc           *service.SubmissionService
	reviewerCache *middleware.ReviewerCache
	petitions     *service.PetitionLinkService
	placeholders  *service.PlaceholderLinkService
}

// NewSubmissionHandler 创建 handler
func NewSubmissionHandler(
	svc *service.SubmissionService,
	rc *middleware.ReviewerCache,
	petitions *service.PetitionLinkService,
	placeholders *service.PlaceholderLinkService,
) *SubmissionHandler {
	return &SubmissionHandler{
		svc:           svc,
		reviewerCache: rc,
		petitions:     petitions,
		placeholders:  placeholders,
	}
}

// Create POST /api/v1/submissions
func (h *SubmissionHandler) Create(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		pkg.Unauthorized(c)
		return
	}

	var req service.CreateSubmissionInput
	if err := c.ShouldBindJSON(&req); err != nil {
		pkg.BadRequest(c, "参数错误")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), longTimeout)
	defer cancel()

	id, err := h.svc.Create(ctx, user, &req)
	if err != nil {
		writeSubmissionErr(c, err)
		return
	}
	// 关联歌词请愿
	petitionLinkFailed := false
	// ignoredPetitions 超出单投稿关联上限、被忽略的请愿数；前端未对接时也不影响其它字段
	ignoredPetitions := 0
	if len(req.PetitionIDs) > 0 && req.Status != "draft" && h.petitions != nil {
		ignored, err := h.petitions.Bind(ctx, id, req.PetitionIDs, user.Name)
		if err != nil {
			logrus.WithError(err).WithField("submission_id", id).Error("bind petitions failed")
			petitionLinkFailed = true
		} else {
			ignoredPetitions = ignored
		}
	}
	resp := gin.H{"id": id}
	if petitionLinkFailed {
		resp["petitionLinkFailed"] = true
	}
	if ignoredPetitions > 0 {
		// 明确回传「超出部分已忽略」，避免用户以为全部关联成功
		resp["ignored"] = ignoredPetitions
	}
	// 关联歌词制作占位条目（仅绑定与投稿歌曲信息匹配的开放占位条目）
	placeholderLinkFailed := false
	if len(req.PlaceholderItemIDs) > 0 && req.Status != "draft" && h.placeholders != nil {
		if _, err := h.placeholders.Bind(ctx, id, req.PlaceholderItemIDs, user.Name); err != nil {
			logrus.WithError(err).WithField("submission_id", id).Error("bind placeholders failed")
			placeholderLinkFailed = true
		}
	}
	if placeholderLinkFailed {
		resp["placeholderLinkFailed"] = true
	}
	pkg.OK(c, resp)
}

// List GET /api/v1/submissions
func (h *SubmissionHandler) List(c *gin.Context) {
	user := currentUser(c)

	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	limit := pkg.Clamp(pkg.ParseInt(c.Query("limit"), 50), 1, 200)
	q := service.SubmissionListQuery{
		Mode:     c.DefaultQuery("mode", "creator"),
		Status:   c.DefaultQuery("status", "all"),
		Language: c.Query("language"),
		Search:   c.Query("search"),
		Page:     page,
		Limit:    limit,
	}
	// 只接受已定义的模式，未知值按 creator 处理
	switch q.Mode {
	case "square", "review", "reviewer", "creator":
	default:
		q.Mode = "creator"
	}

	// 投稿广场公开浏览，其余模式需要登录
	if user == nil && q.Mode != "square" {
		pkg.Unauthorized(c)
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	// reviewer 模式查询全部投稿
	if q.Mode == "reviewer" {
		ok, err := h.reviewerCache.IsReviewer(ctx, user.Name)
		if err != nil {
			logrus.WithError(err).Error("query reviewer list failed")
			pkg.InternalError(c, "查询审核员名单失败")
			return
		}
		if !ok {
			pkg.Fail(c, http.StatusForbidden, http.StatusForbidden, "需要审核员权限")
			return
		}
	}

	result, err := h.svc.List(ctx, user, q)
	if err != nil {
		logrus.WithError(err).Error("list submissions failed")
		pkg.InternalError(c, "查询列表失败")
		return
	}
	pkg.OK(c, gin.H{
		"total": result.Total,
		"items": result.Items,
	})
}

// GetDetail GET /api/v1/submissions/:id
func (h *SubmissionHandler) GetDetail(c *gin.Context) {
	viewer := middleware.GetUserName(c)

	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		pkg.BadRequest(c, "无效的 id")
		return
	}

	isReviewer := false
	if h.reviewerCache != nil && viewer != "" {
		isReviewer, _ = h.reviewerCache.IsReviewer(c.Request.Context(), viewer)
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	detail, err := h.svc.GetDetail(ctx, viewer, id, isReviewer)
	if err != nil {
		writeSubmissionErr(c, err)
		return
	}
	pkg.OK(c, detail)
}

// Stats GET /api/v1/submissions/stats
func (h *SubmissionHandler) Stats(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		pkg.Unauthorized(c)
		return
	}

	mode := c.DefaultQuery("mode", "creator")
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	// reviewer 模式查询全局统计
	if mode == "reviewer" {
		ok, err := h.reviewerCache.IsReviewer(ctx, user.Name)
		if err != nil {
			logrus.WithError(err).Error("query reviewer list failed")
			pkg.InternalError(c, "查询审核员名单失败")
			return
		}
		if !ok {
			pkg.Fail(c, http.StatusForbidden, http.StatusForbidden, "需要审核员权限")
			return
		}
	}

	stats, err := h.svc.Stats(ctx, user, mode)
	if err != nil {
		logrus.WithError(err).Error("get submission stats failed")
		pkg.InternalError(c, "查询统计失败")
		return
	}
	pkg.OK(c, stats)
}

// statsDays 读取 days 查询参数，缺省与非法值都退回 fallback
func statsDays(c *gin.Context, fallback int) int {
	raw := c.Query("days")
	if raw == "" {
		return fallback
	}
	days, err := strconv.Atoi(raw)
	if err != nil || days <= 0 {
		return fallback
	}
	return days
}

// StatsTrend GET /api/v1/submissions/stats/trend?days=30&mode=creator
func (h *SubmissionHandler) StatsTrend(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		pkg.Unauthorized(c)
		return
	}

	mode := c.DefaultQuery("mode", "creator")
	if mode != "creator" && mode != "reviewer" {
		pkg.BadRequest(c, "无效的 mode")
		return
	}
	// reviewer 模式会读到全团队审核数据，必须校验审核员身份
	if mode == "reviewer" {
		ok, err := h.reviewerCache.IsReviewer(c.Request.Context(), user.Name)
		if err != nil {
			logrus.WithError(err).Error("query reviewer list failed")
			pkg.InternalError(c, "查询审核员名单失败")
			return
		}
		if !ok {
			pkg.Fail(c, http.StatusForbidden, http.StatusForbidden, "需要审核员权限")
			return
		}
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	trend, err := h.svc.Trend(ctx, user, mode, statsDays(c, 30))
	if err != nil {
		logrus.WithError(err).Error("get submission trend failed")
		pkg.InternalError(c, "查询趋势失败")
		return
	}
	pkg.OK(c, trend)
}

// StatsReviewers GET /api/v1/submissions/stats/reviewers?days=1&limit=5
func (h *SubmissionHandler) StatsReviewers(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		pkg.Unauthorized(c)
		return
	}
	limit := 5
	if raw := c.Query("limit"); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v > 0 && v <= 20 {
			limit = v
		}
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	rank, err := h.svc.ReviewerRank(ctx, user.Name, statsDays(c, 1), limit)
	if err != nil {
		logrus.WithError(err).Error("get reviewer rank failed")
		pkg.InternalError(c, "查询处理榜失败")
		return
	}
	pkg.OK(c, rank)
}

// StatsQuality GET /api/v1/submissions/stats/quality?days=30&mode=creator
func (h *SubmissionHandler) StatsQuality(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		pkg.Unauthorized(c)
		return
	}

	mode := c.DefaultQuery("mode", "creator")
	if mode != "creator" && mode != "reviewer" {
		pkg.BadRequest(c, "无效的 mode")
		return
	}
	// reviewer 模式会读到全团队审核质量数据，必须校验审核员身份
	if mode == "reviewer" {
		ok, err := h.reviewerCache.IsReviewer(c.Request.Context(), user.Name)
		if err != nil {
			logrus.WithError(err).Error("query reviewer list failed")
			pkg.InternalError(c, "查询审核员名单失败")
			return
		}
		if !ok {
			pkg.Fail(c, http.StatusForbidden, http.StatusForbidden, "需要审核员权限")
			return
		}
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	quality, err := h.svc.Quality(ctx, user, mode, statsDays(c, 30))
	if err != nil {
		logrus.WithError(err).Error("get submission quality failed")
		pkg.InternalError(c, "查询质量指标失败")
		return
	}
	pkg.OK(c, quality)
}

// UpdateFile PUT /api/v1/submissions/:id/file
func (h *SubmissionHandler) UpdateFile(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		pkg.Unauthorized(c)
		return
	}

	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		pkg.BadRequest(c, "无效的 id")
		return
	}

	var req struct {
		FileName string                         `json:"fileName" binding:"required"`
		TempKey  string                         `json:"tempKey"`
		Metadata *service.CreateSubmissionInput `json:"metadata,omitempty"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		pkg.BadRequest(c, "参数错误")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), longTimeout)
	defer cancel()

	if err := h.svc.UpdateFile(ctx, user, id, req.FileName, req.TempKey, req.Metadata); err != nil {
		writeSubmissionErr(c, err)
		return
	}
	pkg.OKWithMsg(c, nil, "文件已更新")
}

// SaveContent PUT /api/v1/submissions/:id/content
// 投稿者在编辑器中修改歌词后直接保存，无需先上传文件
func (h *SubmissionHandler) SaveContent(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		pkg.Unauthorized(c)
		return
	}

	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		pkg.BadRequest(c, "无效的 id")
		return
	}

	var req service.SaveSubmitterContentInput
	if err := c.ShouldBindJSON(&req); err != nil {
		pkg.BadRequest(c, "参数错误")
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), longTimeout)
	defer cancel()

	if err := h.svc.SaveSubmitterContent(ctx, user, id, &req); err != nil {
		writeSubmissionErr(c, err)
		return
	}
	pkg.OKWithMsg(c, nil, "歌词已提交修改")
}

// Close POST /api/v1/submissions/:id/close
func (h *SubmissionHandler) Close(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		pkg.Unauthorized(c)
		return
	}

	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		pkg.BadRequest(c, "无效的 id")
		return
	}

	// 检查是否审核员
	isReviewer := false
	if h.reviewerCache != nil {
		isReviewer, _ = h.reviewerCache.IsReviewer(c.Request.Context(), user.Name)
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), longTimeout)
	defer cancel()

	if err := h.svc.Close(ctx, user, id, isReviewer); err != nil {
		writeSubmissionErr(c, err)
		return
	}
	pkg.OKWithMsg(c, nil, "已关闭")
}

// GetTtml GET /api/v1/submissions/:id/ttml
// 返回投稿的 TTML 文件纯文本内容
func (h *SubmissionHandler) GetTtml(c *gin.Context) {
	viewer := middleware.GetUserName(c)

	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		pkg.BadRequest(c, "无效的 id")
		return
	}

	// 检查是否审核员
	isReviewer := false
	if h.reviewerCache != nil && viewer != "" {
		isReviewer, _ = h.reviewerCache.IsReviewer(c.Request.Context(), viewer)
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	content, err := h.svc.GetTtmlContent(ctx, viewer, id, isReviewer)
	if err != nil {
		writeSubmissionErr(c, err)
		return
	}

	c.Data(http.StatusOK, "text/plain; charset=utf-8", []byte(content))
}

// ListVersions GET /api/v1/submissions/:id/versions
// 返回投稿的歌词文件版本列表
func (h *SubmissionHandler) ListVersions(c *gin.Context) {
	viewer := middleware.GetUserName(c)

	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		pkg.BadRequest(c, "无效的 id")
		return
	}

	isReviewer := false
	if h.reviewerCache != nil && viewer != "" {
		isReviewer, _ = h.reviewerCache.IsReviewer(c.Request.Context(), viewer)
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	result, err := h.svc.ListVersions(ctx, viewer, id, isReviewer)
	if err != nil {
		writeSubmissionErr(c, err)
		return
	}
	pkg.OK(c, result)
}

// SetCurrentVersion PUT /api/v1/submissions/:id/versions/current
// 切换投稿当前选中的歌词版本
func (h *SubmissionHandler) SetCurrentVersion(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		pkg.Unauthorized(c)
		return
	}

	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		pkg.BadRequest(c, "无效的 id")
		return
	}

	var req struct {
		VersionID int64 `json:"versionId" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		pkg.BadRequest(c, "参数错误")
		return
	}

	isReviewer := false
	if h.reviewerCache != nil {
		isReviewer, _ = h.reviewerCache.IsReviewer(c.Request.Context(), user.Name)
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	if err := h.svc.SetCurrentVersion(ctx, user, id, req.VersionID, isReviewer); err != nil {
		writeSubmissionErr(c, err)
		return
	}
	pkg.OKWithMsg(c, nil, "已切换歌词版本")
}

// GetVersionTtml GET /api/v1/submissions/:id/versions/:versionId/ttml
// 返回指定版本的 TTML 纯文本内容
func (h *SubmissionHandler) GetVersionTtml(c *gin.Context) {
	viewer := middleware.GetUserName(c)

	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		pkg.BadRequest(c, "无效的 id")
		return
	}
	versionID, err := strconv.ParseInt(c.Param("versionId"), 10, 64)
	if err != nil || versionID <= 0 {
		pkg.BadRequest(c, "无效的版本 id")
		return
	}

	isReviewer := false
	if h.reviewerCache != nil && viewer != "" {
		isReviewer, _ = h.reviewerCache.IsReviewer(c.Request.Context(), viewer)
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	content, err := h.svc.GetVersionContent(ctx, viewer, id, versionID, isReviewer)
	if err != nil {
		writeSubmissionErr(c, err)
		return
	}

	c.Data(http.StatusOK, "text/plain; charset=utf-8", []byte(content))
}

// currentUser 从 gin.Context 提取登录用户信息
func currentUser(c *gin.Context) *service.SubmissionUser {
	nameStr := middleware.GetUserName(c)
	if nameStr == "" {
		return nil
	}
	return &service.SubmissionUser{
		Name:        nameStr,
		DisplayName: middleware.GetUserDisplayName(c),
		Avatar:      middleware.GetUserAvatar(c),
	}
}

// writeSubmissionErr 统一处理投稿服务错误
func writeSubmissionErr(c *gin.Context, err error) {
	var validationErr *service.ValidationError
	if errors.As(err, &validationErr) {
		pkg.BadRequest(c, validationErr.Message)
		return
	}
	switch {
	case errors.Is(err, service.ErrSubmissionNotFound):
		pkg.NotFound(c, "投稿不存在")
	case errors.Is(err, service.ErrMissingFile):
		pkg.BadRequest(c, "缺少文件")
	case errors.Is(err, service.ErrFileNotFound):
		pkg.Fail(c, http.StatusNotFound, http.StatusNotFound, "文件未上传或已过期")
	case errors.Is(err, service.ErrInvalidStatus):
		pkg.Fail(c, http.StatusConflict, http.StatusConflict, "投稿当前状态不允许此操作")
	case errors.Is(err, service.ErrForbidden):
		pkg.Fail(c, http.StatusForbidden, http.StatusForbidden, "无权操作该投稿")
	case errors.Is(err, service.ErrMissingUnrearrangedReason):
		pkg.BadRequest(c, "勾选未重排歌词时必须填写原因")
	case errors.Is(err, service.ErrMissingRevisionTarget):
		pkg.BadRequest(c, "修正已有歌词时必须选择要修正的原歌词")
	case errors.Is(err, service.ErrTooManyAudios):
		pkg.BadRequest(c, "每个投稿最多上传 5 个音频附件")
	case errors.As(err, new(*service.TTMLValidationError)):
		pkg.BadRequest(c, err.Error())
	case errors.Is(err, service.ErrInvalidTTMLFileName):
		pkg.BadRequest(c, "TTML 文件名不符合 {毫秒时间戳}-{GitHub数字ID}-{8位字母数字}.ttml")
	case errors.Is(err, service.ErrInvalidInput):
		pkg.BadRequest(c, "请求参数非法")
	case errors.Is(err, service.ErrUpstreamUnavailable):
		writeUpstreamErr(c, err, "上游服务暂不可用")
	default:
		logrus.WithError(err).Error("submission service unknown error")
		pkg.InternalError(c, "内部错误")
	}
}
