package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/config"
	"github.com/amll-dev/amll-hub/backend/internal/handler"
	"github.com/amll-dev/amll-hub/backend/internal/infrastructure"
	"github.com/amll-dev/amll-hub/backend/internal/job"
	"github.com/amll-dev/amll-hub/backend/internal/mail"
	"github.com/amll-dev/amll-hub/backend/internal/middleware"
	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/amll-dev/amll-hub/backend/internal/qqbot"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
	"github.com/amll-dev/amll-hub/backend/internal/router"
	"github.com/amll-dev/amll-hub/backend/internal/service"
	"github.com/amll-dev/amll-hub/backend/internal/ws"
	"github.com/redis/go-redis/v9"
	logrus "github.com/sirupsen/logrus"
)

// warnIfMultipleInstances 检测同时存活的 API 实例
func warnIfMultipleInstances(ctx context.Context, rdb *redis.Client) {
	if rdb == nil {
		return
	}
	const key = "amll-hub:active-instances"
	host, _ := os.Hostname()
	member := fmt.Sprintf("%s-%d-%d", host, os.Getpid(), time.Now().UnixNano())
	touch := func() {
		touchCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		now := time.Now()
		_ = rdb.ZAdd(touchCtx, key, redis.Z{Score: float64(now.Unix()), Member: member}).Err()
		_ = rdb.ZRemRangeByScore(touchCtx, key, "-inf", fmt.Sprintf("%d", now.Add(-3*time.Minute).Unix())).Err()
	}
	touch()
	if n, err := rdb.ZCard(ctx, key).Result(); err == nil && n > 1 {
		logrus.Warnf("检测到 %d 个 API 实例同时运行：QQ Bot 与定时同步按单副本设计，多副本会重复回复/重复消耗 GitHub 配额", n)
	}
	pkg.GoSafe("instance-heartbeat", func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				cleanupCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
				defer cancel()
				_ = rdb.ZRem(cleanupCtx, key, member).Err()
				return
			case <-ticker.C:
				touch()
			}
		}
	})
}

