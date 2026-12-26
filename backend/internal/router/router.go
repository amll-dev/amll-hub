package router

import (
	"os"
	"strings"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/handler"
	"github.com/amll-dev/amll-hub/backend/internal/infrastructure"
	"github.com/amll-dev/amll-hub/backend/internal/middleware"
	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/service"
	"github.com/gin-contrib/cors"
	"github.com/gin-contrib/gzip"
	"github.com/gin-gonic/gin"
	"github.com/redis/go-redis/v9"
	logrus "github.com/sirupsen/logrus"
)

// RouterDeps 路由构建依赖（各 handler、审核员缓存与 JWT 密钥）
type RouterDeps struct {
	Sync         *handler.SyncHandler
	Lyrics       *handler.LyricsHandler
	Search       *handler.SearchHandler
	Batch        *handler.BatchHandler
	Stats        *handler.StatsHandler
	Index        *handler.IndexHandler
	NotFound     *handler.NotFoundHandler
	OnlineSearch *handler.OnlineSearchHandler
	// AMLLAPI AMLL TTML API 兼容接口（/v1/lyrics/*、/v1/lrclib/*）
	AMLLAPI      *handler.AMLLAPIHandler
	CloudMusic   *handler.CloudMusicHandler
	QMMusic      *handler.QMMusicHandler
	Auth         *handler.AuthHandler
	AuthGithub   *handler.AuthGithubHandler
	Migration    *handler.MigrationHandler
	Submission   *handler.SubmissionHandler
	Review       *handler.ReviewHandler
	Revision     *handler.RevisionHandler
	Comment      *handler.CommentHandler
	Upload       *handler.UploadHandler
	SearchIP     *handler.SearchIPHandler
	DailyRec     *handler.DailyRecommendationHandler
	LyricRequest *handler.LyricRequestHandler
	PetitionLink *handler.PetitionLinkHandler
	// Placeholder 歌词制作占位；PlaceholderLink 投稿与占位的关联
	Placeholder     *handler.LyricPlaceholderHandler
	PlaceholderLink *handler.PlaceholderLinkHandler
	WS              *handler.WSHandler
	Validate        *handler.ValidateHandler
	LatestSong      *handler.LatestSongHandler
	Admin           *handler.AdminHandler
	Notification    *handler.NotificationHandler
	Announcement    *handler.AnnouncementHandler
	UserActivity    *handler.UserActivityHandler
	UserProfile     *handler.UserProfileHandler
	UserHighlight   *handler.UserHighlightHandler
	UserPreference  *handler.UserPreferenceHandler
	UserSearch      *handler.UserSearchHandler
	UserRoles       *handler.UserRolesHandler
	PluginStore     *handler.PluginStoreHandler
	PluginReview    *handler.PluginReviewHandler
	PluginAdmin     *handler.PluginAdminHandler
	Document        *handler.DocumentHandler
	Recruitment     *handler.ReviewerRecruitmentHandler
	// SEO 服务端 meta 注入 / sitemap / robots（为 nil 时不接管页面路由）
	SEO         *handler.SEOHandler
	APIStats    *handler.APIStatsHandler
	APIStatsSvc *service.APIStatsService
	// LyricPlay 歌词播放量与排行榜（公开接口）
	LyricPlay *handler.LyricPlayHandler
	// MusicAccount 音源账号管理
	MusicAccount *handler.MusicAccountHandler
	// PluginAuth 外部插件设备码授权
	PluginAuth *handler.PluginAuthHandler

	ReviewerCache *middleware.ReviewerCache
	AdminCache    *middleware.AdminCache
	// LoginRisk 登录安全提醒（未启用时为 nil），/health 据此展示异地提醒是否可用
	LoginRisk    *service.LoginRiskService
	JWTSecret    string
	ServiceToken string
	// Redis 用于全站限流（为 nil 时跳过限流）
	Redis *redis.Client
}

