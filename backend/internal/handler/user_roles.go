package handler

import (
	"context"
	"strings"

	"github.com/amll-dev/amll-hub/backend/internal/middleware"
	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/gin-gonic/gin"
	logrus "github.com/sirupsen/logrus"
)

// userRolesMaxNames 单次批量查询的用户名上限
const userRolesMaxNames = 50

// UserRoleFlags 用户公开身份标识
type UserRoleFlags struct {
	IsAdmin    bool `json:"isAdmin"`
	IsReviewer bool `json:"isReviewer"`
}

// UserRolesHandler 批量查询用户身份（管理员 / 审核员），供全站身份徽章展示
type UserRolesHandler struct {
	reviewerCache *middleware.ReviewerCache
	adminCache    *middleware.AdminCache
}

// NewUserRolesHandler 创建 handler
func NewUserRolesHandler(rc *middleware.ReviewerCache, ac *middleware.AdminCache) *UserRolesHandler {
	return &UserRolesHandler{reviewerCache: rc, adminCache: ac}
}

// Get GET /api/v1/users/roles?names=a,b
func (h *UserRolesHandler) Get(c *gin.Context) {
	roles := make(map[string]UserRoleFlags)
	raw := strings.TrimSpace(c.Query("names"))
	if raw == "" {
		pkg.OK(c, gin.H{"roles": roles})
		return
	}

	names := make([]string, 0)
	seen := make(map[string]struct{})
	for _, part := range strings.Split(raw, ",") {
		name := strings.TrimSpace(part)
		if name == "" || len(name) > 100 {
			continue
		}
		if _, ok := seen[name]; ok {
			continue
		}
		seen[name] = struct{}{}
		names = append(names, name)
		if len(names) >= userRolesMaxNames {
			break
		}
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), defaultTimeout)
	defer cancel()

	for _, name := range names {
		flags := UserRoleFlags{}
		if h.adminCache != nil {
			ok, err := h.adminCache.IsAdmin(ctx, name)
			if err != nil {
				logrus.WithError(err).WithField("username", name).Warn("query admin role failed")
			} else {
				flags.IsAdmin = ok
			}
		}
		if h.reviewerCache != nil {
			ok, err := h.reviewerCache.IsReviewer(ctx, name)
			if err != nil {
				logrus.WithError(err).WithField("username", name).Warn("query reviewer role failed")
			} else {
				flags.IsReviewer = ok
			}
		}
		roles[name] = flags
	}
	pkg.OK(c, gin.H{"roles": roles})
}