// Run 启动 HTTP 服务
func Run() {
	// 1. 加载配置
	cfg, err := config.Load()
	if err != nil {
		logrus.Fatalf("load config: %v", err)
	}

	// 日志格式
	logrus.SetFormatter(&logrus.JSONFormatter{
		TimestampFormat: time.RFC3339Nano,
	})
	logrus.SetLevel(logrus.InfoLevel)

	// 2. 初始化基础设施
	db, err := infrastructure.NewPostgres(cfg.Database)
	if err != nil {
		logrus.Fatalf("init postgres: %v", err)
	}

	redisClient, err := infrastructure.NewRedis(cfg.Redis)
	if err != nil {
		logrus.Fatalf("init redis: %v", err)
	}

	minioClient, err := infrastructure.NewMinIO(cfg.MinIO)
	if err != nil {
		logrus.Fatalf("init minio: %v", err)
	}

	mq, err := infrastructure.NewRabbitMQ(cfg.RabbitMQ, cfg.Migration)
	if err != nil {
		logrus.Fatalf("init rabbitmq: %v", err)
	}
	defer func() {
		if err := mq.Close(); err != nil {
			logrus.Errorf("close rabbitmq: %v", err)
		}
	}()

	meiliClient, err := infrastructure.NewMeiliSearch(cfg.MeiliSearch)
	if err != nil {
		logrus.Fatalf("init meilisearch: %v", err)
	}
	if err := infrastructure.EnsureMeiliSearchIndex(meiliClient, cfg.MeiliSearch.Index); err != nil {
		logrus.Warnf("ensure meilisearch index: %v", err)
	}

	// 投稿模块基础设施：GitHub App
	githubApp, err := infrastructure.NewGitHubAppClient(cfg.GitHubApp)
	if err != nil {
		logrus.Warnf("init github app client: %v (submission approve upload will be disabled)", err)
		githubApp = &infrastructure.GitHubAppClient{}
	}

	// 3. 初始化 repository
	songRepo := repository.NewSongRepo(db)
	artistRepo := repository.NewArtistRepo(db)
	syncRepo := repository.NewSyncRepo(db)
	progressRepo := repository.NewSyncProgressRepo(db)
	notFoundRepo := repository.NewNotFoundRepo(db)
	apiStatsRepo := repository.NewAPIStatsRepo(db)
	lyricPlayRepo := repository.NewLyricPlayRepo(db)

	// 投稿模块 repository
	subRepo := repository.NewSubmissionRepo(db)
	audioRepo := repository.NewAudioRepo(db)
	historyRepo := repository.NewReviewHistoryRepo(db)
	fileHistoryRepo := repository.NewFileHistoryRepo(db)
	commentRepo := repository.NewCommentRepo(db)
	reportRepo := repository.NewReviewReportRepo(db)
	reviewerRepo := repository.NewReviewerRepo(db)
	recruitmentRepo := repository.NewReviewerRecruitmentRepo(db)
	adminRepo := repository.NewAdminRepo(db)
	notifRepo := repository.NewNotificationRepo(db)
	announcementRepo := repository.NewAnnouncementRepo(db)
	documentRepo := repository.NewDocumentRepo(db)

	// GitHub 登录/迁移 repository
	githubBindingRepo := repository.NewGithubBindingRepo(db)
	githubMigrationRepo := repository.NewGithubMigrationRepo(db)

	// 搜索IP投稿 repository
	searchIpRepo := repository.NewSearchIPRepo(db)

	// 每日推荐 repository
	dailyRecRepo := repository.NewDailyRecommendationRepo(db)

	// 歌词请愿 repository
	lyricRequestRepo := repository.NewLyricRequestRepo(db)

	// 投稿  请愿关联 repository
	petitionLinkRepo := repository.NewPetitionLinkRepo(db)

	// 歌词制作占位 repository
	lyricPlaceholderRepo := repository.NewLyricPlaceholderRepo(db)
	placeholderLinkRepo := repository.NewPlaceholderLinkRepo(db)
	// 歌词请愿 / 占位时间线事件
	lyricActivityRepo := repository.NewLyricActivityRepo(db)

	// 社区内容（投稿 / 占位 / 请愿）统一搜索 repository
	communitySearchRepo := repository.NewCommunitySearchRepo(db)

	// 插件商店 repository
	pluginRepo := repository.NewPluginRepo(db)
	pluginVersionRepo := repository.NewPluginVersionRepo(db)
	pluginReviewRepo := repository.NewPluginReviewRepo(db)
	pluginAuditRepo := repository.NewPluginAuditRepo(db)
	pluginCommentRepo := repository.NewPluginCommentRepo(db)
	pluginRatingRepo := repository.NewPluginRatingRepo(db)

	// 外部插件授权 repository
	pluginAuthRepo := repository.NewPluginAuthRepo(db)

	// 4. 初始化 service
	syncSvc := service.NewSyncService(cfg, syncRepo, progressRepo, mq)
	lyricsSvc := service.NewLyricsService(cfg, songRepo, minioClient, redisClient)
	searchSvc := service.NewSearchService(cfg, meiliClient, redisClient, githubBindingRepo)
	amllAPISvc := service.NewAMLLAPIService(cfg, meiliClient, songRepo, lyricsSvc, redisClient)
	communitySearchSvc := service.NewCommunitySearchService(communitySearchRepo)
	statsSvc := service.NewStatsService(songRepo, artistRepo, syncRepo, redisClient)
	apiStatsSvc := service.NewAPIStatsService(apiStatsRepo)
	lyricPlaySvc := service.NewLyricPlayService(lyricPlayRepo, songRepo, redisClient, githubBindingRepo)
	indexSvc := service.NewIndexService(cfg, minioClient)
	cloudMusicSvc := service.NewCloudMusicService(cfg, redisClient)
	qmMusicSvc := service.NewQMMusicService(cfg, redisClient)
	musicAccountSvc := service.NewMusicAccountService(cloudMusicSvc, qmMusicSvc)
	notFoundSvc := service.NewNotFoundService(notFoundRepo, redisClient, mq, cfg.NCM.APIBase, qmMusicSvc)
	onlineSearchSvc := service.NewOnlineSearchService(cfg)
	authCasdoorClient := infrastructure.NewCasdoorClient(cfg.Casdoor)
	authSvc := service.NewAuthService(
		authCasdoorClient,
		redisClient,
		cfg.Casdoor.JWTSecret,
		cfg.Casdoor.JWTTTL,
		cfg.Casdoor.Organization,
		cfg.MFA.SetupEnabled,
	)
	// 新设备/异地登录站内提示
	var loginRiskSvc *service.LoginRiskService
	if cfg.Security.LoginNotifyEnabled {
		// 不信任代理头时 ClientIP 是代理内网地址
		trustedProxiesConfigured := strings.TrimSpace(os.Getenv("TRUSTED_PROXIES")) != ""
		loginRiskSvc = service.NewLoginRiskService(redisClient, cfg.Security.IPDBFile)
		loginRiskSvc.SetLocationEnabled(trustedProxiesConfigured)
		if !trustedProxiesConfigured {
			logrus.Warn("异地登录提醒未启用：TRUSTED_PROXIES 未配置，无法获取真实客户端 IP")
		}
		authSvc.SetLoginRisk(loginRiskSvc)
	} else {
		logrus.Info("登录安全提醒未启用（SECURITY_LOGIN_NOTIFY_ENABLED=false）")
	}

	// 阿里云号码认证（网页一键登录）：未配置凭据时功能关闭，前端隐藏入口
	var pnvsClient *infrastructure.AliyunPnvsClient
	if cfg.AliyunPNVS.Enabled() {
		pnvsClient, err = infrastructure.NewAliyunPnvsClient(
			cfg.AliyunPNVS.AccessKeyID,
			cfg.AliyunPNVS.AccessKeySecret,
			cfg.AliyunPNVS.SceneCode,
			cfg.AliyunPNVS.RegionID,
		)
		if err != nil {
			logrus.WithError(err).Warn("init aliyun pnvs client failed, one-click login disabled")
			pnvsClient = nil
		}
	}
	oneClickSvc := service.NewOneClickService(authSvc, pnvsClient, authCasdoorClient, redisClient, cfg.Casdoor.Organization, cfg.AliyunPNVS.SiteURL)

	// GitHub OAuth 登录/绑定 + 投稿数据迁移
	githubOAuthClient := infrastructure.NewGithubOAuthClient(cfg.GitHubOAuth)
	githubBindSvc := service.NewGithubBindService(
		githubOAuthClient,
		authSvc,
		githubBindingRepo,
		redisClient,
		cfg.Casdoor.JWTSecret,
		cfg.Casdoor.JWTTTL,
		cfg.Casdoor.Organization,
		cfg.GitHubOAuth.SiteURL,
	)
	migrationSvc := service.NewMigrationService(githubBindingRepo, githubMigrationRepo, mq, cfg.Migration)

	// 投稿模块 service
	fileSvc := service.NewFileService(cfg, minioClient)
	githubSvc := service.NewGitHubService(githubApp)
	viewerSvc := service.NewViewerService(nil, subRepo) // hub 后面注入
	submissionSvc := service.NewSubmissionService(subRepo, audioRepo, historyRepo, fileHistoryRepo, commentRepo, fileSvc, db)
	reviewSvc := service.NewReviewService(subRepo, historyRepo, fileSvc, githubSvc, viewerSvc, db)
	revisionSvc := service.NewRevisionService(
		subRepo, historyRepo, reportRepo, commentRepo, audioRepo,
		fileSvc, githubSvc, viewerSvc, db,
	)
	batchSvc := service.NewBatchService(songRepo)

	// 消息中心 service
	notifSvc := service.NewNotificationService(notifRepo)
	userActivitySvc := service.NewUserActivityService(db)
	// 邮件通知
	casdoorClient := infrastructure.NewCasdoorClient(cfg.Casdoor)
	mailSender, err := mail.NewSender(cfg.Email)
	if err != nil {
		logrus.Fatalf("init mail sender: %v", err)
	}
	if cfg.Email.Enabled {
		if !mailSender.Enabled() {
			logrus.Warn("EMAIL_ENABLED=true but SMTP_HOST/EMAIL_FROM is empty, review result mail disabled")
		} else {
			logrus.WithField("smtp", cfg.Email.Host).Info("review result email enabled")
		}
	}
	mailResolver := mail.NewResolver(casdoorClient, cfg.Email.EmailCacheTTL)
	notifSvc.SetEmail(mailSender, mailResolver, cfg.Email.SiteURL)
	// 新设备/异地登录提醒写入站内消息
	authSvc.SetNotifier(notifSvc)

	// 系统公告
	announcementSvc := service.NewAnnouncementService(
		announcementRepo, notifRepo, notifSvc, mailSender, mailResolver, cfg.Email.SiteURL,
	)

	// 文档系统
	documentSvc := service.NewDocumentService(db, documentRepo, fileSvc)

	// 搜索IP投稿
	searchIpSvc := service.NewSearchIPService(searchIpRepo, minioClient, cfg.MinIO.Bucket)

	// 每日推荐
	dailyRecSvc := service.NewDailyRecommendationService(dailyRecRepo, minioClient, cfg.MinIO.Bucket)

	// 歌词请愿
	lyricRequestSvc := service.NewLyricRequestService(lyricRequestRepo, lyricActivityRepo)

	// 投稿  请愿关联
	petitionLinkSvc := service.NewPetitionLinkService(petitionLinkRepo, lyricRequestRepo, subRepo)
	// 请愿关联/完成邮件
	petitionLinkSvc.SetMailer(mailSender, mailResolver, cfg.Email.SiteURL)

	// 歌词制作占位
	lyricPlaceholderSvc := service.NewLyricPlaceholderService(lyricPlaceholderRepo, placeholderLinkRepo, lyricActivityRepo)
	placeholderLinkSvc := service.NewPlaceholderLinkService(placeholderLinkRepo, lyricPlaceholderRepo, subRepo)
	// 占位被他人绑定时通知创建者
	placeholderLinkSvc.SetMailer(mailSender, mailResolver, cfg.Email.SiteURL)

	// 审核状态变化 → 同步请愿与占位状态
	syncLinkedState := func(ctx context.Context, submissionID int64) error {
		return errors.Join(
			petitionLinkSvc.SyncBySubmission(ctx, submissionID),
			placeholderLinkSvc.SyncBySubmission(ctx, submissionID),
		)
	}
	reviewSvc.SetPetitionSync(syncLinkedState)
	revisionSvc.SetPetitionSync(syncLinkedState)

	// 最新收录
	latestSongRepo := repository.NewLatestSongRepo(db)
	latestSongSvc := service.NewLatestSongService(latestSongRepo)

	// 歌词校验
	validateSvc := service.NewValidateService(cfg.Worker.BaseURL)
	submissionSvc.SetValidateService(validateSvc)
	reviewSvc.SetValidateService(validateSvc)
	revisionSvc.SetValidateService(validateSvc)

	// 审核员/超级管理员名单缓存（主页身份、用户搜索与权限中间件共用）
	reviewerCache := middleware.NewReviewerCache(reviewerRepo, cfg.Submission.ReviewerCacheTTL)
	adminCache := middleware.NewAdminCache(adminRepo, cfg.Submission.ReviewerCacheTTL)

	// 公开用户主页（本地扩展资料表）
	userProfileRepo := repository.NewUserProfileRepo(db)
	userProfileSvc := service.NewUserProfileService(
		userProfileRepo, subRepo, fileSvc, casdoorClient, githubBindingRepo, searchSvc,
		reviewerCache, adminCache, cfg.Casdoor.Organization,
	)
	userSearchSvc := service.NewUserSearchService(
		casdoorClient, userProfileRepo, subRepo, reviewerCache, adminCache,
	)
	userHighlightSvc := service.NewUserHighlightService(db)

	// 个性化配置（AMLL 样式 / 编辑器背景）
	userPreferenceRepo := repository.NewUserPreferenceRepo(db)
	userPreferenceSvc := service.NewUserPreferenceService(userPreferenceRepo, fileSvc)

	// 插件商店 service
	pluginFileSvc, err := service.NewPluginStoreFileService(context.Background(), cfg, minioClient)
	if err != nil {
		logrus.Fatalf("init plugin store bucket: %v", err)
	}
	pluginValidator := service.NewPluginValidator(service.PluginContainerLimits{
		MaxContainerBytes: cfg.PluginStore.MaxArtifactBytes,
		MaxTotalBytes:     cfg.PluginStore.MaxUnpackedBytes,
		MaxEntryBytes:     cfg.PluginStore.MaxEntryBytes,
		MaxManifestBytes:  cfg.PluginStore.MaxManifestBytes,
		MaxEntries:        cfg.PluginStore.MaxEntries,
	})
	pluginCatalogSvc := service.NewPluginCatalogService(cfg, redisClient, pluginRepo)
	pluginAuthSvc := service.NewPluginAuthService(pluginAuthRepo, redisClient, cfg.SEO.SiteURL)
	pluginStoreSvc := service.NewPluginStoreService(
		cfg, db, pluginRepo, pluginVersionRepo, pluginReviewRepo, pluginAuditRepo, pluginCommentRepo, pluginRatingRepo,
		pluginFileSvc, pluginValidator, pluginCatalogSvc,
	)
	pluginAuthSvc.SetRegistry(pluginStoreSvc)
	pluginReviewSvc := service.NewPluginReviewService(
		db, pluginRepo, pluginVersionRepo, pluginReviewRepo, pluginCatalogSvc,
	)
	// 插件商店审核结果通知
	pluginReviewSvc.SetNotifier(notifSvc)
	// 4.1 启动无歌词服务
	appCtx, appCancel := context.WithCancel(context.Background())
	defer appCancel()
	// 词库接口调用采集：异步刷盘 + 定时清理 7 天前明细
	apiStatsSvc.Start()
	// 歌词播放量采集：异步批量写入
	lyricPlaySvc.Start()
	// 搜索IP临时文件清理定时任务
	searchIpSvc.StartTempCleaner(appCtx)
	// 每日推荐临时文件清理定时任务
	dailyRecSvc.StartTempCleaner(appCtx)
	// RabbitMQ 断线自动重连
	mq.WatchAndReconnect(appCtx)
	{
		preloadCtx, preloadCancel := context.WithTimeout(context.Background(), 30*time.Second)
		if err := notFoundSvc.PreloadWhitelist(preloadCtx); err != nil {
			logrus.Warnf("preload not_found whitelist: %v", err)
		}
		preloadCancel()
		notFoundSvc.StartWeeklyClearTask(appCtx)
		// 每 5 分钟补齐歌名/封面缺失的无歌词记录
		notFoundSvc.StartBackfillTask(appCtx)
	}
	// 音源账号 Cookie 自动续期
	musicAccountSvc.StartAutoRefresh(appCtx)

	// 4.2 启动 WebSocket Hub
	hub := ws.NewHub(redisClient)
	pluginReviewSvc.SetHub(hub)
	pkg.GoSafe("ws-hub", func() { hub.Run(appCtx) })

	// 注入 hub 给 viewerSvc
	viewerSvc.SetHub(hub)
	// 注入 hub 给 notifSvc
	notifSvc.SetHub(hub)
	// 注入观众列表通知回调给 hub
	hub.SetViewerNotifier(func(room string) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = viewerSvc.NotifyRoom(ctx, room)
	})

	// 注入通知服务（T1~T3 触发点）
	submissionSvc.SetNotifier(notifSvc)
	reviewSvc.SetNotifier(notifSvc)
	revisionSvc.SetNotifier(notifSvc)
	// 90 天历史消息清理
	notifSvc.StartCleanupTask(appCtx)

	// 4.2.1 单副本约束检测：仅作为部署异常告警。真正互斥靠 Redis 租约选主（见下）
	warnIfMultipleInstances(appCtx, redisClient)

	// 启动 QQ 机器人（群内 @ 查询）：多副本会重复回复，因此走租约选主，只有主实例运行
	if cfg.QQBot.Enabled() {
		if cfg.QQBot.SiteURL == "" {
			// 缺失站点地址时机器人发出的所有链接都会错误，直接拒绝启动比静默出错更好
			logrus.Error("QQ bot enabled but QQ_BOT_SITE_URL is empty, refusing to start QQ bot")
		} else {
			qqBot := qqbot.New(cfg.QQBot, searchSvc, dailyRecSvc, latestSongSvc, notFoundSvc, redisClient)
			qqBotElector := infrastructure.NewLeaderElector(redisClient, "qqbot", 0)
			pkg.GoSafe("qqbot", func() {
				qqBotElector.Run(appCtx, func(ctx context.Context) { qqBot.Run(ctx) })
			})
			logrus.Info("QQ bot enabled")
		}
	} else {
		logrus.Info("QQ bot disabled: QQ_BOT_APP_ID / QQ_BOT_CLIENT_SECRET 未配置")
	}

	// 4.3 启动投稿自动拒绝任务
	autoRejectJob := job.NewAutoRejectJob(
		db, subRepo, historyRepo, viewerSvc,
		cfg.Submission.AutoRejectAfter, cfg.Submission.AutoRejectInterval,
	)
	autoRejectJob.SetNotifier(notifSvc) // T4 触发点
	pkg.GoSafe("auto-reject-job", func() { autoRejectJob.Run(appCtx) })

	// 4.3.1 启动审核占用租约清理任务（心跳超时 → 回退待审核）
	reviewLeaseJob := job.NewReviewLeaseJob(
		subRepo, viewerSvc,
		cfg.Submission.ReviewLeaseTTL, cfg.Submission.ReviewLeaseInterval,
	)
	pkg.GoSafe("review-lease-job", func() { reviewLeaseJob.Run(appCtx) })

	// 4.3.2 启动临时 TTML 对象清理任务（投稿保存失败/中断留下的 tg-lyrics/.tmp-* 孤儿）
	tempCleanupJob := job.NewTempObjectCleanupJob(
		fileSvc, pluginFileSvc, job.DefaultTempObjectTTL, job.DefaultTempCleanupInterval,
	)
	pkg.GoSafe("temp-object-cleanup-job", func() { tempCleanupJob.Run(appCtx) })

	// 4.3.3 定时同步检查：每 5 分钟比对远端 commit，有更新自动入队。
	// 同样走租约选主，避免每个副本各打一次 GitHub API
	syncScheduler := job.NewSyncScheduler(syncSvc, job.DefaultSyncCheckInterval)
	syncElector := infrastructure.NewLeaderElector(redisClient, "sync-scheduler", 0)
	pkg.GoSafe("sync-scheduler", func() {
		syncElector.Run(appCtx, func(ctx context.Context) { syncScheduler.Run(ctx) })
	})

	// 4.4 审核员/超级管理员缓存失效订阅（缓存在 service 初始化前已创建）
	// 名单变更通过 Redis 广播到其它副本，避免多副本下撤权最长延迟一个 TTL
	reviewerCache.SubscribeInvalidation(appCtx, redisClient)

	// 5. 初始化 handler
	// 外部触发同步的共享密钥：优先 SYNC_TRIGGER_TOKEN，回落到 SERVICE_TOKEN；
	// 两者都没有时入口直接拒绝
	syncTriggerToken := cfg.SyncTriggerToken
	if syncTriggerToken == "" {
		syncTriggerToken = cfg.ServiceToken
	}
	if syncTriggerToken == "" {
		logrus.Warn("SYNC_TRIGGER_TOKEN / SERVICE_TOKEN 均未配置：POST /api/v1/sync 入口已禁用")
	}
	syncH := handler.NewSyncHandler(syncSvc, syncTriggerToken)
	lyricsH := handler.NewLyricsHandler(lyricsSvc, notFoundSvc, lyricPlaySvc)
	searchH := handler.NewSearchHandler(searchSvc, userSearchSvc, communitySearchSvc)
	batchH := handler.NewBatchHandler(batchSvc)
	statsH := handler.NewStatsHandler(statsSvc)
	apiStatsH := handler.NewAPIStatsHandler(apiStatsSvc)
	indexH := handler.NewIndexHandler(indexSvc)
	nfH := handler.NewNotFoundHandler(notFoundSvc)
	onlineSearchH := handler.NewOnlineSearchHandler(onlineSearchSvc)
	amllAPIH := handler.NewAMLLAPIHandler(amllAPISvc, lyricPlaySvc)
	lyricPlayH := handler.NewLyricPlayHandler(lyricPlaySvc)
	cloudMusicH := handler.NewCloudMusicHandler(cloudMusicSvc)
	qmMusicH := handler.NewQMMusicHandler(qmMusicSvc)
	musicAccountH := handler.NewMusicAccountHandler(musicAccountSvc)
	authH := handler.NewAuthHandler(authSvc, oneClickSvc, reviewerCache, adminCache)
	authGithubH := handler.NewAuthGithubHandler(githubBindSvc, reviewerCache, adminCache)
	migrationH := handler.NewMigrationHandler(migrationSvc)

	// 投稿 handler
	submissionH := handler.NewSubmissionHandler(submissionSvc, reviewerCache, petitionLinkSvc, placeholderLinkSvc)
	reviewH := handler.NewReviewHandler(reviewSvc)
	revisionH := handler.NewRevisionHandler(revisionSvc, reviewerCache, adminCache)
	commentH := handler.NewCommentHandler(submissionSvc)
	uploadH := handler.NewUploadHandler(fileSvc, submissionSvc, githubBindSvc)
	searchIpH := handler.NewSearchIPHandler(searchIpSvc, reviewerCache)
	dailyRecH := handler.NewDailyRecommendationHandler(dailyRecSvc)
	lyricRequestH := handler.NewLyricRequestHandler(lyricRequestSvc)
	petitionLinkH := handler.NewPetitionLinkHandler(petitionLinkSvc, reviewerCache, adminCache)
	lyricPlaceholderH := handler.NewLyricPlaceholderHandler(lyricPlaceholderSvc)
	placeholderLinkH := handler.NewPlaceholderLinkHandler(placeholderLinkSvc, reviewerCache, adminCache)
	validateH := handler.NewValidateHandler(validateSvc)
	latestSongH := handler.NewLatestSongHandler(latestSongSvc)
	adminH := handler.NewAdminHandler(reviewerRepo, reviewerCache, userSearchSvc)
	notifH := handler.NewNotificationHandler(notifSvc)
	announcementH := handler.NewAnnouncementHandler(announcementSvc)
	documentH := handler.NewDocumentHandler(documentSvc, reviewerCache, adminCache)
	recruitmentSvc := service.NewReviewerRecruitmentService(recruitmentRepo)
	recruitmentSvc.SetHub(hub)
	recruitmentSvc.SetTeamSources(reviewerRepo, userSearchSvc)
	recruitmentSvc.SetNotifier(notifSvc)
	submissionSvc.SetReviewerRecruitment(recruitmentSvc)
	reviewSvc.SetReviewerRecruitment(recruitmentSvc)
	recruitmentH := handler.NewReviewerRecruitmentHandler(recruitmentSvc, reviewerCache, adminCache)
	// 招募到期自动结束后广播 WS，登录页不必轮询
	pkg.GoSafe("reviewer-recruitment-tick", func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-appCtx.Done():
				return
			case <-ticker.C:
				if err := recruitmentSvc.Tick(appCtx); err != nil {
					logrus.WithError(err).Warn("reviewer recruitment tick failed")
				}
			}
		}
	})
	userActivityH := handler.NewUserActivityHandler(userActivitySvc)
	userProfileH := handler.NewUserProfileHandler(userProfileSvc)
	userHighlightH := handler.NewUserHighlightHandler(userHighlightSvc)
	userPreferenceH := handler.NewUserPreferenceHandler(userPreferenceSvc)
	userSearchH := handler.NewUserSearchHandler(userSearchSvc)
	userRolesH := handler.NewUserRolesHandler(reviewerCache, adminCache)
	pluginStoreH := handler.NewPluginStoreHandler(
		pluginStoreSvc, pluginFileSvc, pluginCatalogSvc, cfg, reviewerCache, adminCache,
	)
	pluginReviewH := handler.NewPluginReviewHandler(pluginReviewSvc)
	pluginAdminH := handler.NewPluginAdminHandler(pluginStoreSvc)
	pluginAuthH := handler.NewPluginAuthHandler(pluginAuthSvc)
	wsH := handler.NewWSHandler(hub, viewerSvc, reviewerCache, cfg.Casdoor.JWTSecret)

	// SEO：服务端 meta 注入 / sitemap / robots
	seoRepo := repository.NewSeoRepo(db)
	seoSvc := service.NewSeoService(
		cfg, seoRepo, lyricsSvc, documentSvc, pluginStoreSvc, userProfileSvc,
		onlineSearchSvc, submissionSvc, lyricRequestSvc, lyricPlaceholderSvc,
		dailyRecSvc, latestSongSvc,
	)
	seoH := handler.NewSEOHandler(cfg, seoSvc)
	if cfg.SEO.Enabled {
		logrus.Infof("seo: page injection enabled, site=%s static_dir=%s", seoSvc.SiteURL(), cfg.SEO.StaticDir)
	}

	// 6. 启动 HTTP
	r := router.New(router.RouterDeps{
		Sync:            syncH,
		Lyrics:          lyricsH,
		Search:          searchH,
		Batch:           batchH,
		Stats:           statsH,
		Index:           indexH,
		NotFound:        nfH,
		OnlineSearch:    onlineSearchH,
		AMLLAPI:         amllAPIH,
		CloudMusic:      cloudMusicH,
		QMMusic:         qmMusicH,
		Auth:            authH,
		AuthGithub:      authGithubH,
		Migration:       migrationH,
		Submission:      submissionH,
		Review:          reviewH,
		Revision:        revisionH,
		Comment:         commentH,
		Upload:          uploadH,
		SearchIP:        searchIpH,
		DailyRec:        dailyRecH,
		LyricRequest:    lyricRequestH,
		PetitionLink:    petitionLinkH,
		Placeholder:     lyricPlaceholderH,
		PlaceholderLink: placeholderLinkH,
		WS:              wsH,
		Validate:        validateH,
		LatestSong:      latestSongH,
		Admin:           adminH,
		Notification:    notifH,
		Announcement:    announcementH,
		UserActivity:    userActivityH,
		UserProfile:     userProfileH,
		UserHighlight:   userHighlightH,
		UserPreference:  userPreferenceH,
		UserSearch:      userSearchH,
		UserRoles:       userRolesH,
		PluginStore:     pluginStoreH,
		PluginReview:    pluginReviewH,
		PluginAdmin:     pluginAdminH,
		Document:        documentH,
		Recruitment:     recruitmentH,
		SEO:             seoH,
		APIStats:        apiStatsH,
		APIStatsSvc:     apiStatsSvc,
		LyricPlay:       lyricPlayH,
		MusicAccount:    musicAccountH,
		PluginAuth:      pluginAuthH,

		ReviewerCache: reviewerCache,
		AdminCache:    adminCache,
		LoginRisk:     loginRiskSvc,
		JWTSecret:     cfg.Casdoor.JWTSecret,
		ServiceToken:  cfg.ServiceToken,
		Redis:         redisClient,
	})

	srv := &http.Server{
		Addr:              ":" + cfg.HTTP.Port,
		Handler:           r,
		ReadTimeout:       30 * time.Second,
		ReadHeaderTimeout: 10 * time.Second,
		WriteTimeout:      5 * time.Minute,
		IdleTimeout:       120 * time.Second,
	}

	// 7. 优雅关闭
	go func() {
		logrus.Infof("http server listening on :%s", cfg.HTTP.Port)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logrus.Fatalf("listen: %v", err)
		}
	}()

	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit
	appCancel()
	logrus.Info("shutting down server...")

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := srv.Shutdown(ctx); err != nil {
		logrus.Errorf("server shutdown: %v", err)
	}
	// HTTP 请求已排空，刷完调用统计与播放量缓冲区后再关数据库
	apiStatsSvc.Close()
	lyricPlaySvc.Close()
	if db != nil {
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	}
	if redisClient != nil {
		_ = redisClient.Close()
	}
	logrus.Info("server exited")
}