// New 构建并返回 Gin 引擎
func New(deps RouterDeps) *gin.Engine {
	syncH := deps.Sync
	lyricsH := deps.Lyrics
	searchH := deps.Search
	batchH := deps.Batch
	statsH := deps.Stats
	indexH := deps.Index
	nfH := deps.NotFound
	onlineSearchH := deps.OnlineSearch
	amllAPIH := deps.AMLLAPI
	cloudMusicH := deps.CloudMusic
	qmMusicH := deps.QMMusic
	authH := deps.Auth
	authGithubH := deps.AuthGithub
	migrationH := deps.Migration
	submissionH := deps.Submission
	reviewH := deps.Review
	revisionH := deps.Revision
	commentH := deps.Comment
	uploadH := deps.Upload
	searchIpH := deps.SearchIP
	dailyRecH := deps.DailyRec
	lyricRequestH := deps.LyricRequest
	petitionLinkH := deps.PetitionLink
	placeholderH := deps.Placeholder
	placeholderLinkH := deps.PlaceholderLink
	wsH := deps.WS
	validateH := deps.Validate
	latestSongH := deps.LatestSong
	adminH := deps.Admin
	musicAccountH := deps.MusicAccount
	notifH := deps.Notification
	announcementH := deps.Announcement
	userActivityH := deps.UserActivity
	userProfileH := deps.UserProfile
	userHighlightH := deps.UserHighlight
	userPreferenceH := deps.UserPreference
	userSearchH := deps.UserSearch
	userRolesH := deps.UserRoles
	pluginStoreH := deps.PluginStore
	pluginReviewH := deps.PluginReview
	pluginAdminH := deps.PluginAdmin
	docH := deps.Document
	recruitmentH := deps.Recruitment
	apiStatsH := deps.APIStats
	apiStatsMW := middleware.APIStats(deps.APIStatsSvc)
	lyricPlayH := deps.LyricPlay
	pluginAuthH := deps.PluginAuth
	optionalAuth := middleware.OptionalAuth(deps.JWTSecret, deps.Redis)
	reviewerCache := deps.ReviewerCache
	adminCache := deps.AdminCache
	jwtSecret := deps.JWTSecret
	serviceToken := deps.ServiceToken
	if serviceToken == "" {
		logrus.Warn("SERVICE_TOKEN 未配置：worker 无法调用需要鉴权的媒体接口")
	}

	gin.SetMode(gin.ReleaseMode)
	r := gin.New()

	// 受信代理配置
	if tp := os.Getenv("TRUSTED_PROXIES"); tp != "" {
		proxies := strings.Split(tp, ",")
		for i := range proxies {
			proxies[i] = strings.TrimSpace(proxies[i])
		}
		if err := r.SetTrustedProxies(proxies); err != nil {
			logrus.Warnf("set trusted proxies failed: %v", err)
		}
	} else {
		_ = r.SetTrustedProxies(nil)
	}

	r.Use(middleware.RequestID())
	r.Use(middleware.Logger())
	r.Use(middleware.Recovery())
	corsConfig := cors.Config{
		AllowMethods: []string{"GET", "POST", "PUT", "DELETE", "OPTIONS"},
		AllowHeaders: []string{
			"Authorization", "Content-Type", "X-Request-ID",
			// 设备识别：ID 用于风险判定，其余是 Client Hints，用于把 UA 还原成型号
			"X-Device-ID", "X-Device-Model", "X-Device-Platform",
			"X-Device-Platform-Version", "X-Device-Form",
		},
		ExposeHeaders:    []string{"Content-Length", "ETag", "X-Request-ID"},
		AllowCredentials: false,
	}
	if rawOrigins := strings.TrimSpace(os.Getenv("CORS_ALLOWED_ORIGINS")); rawOrigins != "" {
		for _, origin := range strings.Split(rawOrigins, ",") {
			// 浏览器 Origin 不带结尾斜杠，配置里多写一个 / 会导致永远匹配不上
			if origin = strings.TrimRight(strings.TrimSpace(origin), "/"); origin != "" {
				corsConfig.AllowOrigins = append(corsConfig.AllowOrigins, origin)
			}
		}
	}
	// 公开只读 API 的跨域策略：
	// - /v1/*：AMLL TTML 兼容接口，任意来源可读（与官方 api.amll.dev 一致）
	// - 文档中标注公开的 /api/v1/* 只读接口：任意来源可读（方法/路径白名单见 cors_policy.go）
	// - 其余 /api/*：继续使用 CORS_ALLOWED_ORIGINS 白名单（认证、写接口、管理接口）
	publicExposeHeaders := []string{
		"Content-Length", "Content-Type", "ETag", "X-Request-ID",
		"Content-Disposition", "Accept-Ranges", "Content-Range", "Cache-Control", "Retry-After",
	}
	amllCORSConfig := cors.Config{
		AllowAllOrigins:  true,
		AllowMethods:     []string{"GET", "HEAD", "OPTIONS"},
		AllowHeaders:     []string{"*"},
		ExposeHeaders:    publicExposeHeaders,
		AllowCredentials: false,
		MaxAge:           12 * time.Hour,
	}
	publicHubCORSConfig := cors.Config{
		AllowAllOrigins: true,
		AllowMethods:    []string{"GET", "HEAD", "POST", "OPTIONS"},
		AllowHeaders: []string{
			"Accept", "Authorization", "Content-Type", "Origin",
			"Range", "X-Request-ID",
			// 前端所有请求都会带设备识别头（含公开只读接口），预检必须放行
			"X-Device-ID", "X-Device-Model", "X-Device-Platform",
			"X-Device-Platform-Version", "X-Device-Form",
		},
		ExposeHeaders:    publicExposeHeaders,
		AllowCredentials: false,
		MaxAge:           12 * time.Hour,
	}
	if len(corsConfig.AllowOrigins) == 0 {
		corsConfig.AllowAllOrigins = true
	}
	siteCORS := cors.New(corsConfig)
	amllCORS := cors.New(amllCORSConfig)
	publicHubCORS := cors.New(publicHubCORSConfig)
	r.Use(func(c *gin.Context) {
		path := c.Request.URL.Path
		if path == "/v1" || strings.HasPrefix(path, "/v1/") {
			amllCORS(c)
			return
		}
		if isPublicHubCORSRequest(c) {
			publicHubCORS(c)
			return
		}
		siteCORS(c)
	})

	// 全站限流：按 IP + 路径前缀分桶，配额见 middleware.DefaultRateLimitRules。
	// RATE_LIMIT_ENABLED=false 可热重启关掉，不用回滚镜像。
	if middleware.RateLimitEnabled() {
		if os.Getenv("TRUSTED_PROXIES") == "" {
			// 部署在 nginx / 网关后面却没配代理时，ClientIP 会全部变成代理的地址，
			// 全站共用一个限流桶 —— 表现为「所有人一起被限流」，很难排查
			logrus.Warn("限流已启用但 TRUSTED_PROXIES 为空：按直连地址取 IP。若部署在反向代理后面，请配置 TRUSTED_PROXIES")
		}
		r.Use(middleware.RateLimit(deps.Redis, middleware.DefaultRateLimitRules, deps.ServiceToken))
	}

	// HTTP gzip 压缩
	r.Use(gzip.Gzip(gzip.DefaultCompression,
		gzip.WithExcludedPaths([]string{
			"/api/v1/uploads/file",
			"/api/v1/search-ip/image",
			"/api/v1/daily-recommendations/image",
			"/api/v1/store/artifacts",
		}),
	))

	// SEO：sitemap / robots / 页面 HTML 服务端注入
	if deps.SEO != nil {
		r.GET("/sitemap.xml", deps.SEO.Sitemap)
		r.HEAD("/sitemap.xml", deps.SEO.Sitemap)
		r.GET("/robots.txt", deps.SEO.Robots)
		r.HEAD("/robots.txt", deps.SEO.Robots)
		// IndexNow 密钥校验文件（Bing 等主动推送需要）
		if key := deps.SEO.IndexNowKey(); key != "" && !strings.ContainsAny(key, "/\\?# ") {
			r.GET("/"+key+".txt", deps.SEO.IndexNowKeyFile)
		}
		r.NoRoute(deps.SEO.Render)
	}

	// 健康检查
	r.GET("/health", func(c *gin.Context) {
		loginRiskEnabled := deps.LoginRisk != nil
		locationEnabled := deps.LoginRisk != nil && deps.LoginRisk.LocationEnabled()
		pkg.OK(c, gin.H{
			"status":  "ok",
			"leaders": infrastructure.LeaderStatuses(),
			"loginRisk": gin.H{
				"enabled":         loginRiskEnabled,
				"locationEnabled": locationEnabled,
			},
		})
	})

	// ws
	r.GET("/ws/viewers", wsH.Viewers)
	r.GET("/ws/notifications", wsH.Notifications)

	// AMLL TTML API 兼容接口：路径与官方 api.amll.dev 保持一致，
	// 客户端只需把 Base URL 换成本站即可直接使用。
	amllV1 := r.Group("/v1")
	amllV1.Use(apiStatsMW, optionalAuth)
	{
		amllV1.GET("/lyrics/search", amllAPIH.SearchLyrics)
		amllV1.GET("/lyrics/get", amllAPIH.GetLyric)
		amllV1.GET("/lrclib/search", amllAPIH.LrcLibSearch)
		// 静态段必须先于参数段注册，否则 gin 构建路由树时会 panic
		amllV1.GET("/lrclib/get", amllAPIH.LrcLibGet)
		amllV1.GET("/lrclib/get/:id", amllAPIH.LrcLibGetByID)
	}

	api := r.Group("/api/v1")
	{
		// 搜索（歌词相关接口纳入调用统计）
		api.GET("/search", apiStatsMW, searchH.Search)
		// 旧歌词站提交搜索接口兼容（POST {query,type} → 旧版数组）
		api.POST("/search-lyrics", apiStatsMW, searchH.SearchLyricsLegacy)
		// 搜索页 Tab 的命中数（歌曲各字段 + 社区内容 + 用户）
		api.GET("/search/counts", apiStatsMW, searchH.Counts)

		// 同步触发/状态
		api.POST("/sync", syncH.Trigger)
		api.GET("/sync/status", syncH.Status)

		// 在线搜索
		online := api.Group("/online")
		{
			online.GET("/search", onlineSearchH.Search)
			online.GET("/songs/:platform/:songId", onlineSearchH.GetSong)
			online.GET("/lyrics/:platform/:songId", onlineSearchH.GetLyric)
		}

		// AMLL TTML Ready 精选歌单（公开浏览，仅白名单歌单）
		api.GET("/ttml-ready/playlists/:key", cloudMusicH.TtmlReadyPlaylist)

		// 媒体解析
		media := api.Group("")
		media.Use(middleware.AuthOrService(jwtSecret, serviceToken))
		{
			// ncm解析
			media.GET("/ncm/search", cloudMusicH.Search)
			media.GET("/ncm/parse-music", cloudMusicH.ParseMusic)
			media.GET("/ncm/parse-playlist", cloudMusicH.ParsePlaylist)

			// QM解析
			media.GET("/qm/search", qmMusicH.Search)
			media.GET("/qm/song", qmMusicH.Song)
			media.GET("/qm/parse-music", qmMusicH.ParseMusic)
			media.GET("/qm/parse-playlist", qmMusicH.ParsePlaylist)
			media.GET("/qm/convert", qmMusicH.Convert)
		}

		// Q封面
		api.GET("/qm/cover", qmMusicH.Cover)

		// 批量查询
		api.POST("/songs/batch", apiStatsMW, batchH.Post)

		// 词库统计
		api.GET("/stats", statsH.Get)

		// 索引文件下载（HEAD 供旧歌词站索引探测复用）
		api.GET("/index/*path", indexH.GetIndex)
		api.HEAD("/index/*path", indexH.GetIndex)

		// 投稿音频/封面文件流式播放
		api.GET("/uploads/file/*key", uploadH.ServeFile)

		// 无歌词记录系统
		api.GET("/not-found-ranking", nfH.GetRanking)
		api.GET("/not-found-stats", nfH.GetStats)
		api.GET("/pure-music-whitelist", nfH.ListPureMusicWhitelist)
		api.GET("/cloud-music-whitelist", nfH.ListCloudMusicWhitelist)

		// 歌词播放量与排行榜（公开只读）
		api.GET("/lyric-plays/ranking", lyricPlayH.Ranking)
		api.GET("/lyric-plays/counts", lyricPlayH.Counts)

		// 用户认证系统
		auth := api.Group("/auth")
		{
			auth.POST("/login", authH.Login)
			auth.POST("/login-code", authH.LoginByCode)
			auth.POST("/login/mfa", authH.LoginMfa)
			auth.POST("/login/mfa/send-code", authH.SendLoginMfaCode)
			auth.POST("/register", authH.Register)
			auth.POST("/send-code", authH.SendCode)
			auth.POST("/check-user", authH.CheckUser)
			auth.POST("/forgot-password", authH.ForgotPassword)
			auth.GET("/captcha", authH.GetCaptcha)

			// 网页本机号码一键登录
			auth.GET("/oneclick/enabled", authH.OneClickEnabled)
			auth.POST("/oneclick/auth-token", authH.OneClickAuthToken)
			auth.POST("/oneclick/login", authH.OneClickLogin)
			auth.POST("/oneclick/native-login", authH.OneClickNativeLogin)

			// 扫码登录：网页端申请票据 + 轮询状态（公开）
			auth.POST("/qrcode", authH.CreateQRCode)
			auth.GET("/qrcode/status", authH.QRCodeStatus)

			// GitHub OAuth 登录/绑定（公开部分）
			auth.GET("/github/login", authGithubH.Login)
			auth.POST("/github/login-url", authGithubH.LoginURL)
			auth.GET("/github/callback", authGithubH.Callback)
			auth.POST("/github/bind/info", authGithubH.BindInfo)
			auth.POST("/github/bind/login", authGithubH.BindLogin)
			auth.POST("/github/bind/register", authGithubH.BindRegister)

			// 受保护接口
			protected := auth.Group("")
			protected.Use(middleware.Auth(jwtSecret, deps.Redis))
			protected.GET("/profile", authH.GetProfile)
			protected.PUT("/profile", authH.UpdateProfile)
			protected.POST("/change-password", authH.ChangePassword)
			// 安全：退出所有设备（递增会话版本，已签发 JWT 立即失效）
			protected.POST("/security/revoke", authH.RevokeSessions)
			// 安全：登录设备管理（列表 / 单台下线）
			protected.GET("/security/devices", authH.ListLoginDevices)
			protected.DELETE("/security/devices/:deviceId", authH.RevokeLoginDevice)
			protected.GET("/identity", authH.GetIdentityStatus)
			protected.POST("/identity/code", authH.SendIdentityCode)
			protected.POST("/identity/verify", authH.VerifyIdentity)
			protected.POST("/avatar", authH.UploadAvatar)
			// MFA 管理
			protected.GET("/mfa", authH.GetMfaStatus)
			protected.POST("/mfa/setup/start", authH.StartMfaSetup)
			protected.POST("/mfa/setup/send-code", authH.SendMfaSetupCode)
			protected.POST("/mfa/setup/complete", authH.CompleteMfaSetup)
			protected.POST("/mfa/disable", authH.DisableMfa)
			protected.POST("/mfa/preferred", authH.SetPreferredMfa)
			// 扫码登录：App 侧确认 / 取消
			protected.POST("/qrcode/scanned", authH.MarkQRCodeScanned)
			protected.POST("/qrcode/confirm", authH.ConfirmQRCode)
			protected.POST("/qrcode/cancel", authH.CancelQRCode)
			protected.GET("/github/bind-url", authGithubH.BindURL)
			// 账号安全：已授权插件（列表 / 撤销）
			protected.GET("/plugin-authorizations", pluginAuthH.ListAuthorizations)
			protected.DELETE("/plugin-authorizations/:id", pluginAuthH.RevokeAuthorization)
		}

		// 外部插件设备码授权
		pluginAuth := api.Group("/plugin-auth")
		{
			// 插件侧（匿名）：发起授权、授权页查询、轮询结果
			pluginAuth.POST("/device", pluginAuthH.StartDevice)
			pluginAuth.GET("/device", pluginAuthH.GetDevice)
			pluginAuth.POST("/device/token", pluginAuthH.PollDevice)
			// 用户侧（普通用户 JWT）：确认 / 拒绝授权
			pluginAuth.POST("/device/approve", middleware.Auth(jwtSecret, deps.Redis), pluginAuthH.ApproveDevice)
			pluginAuth.POST("/device/deny", middleware.Auth(jwtSecret, deps.Redis), pluginAuthH.DenyDevice)

			// 插件侧（插件令牌 ahp_）：查询身份、退出授权
			pluginToken := middleware.PluginAuth(pluginAuthH, "")
			pluginMe := middleware.PluginAuth(pluginAuthH, service.PluginScopeProfileRead)
			pluginAuth.GET("/me", pluginMe, pluginAuthH.Me)
			pluginAuth.POST("/revoke", pluginToken, pluginAuthH.RevokeSelf)

			// 插件侧（需要投稿权限）：校验 / 上传 / 创建投稿，复用现有 handler
			pluginSubmit := middleware.PluginAuth(pluginAuthH, service.PluginScopeLyricsSubmit)
			pluginAuth.POST("/validate", pluginSubmit, validateH.Validate)
			pluginAuth.POST("/uploads/ttml", pluginSubmit, uploadH.UploadTTML)
			pluginAuth.POST("/submissions", pluginSubmit, submissionH.Create)
		}

		// 插件商店：公开接口（必须在 auth 组之前注册静态路径）
		storePublic := api.Group("/store")
		{
			storePublic.GET("/catalog.json", pluginStoreH.Catalog)
			storePublic.GET("/artifacts/:file", pluginStoreH.Artifact)
			storePublic.GET("/plugins", pluginStoreH.ListPublic)
			storePublic.GET("/plugins/:key", middleware.OptionalAuth(jwtSecret, deps.Redis), pluginStoreH.GetPublic)
			storePublic.GET("/plugins/:key/icon", pluginStoreH.GetIcon)
			storePublic.GET("/plugins/:key/comments", pluginStoreH.ListComments)
			storePublic.GET("/stats", pluginStoreH.Stats)
		}

		// 插件商店：发布者（登录）
		storeAuth := api.Group("/store")
		storeAuth.Use(middleware.Auth(jwtSecret, deps.Redis))
		{
			storeAuth.POST("/submissions", pluginStoreH.CreateSubmission)
			// 静态段 validate 必须先于 :id 注册
			storeAuth.POST("/submissions/validate", pluginStoreH.ValidateSubmission)
			storeAuth.GET("/submissions", pluginStoreH.ListMine)
			storeAuth.GET("/submissions/:id", pluginStoreH.GetMine)
			storeAuth.PUT("/submissions/:id", pluginStoreH.UpdateMine)
			storeAuth.GET("/submissions/:id/artifact", pluginStoreH.DownloadMineArtifact)
			storeAuth.POST("/plugins/:key/comments", pluginStoreH.CreateComment)
			storeAuth.POST("/plugins/:key/ratings", pluginStoreH.RatePlugin)
			// 发布者插件管理（创作中心）
			storeAuth.GET("/my/plugins", pluginStoreH.ListMyPlugins)
			storeAuth.GET("/my/plugins/:key", pluginStoreH.GetMyPlugin)
			storeAuth.PUT("/my/plugins/:key", pluginStoreH.UpdateMyPlugin)
			storeAuth.POST("/my/plugins/:key/unlist", pluginStoreH.UnlistMyPlugin)
			storeAuth.POST("/my/plugins/:key/versions/:id/rollback", pluginStoreH.RollbackMyPluginVersion)
		}

		// 插件商店：审核员
		storeReview := api.Group("/store/review")
		storeReview.Use(middleware.Auth(jwtSecret, deps.Redis), middleware.RequireReviewerOrAdmin(reviewerCache, adminCache))
		{
			storeReview.GET("/queue", pluginReviewH.Queue)
			storeReview.GET("/plugins/:key", pluginStoreH.GetReviewPlugin)
			storeReview.GET("/:id", pluginReviewH.Get)
			storeReview.POST("/:id/decision", pluginReviewH.Decision)
		}

		// 插件商店：管理员
		storeAdmin := api.Group("/store/admin")
		storeAdmin.Use(middleware.Auth(jwtSecret, deps.Redis), middleware.RequireAdmin(adminCache))
		{
			storeAdmin.POST("/versions/:id/listing", pluginAdminH.Listing)
			storeAdmin.DELETE("/versions/:id", pluginAdminH.DeleteVersion)
			storeAdmin.GET("/plugins", pluginAdminH.List)
			storeAdmin.GET("/plugins/:id", pluginAdminH.Get)
			storeAdmin.DELETE("/plugins/:id", pluginAdminH.DeletePlugin)
			storeAdmin.POST("/plugins/:id/status", pluginAdminH.Status)
			storeAdmin.GET("/audit", pluginAdminH.Audit)
			storeAdmin.GET("/stats", pluginAdminH.Stats)
		}

		// 文档：公开只读（OptionalAuth 用于回传 canEdit）
		docsPub := api.Group("/docs")
		docsPub.Use(middleware.OptionalAuth(jwtSecret, deps.Redis))
		{
			docsPub.GET("", docH.ListPublic)
			docsPub.GET("/nav", docH.ListNav)
			docsPub.GET("/:slug", docH.GetPublic)
		}

		// 投稿模块
		// 进行中的审核招募供首页 banner 使用（公开读取）
		api.GET("/reviewer-recruitment/active", recruitmentH.Active)
		sub := api.Group("")
		sub.Use(middleware.Auth(jwtSecret, deps.Redis))
		{
			recruit := sub.Group("/reviewer-recruitment")
			recruit.GET("/me", recruitmentH.Me)
			recruit.POST("/exit", recruitmentH.Exit)
			recruit.GET("/:id/progress", recruitmentH.Progress)
			sub.GET("/submissions/:id/recruitment", recruitmentH.Progress)
			// 投稿 CRUD（读取接口在公开组注册）
			sub.POST("/submissions", submissionH.Create)
			sub.GET("/submissions/stats", submissionH.Stats)
			// 看板聚合：趋势 / 今日处理榜 / 质量指标
			sub.GET("/submissions/stats/trend", submissionH.StatsTrend)
			sub.GET("/submissions/stats/reviewers",
				middleware.RequireReviewerOrAdmin(reviewerCache, adminCache),
				submissionH.StatsReviewers,
			)
			sub.GET("/submissions/stats/quality", submissionH.StatsQuality)
			// 歌词文件版本：切换当前版本（读取接口在公开组注册）
			sub.PUT("/submissions/:id/versions/current", submissionH.SetCurrentVersion)
			sub.PUT("/submissions/:id/file", submissionH.UpdateFile)
			// 投稿者编辑器保存（直接提交编辑器生成的 TTML）
			sub.PUT("/submissions/:id/content", submissionH.SaveContent)
			sub.POST("/submissions/:id/close", submissionH.Close)

			// TTML 校验
			sub.POST("/submissions/validate", validateH.Validate)

			// 审核
			sub.POST("/submissions/:id/review",
				middleware.RequireReviewer(reviewerCache),
				reviewH.Review,
			)
			// 标记为审核中
			sub.POST("/submissions/:id/mark-reviewing",
				middleware.RequireReviewer(reviewerCache),
				reviewH.MarkReviewing,
			)
			// 审核占用心跳（进入详情页期间定时刷新）
			sub.POST("/submissions/:id/review-heartbeat",
				middleware.RequireReviewer(reviewerCache),
				reviewH.Heartbeat,
			)
			// 释放审核占用
			sub.POST("/submissions/:id/release-review",
				middleware.RequireReviewer(reviewerCache),
				reviewH.ReleaseReview,
			)

			// 审核员修订版：编辑器上下文 / 保存修订 / 查看修订版原文
			sub.GET("/submissions/:id/editor-context",
				middleware.RequireReviewer(reviewerCache),
				revisionH.GetEditorContext,
			)
			// 投稿者编辑器上下文（仅投稿者本人）
			sub.GET("/submissions/:id/edit-context", revisionH.GetOwnerEditorContext)
			sub.POST("/submissions/:id/revision",
				middleware.RequireReviewer(reviewerCache),
				revisionH.Save,
			)
			sub.GET("/submissions/:id/revision/ttml", revisionH.GetRevisionContent)

			// 投稿者确认修订版：采用（视为通过）/ 保留原版（退回需修改）
			sub.POST("/submissions/:id/revision/adopt", revisionH.Adopt)
			sub.POST("/submissions/:id/revision/reject", revisionH.Reject)

			// 投稿 ↔ 请愿关联（读取接口在公开组注册）
			sub.DELETE("/submissions/:id/petitions/:requestId", petitionLinkH.Unbind)
			// 投稿与歌词制作占位的关联（读取接口在公开组注册）
			sub.DELETE("/submissions/:id/placeholders/:itemId", placeholderLinkH.Unbind)

			// 评论
			sub.POST("/submissions/:id/comments", commentH.Create)

			// 文件上传
			sub.POST("/uploads/ttml", uploadH.UploadTTML)
			sub.POST("/uploads/audio", uploadH.UploadAudio)

			// 个人中心活动统计
			sub.GET("/users/me/activity", userActivityH.Get)

			// 主页扩展资料
			// 必须注册在公开组 /users/:name 之前：gin 的路由树里
			// 参数段晚于静态段插入，否则启动时 panic。
			sub.PUT("/users/me/profile", userProfileH.UpdateMe)
			sub.POST("/users/me/banner", userProfileH.UploadBanner)

			// 个性化配置（AMLL 样式 / 编辑器背景）
			// 同样必须注册在公开组 /users/:name 之前
			sub.GET("/users/me/preferences", userPreferenceH.Get)
			sub.PUT("/users/me/preferences", userPreferenceH.Update)
			sub.POST("/users/me/preferences/editor-background", userPreferenceH.UploadEditorBackground)
			sub.DELETE("/users/me/preferences/editor-background", userPreferenceH.DeleteEditorBackground)

			// GitHub 绑定 / 解绑
			sub.DELETE("/user/github/binding", authGithubH.Unbind)
			sub.POST("/user/github/binding", authGithubH.CompleteBind)

			// 投稿数据迁移（个人中心 → 数据迁移）
			sub.GET("/migration/github/status", migrationH.Status)
			sub.GET("/migration/github/migrated", migrationH.ListMigrated)
			sub.POST("/migration/github/start", migrationH.Start)
			sub.GET("/migration/github/tasks/:id", migrationH.GetTask)
			sub.POST("/migration/github/tasks/:id/retry", migrationH.Retry)

			// 搜索IP显示投稿
			sub.POST("/search-ip/submissions", searchIpH.Create)
			sub.GET("/search-ip/submissions", searchIpH.List)
			// 审核中心全量列表（仅审核员；all 为静态段，优先于 :id 匹配）
			sub.GET("/search-ip/submissions/all",
				middleware.RequireReviewer(reviewerCache),
				searchIpH.ListAll,
			)
			sub.GET("/search-ip/submissions/:id", searchIpH.GetDetail)
			// 搜索IP投稿审核
			sub.POST("/search-ip/submissions/:id/review",
				middleware.RequireReviewer(reviewerCache),
				searchIpH.Review,
			)
			sub.POST("/search-ip/upload-temp", searchIpH.UploadTemp)

			// 审核员管理
			adminGrp := sub.Group("/admin")
			adminGrp.Use(middleware.RequireAdmin(adminCache))
			{
				adminGrp.GET("/reviewers", adminH.ListReviewers)
				adminGrp.POST("/reviewers", adminH.AddReviewer)
				adminGrp.DELETE("/reviewers/:username", adminH.RemoveReviewer)
				// 歌词请愿状态
				adminGrp.POST("/lyric-requests/:id/status", lyricRequestH.SetStatus)

				// 音源账号管理：静态段 /status 需先于 /:platform 注册
				adminGrp.GET("/music-accounts/status", musicAccountH.Status)
				adminGrp.POST("/music-accounts/:platform/logout", musicAccountH.Logout)
				adminGrp.POST("/music-accounts/:platform/qr", musicAccountH.CreateQR)
				adminGrp.GET("/music-accounts/:platform/qr/check", musicAccountH.CheckQR)
				adminGrp.POST("/music-accounts/:platform/cookie", musicAccountH.LoginWithCookie)
			}

			// 系统公告
			// 静态段 /audience 必须注册在 /:id 之前，否则 gin 路由树会冲突
			manageGrp := sub.Group("/manage")
			manageGrp.Use(middleware.RequireReviewerOrAdmin(reviewerCache, adminCache))
			{
				manageGrp.POST("/reviewer-recruitment", recruitmentH.Create)
				manageGrp.GET("/reviewer-recruitment", recruitmentH.Dashboard)
				manageGrp.GET("/announcements/audience", announcementH.Audience)
				manageGrp.GET("/announcements", announcementH.List)
				manageGrp.POST("/announcements", announcementH.Publish)
				manageGrp.GET("/announcements/:id", announcementH.Status)

				// 词库同步状态 / 手动触发（审核员 + 超管）
				manageGrp.GET("/lexicon/status", syncH.ReviewStatus)
				manageGrp.POST("/lexicon/sync", syncH.TriggerFromReview)
				manageGrp.POST("/lexicon/full-sync", syncH.TriggerFullFromReview)
				manageGrp.GET("/lexicon/api-stats", apiStatsH.Get)

				// 文档管理：静态段 /upload、/images 必须先于 /:id 注册
				manageGrp.GET("/docs", docH.ListManage)
				manageGrp.POST("/docs", docH.Create)
				manageGrp.POST("/docs/upload", docH.UploadMarkdown)
				manageGrp.POST("/docs/images", docH.UploadImage)
				manageGrp.PUT("/docs/:id", docH.Update)
				manageGrp.DELETE("/docs/:id", docH.Delete)
				manageGrp.GET("/docs/:id/revisions", docH.ListRevisions)
				manageGrp.GET("/docs/:id/revisions/:revId", docH.GetRevision)
				manageGrp.POST("/docs/:id/revisions/:revId/rollback", docH.Rollback)
			}

			// 消息中心（静态段优先于 :id 注册）
			sub.GET("/notifications", notifH.List)
			sub.GET("/notifications/unread-count", notifH.UnreadCount)
			sub.POST("/notifications/read-all", notifH.MarkAllRead)
			sub.POST("/notifications/:id/read", notifH.MarkRead)
			sub.DELETE("/notifications/:id", notifH.Delete)

			// 每日推荐投稿
			sub.POST("/daily-recommendations", dailyRecH.Create)
			sub.POST("/daily-recommendations/upload-temp", dailyRecH.UploadTemp)
			sub.POST("/daily-recommendations/upload-temp-from-url", dailyRecH.UploadTempFromURL)
			sub.GET("/daily-recommendations/check-date", dailyRecH.CheckDate)
			sub.GET("/daily-recommendations/submissions", dailyRecH.ListMine)
			sub.GET("/daily-recommendations/submissions/:id", dailyRecH.GetDetail)
			// 点赞
			sub.GET("/daily-recommendations/like/:id", dailyRecH.GetLike)
			sub.POST("/daily-recommendations/like/:id", dailyRecH.ToggleLike)

			// 歌词请愿（登录用户）
			sub.POST("/lyric-requests/match", petitionLinkH.Match)
			sub.POST("/lyric-requests", lyricRequestH.Create)
			// 静态段 /mine 必须在公开组 /:id 之前注册
			sub.GET("/lyric-requests/mine", lyricRequestH.ListMine)
			sub.PUT("/lyric-requests/:id", lyricRequestH.Update)
			sub.DELETE("/lyric-requests/:id", lyricRequestH.Withdraw)
			sub.POST("/lyric-requests/:id/support", lyricRequestH.ToggleSupport)
			sub.POST("/lyric-requests/:id/comments", lyricRequestH.CreateComment)

			// 歌词制作占位（登录用户）
			sub.POST("/lyric-placeholders/match", placeholderH.Match)
			sub.POST("/lyric-placeholders", placeholderH.Create)
			// 静态段 /mine 必须在公开组 /:id 之前注册
			sub.GET("/lyric-placeholders/mine", placeholderH.ListMine)
			sub.PUT("/lyric-placeholders/:id", placeholderH.Update)
			sub.DELETE("/lyric-placeholders/:id", placeholderH.Delete)
			sub.POST("/lyric-placeholders/:id/close", placeholderH.Close)
			sub.POST("/lyric-placeholders/:id/comments", placeholderH.CreateComment)
		}

		// 投稿广场与详情：匿名可浏览（非草稿投稿），登录后可评论
		subPub := api.Group("/submissions")
		subPub.Use(middleware.OptionalAuth(jwtSecret, deps.Redis))
		{
			subPub.GET("", submissionH.List)
			subPub.GET("/:id", submissionH.GetDetail)
			subPub.GET("/:id/ttml", submissionH.GetTtml)
			subPub.GET("/:id/versions", submissionH.ListVersions)
			subPub.GET("/:id/versions/:versionId/ttml", submissionH.GetVersionTtml)
			subPub.GET("/:id/comments", commentH.List)
			subPub.GET("/:id/petitions", petitionLinkH.List)
			subPub.GET("/:id/placeholders", placeholderLinkH.List)
		}

		// 搜索IP显示
		api.POST("/search-ip/match", searchIpH.Match)
		api.GET("/search-ip/image/*key", searchIpH.GetImage)

		// 歌词请愿
		lrPub := api.Group("/lyric-requests")
		lrPub.Use(middleware.OptionalAuth(jwtSecret, deps.Redis))
		{
			lrPub.GET("", lyricRequestH.List)
			lrPub.GET("/hot", lyricRequestH.Hot)
			lrPub.GET("/:id", lyricRequestH.Get)
			lrPub.GET("/:id/comments", lyricRequestH.ListComments)
		}

		// 歌词制作占位（公开浏览）
		phPub := api.Group("/lyric-placeholders")
		phPub.Use(middleware.OptionalAuth(jwtSecret, deps.Redis))
		{
			phPub.GET("", placeholderH.List)
			phPub.GET("/:id", placeholderH.Get)
			phPub.GET("/:id/comments", placeholderH.ListComments)
		}

		// 每日推荐
		api.GET("/daily-recommendations", dailyRecH.ListAll)
		api.GET("/daily-recommendations/today", dailyRecH.GetToday)
		api.GET("/daily-recommendations/date/:date", dailyRecH.GetByDate)
		api.GET("/daily-recommendations/image/*key", dailyRecH.GetImage)

		// 最新收录
		api.GET("/latest-songs", latestSongH.List)

		// 歌词获取
		// :folder ∈ {raw-lyrics, ncm-lyrics, qq-lyrics, spotify-lyrics, am-lyrics}
		// 歌词历史版本（静态段需先于 /lyrics/:folder/:filename 注册）
		api.GET("/lyrics/versions/:filename", apiStatsMW, lyricsH.ListVersions)
		api.GET("/lyrics/:folder/:filename", apiStatsMW, optionalAuth, lyricsH.GetLyrics)
		// 旧歌词站用 HEAD 探测歌词是否存在，需与 GET 同样注册
		api.HEAD("/lyrics/:folder/:filename", apiStatsMW, optionalAuth, lyricsH.GetLyrics)
		// 歌词查看
		api.GET("/lyrics/view/:filename", apiStatsMW, optionalAuth, lyricsH.ViewLyric)
		// 歌词解析
		api.POST("/lyrics/parse", apiStatsMW, lyricsH.ParseLyric)

		// 公开用户主页（匿名可访问；带合法 token 时按本人视角返回更多数据）
		// 这组路由必须在上面 /users/me/* 之后注册，理由见那里的注释
		users := api.Group("/users")
		users.Use(middleware.OptionalAuth(jwtSecret, deps.Redis))
		{
			// 静态段必须先于 :name，否则 gin 构建路由树时 panic
			users.GET("/search", userSearchH.Search)
			users.GET("/roles", userRolesH.Get)
			users.GET("/:name", userProfileH.Get)
			users.GET("/:name/submissions", userProfileH.ListSubmissions)
			users.GET("/:name/feed", userHighlightH.ListFeed)
			users.GET("/:name/github-lyrics", userProfileH.ListGithubLyrics)
			users.GET("/:name/highlights", userHighlightH.ListPublic)
			users.GET("/:name/activity", userActivityH.GetPublic)
		}
	}

	return r
}
