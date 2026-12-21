package service

import (
	"errors"
	"unicode/utf8"
)

// upstreamErrBodyLimit 上游响应体拼进 error 时的最大字节数。
// 上游正常返回几百字节 JSON；但网关 502 / HTML 错误页可能是 MB 级，
// 而这类 error 会被 logrus.WithError 打成一条日志 —— 按条数轮转的话
// 一条就能吃掉整个文件配额，后续日志全被挤掉。
const upstreamErrBodyLimit = 512

// truncateBody 截断上游响应体（仅用于拼进 error）。
// 按 UTF-8 rune 边界回退，避免把中文错误页截出半个字符。
func truncateBody(b []byte, limit int) string {
	if len(b) <= limit {
		return string(b)
	}
	cut := limit
	for cut > 0 && !utf8.RuneStart(b[cut]) {
		cut--
	}
	return string(b[:cut]) + "...(truncated)"
}

// 通用typed error

// ErrAccountLocked 账户被锁定（登录失败次数过多）
var ErrAccountLocked = errors.New("account locked")

// ErrInvalidCredentials 用户名或密码错误 / 验证码错误
var ErrInvalidCredentials = errors.New("invalid credentials")

// ErrInvalidCode 验证码错误
var ErrInvalidCode = errors.New("invalid verification code")

// ErrMfaChallengeExpired MFA 验证会话已过期，需要重新登录
var ErrMfaChallengeExpired = errors.New("mfa challenge expired")

// ErrMfaTooManyAttempts MFA 验证失败次数过多
var ErrMfaTooManyAttempts = errors.New("too many mfa attempts")

// ErrMfaMethodUnavailable 请求的 MFA 因子不可用
var ErrMfaMethodUnavailable = errors.New("mfa method unavailable")

// ErrMfaSetupRequired 组织要求先绑定 MFA
var ErrMfaSetupRequired = errors.New("mfa setup required")

// ErrMfaOperationFailed MFA 管理操作被 Casdoor 拒绝
var ErrMfaOperationFailed = errors.New("mfa operation failed")

// ErrMfaSetupDisabled 二次认证新开启已暂时关闭
var ErrMfaSetupDisabled = errors.New("mfa setup disabled")

// ErrPasswordUpdateRequired 登录前需要先修改密码
var ErrPasswordUpdateRequired = errors.New("password update required")

// ErrCodeExpired 验证码已失效（已被使用或已过期，需重新获取）
var ErrCodeExpired = errors.New("verification code expired")

// ErrSendCodeCooldown 验证码发送冷却中
var ErrSendCodeCooldown = errors.New("send code cooldown")

// ErrUserAlreadyExists 用户名/邮箱已存在
var ErrUserAlreadyExists = errors.New("user already exists")

// ErrUserNotFound 用户不存在（用于找回密码等场景）
var ErrUserNotFound = errors.New("user not found")

// ErrInvalidInput 输入参数非法（业务层校验失败）
var ErrInvalidInput = errors.New("invalid input")

// ErrAvatarTooLarge 头像超过大小上限
var ErrAvatarTooLarge = errors.New("avatar too large")

// ErrAvatarFormatUnsupported 头像格式不在白名单内（SVG 等）
var ErrAvatarFormatUnsupported = errors.New("avatar format unsupported")

// ErrUpstreamUnavailable 上游服务不可用或返回错误
// 用于 NCM API / Meilisearch / GitHub API / 在线搜索 provider 等外部依赖失败
var ErrUpstreamUnavailable = errors.New("upstream unavailable")

// ErrNotFound 通用未找到（service 层未提供更具体类型时使用）
var ErrNotFound = errors.New("not found")

// ErrNoPlayableURL 上游不返回可播放直链
var ErrNoPlayableURL = errors.New("no playable url")

// ErrQMCredentialExpired QM登录凭据失效且续期失败
var ErrQMCredentialExpired = errors.New("qm credential expired")

// 身份验证模块

// ErrIdentityNotVerified 未通过身份验证（或凭证已过期）
var ErrIdentityNotVerified = errors.New("identity not verified")

// ErrIdentityLocked 身份验证失败次数过多，暂时锁定
var ErrIdentityLocked = errors.New("identity verify locked")

// ErrIdentityMethodUnavailable 该验证方式不可用（如未绑定手机 / 邮箱）
var ErrIdentityMethodUnavailable = errors.New("identity method unavailable")

// ErrCasdoorCredentialMissing 缺少 Casdoor 用户身份凭证（access token / session），
// 通常是登录时间太久、缓存已过期，需要重新登录
var ErrCasdoorCredentialMissing = errors.New("casdoor credential missing")

// ErrCaptchaFailed 人机验证未通过（Casdoor 侧 Turing test failed）
var ErrCaptchaFailed = errors.New("captcha failed")

// ErrInvalidPhone 手机号格式不被上游接受（缺少区号 / 无法解析）
var ErrInvalidPhone = errors.New("invalid phone number")

// ErrProviderNotConfigured Casdoor 应用未配置对应的邮件 / 短信 provider
var ErrProviderNotConfigured = errors.New("provider not configured")

// ErrCasdoorPermissionDenied Casdoor 拒绝了应用身份的操作（Unauthorized operation）。
var ErrCasdoorPermissionDenied = errors.New("casdoor permission denied")

// ErrDestLookupFailed Casdoor 侧按目标地址反查用户失败。
var ErrDestLookupFailed = errors.New("destination lookup failed")

// 扫码登录模块

// ErrQRTicketExpired 扫码登录票据已过期或已被使用
var ErrQRTicketExpired = errors.New("qr ticket expired")

// ErrQRTicketAlreadyScanned 票据已被其他用户扫码，等待本人确认
var ErrQRTicketAlreadyScanned = errors.New("qr ticket already scanned by another user")

// 投稿模块

// ErrSubmissionNotFound 投稿不存在
var ErrSubmissionNotFound = errors.New("submission not found")

// ErrMissingFile 缺少文件
var ErrMissingFile = errors.New("missing file")

// ErrFileNotFound 文件不存在
var ErrFileNotFound = errors.New("file not found in object storage")

// ErrInvalidStatus 投稿状态不允许该操作
var ErrInvalidStatus = errors.New("invalid submission status for this action")

// ErrForbidden 无权操作该投稿
var ErrForbidden = errors.New("forbidden")

// ErrMissingUnrearrangedReason 勾选了「未重排歌词」但没填原因（原因强制必填）
var ErrMissingUnrearrangedReason = errors.New("missing unrearranged reason")

// ErrMissingRevisionTarget 修正投稿未选择要修正的原歌词
var ErrMissingRevisionTarget = errors.New("missing revision target")

// ErrTooManyAudios 单个投稿的音频附件数量超过上限
var ErrTooManyAudios = errors.New("too many audio attachments")

// 歌词/索引模块

// ErrLyricNotFound 歌词未找到
var ErrLyricNotFound = errors.New("lyric not found")

// ErrIndexNotFound 索引文件未找到
var ErrIndexNotFound = errors.New("index file not found")

// 未找到上报模块

// ErrInvalidParameter 参数错误
var ErrInvalidParameter = errors.New("invalid parameter")

// 每日推荐模块

// ErrDailyRecNotFound 每日推荐未找到
var ErrDailyRecNotFound = errors.New("daily recommendation not found")

// 搜索IP模块

// ErrImageNotFound 图片未找到
var ErrImageNotFound = errors.New("search ip image not found")

// 消息中心模块

// ErrNotificationNotFound 消息不存在或不属于当前用户
var ErrNotificationNotFound = errors.New("notification not found")

// 系统公告模块

// ErrAnnouncementNotFound 公告不存在
var ErrAnnouncementNotFound = errors.New("announcement not found")

// 文档模块

// ErrDocumentNotFound 文档不存在（草稿对无权限者同样返回该错误，避免泄露存在性）
var ErrDocumentNotFound = errors.New("document not found")

// ErrDocumentRevisionNotFound 文档版本不存在
var ErrDocumentRevisionNotFound = errors.New("document revision not found")

// ErrDocumentSlugTaken 文档 slug 已被占用
var ErrDocumentSlugTaken = errors.New("document slug taken")

// GitHub 登录/绑定模块

// ErrGithubOAuthDisabled 未配置 GitHub OAuth（client_id / client_secret 缺失）
var ErrGithubOAuthDisabled = errors.New("github oauth disabled")

// ErrOAuthStateInvalid OAuth state 无效或已过期（可能是伪造/重放）
var ErrOAuthStateInvalid = errors.New("github oauth state invalid")

// ErrBindTokenExpired 绑定令牌已过期，需重新发起 GitHub 授权
var ErrBindTokenExpired = errors.New("github bind token expired")

// ErrAccountAlreadyBound 该站点账号已绑定其他 GitHub
var ErrAccountAlreadyBound = errors.New("account already bound to another github")

// ErrGithubAlreadyBound 该 GitHub 账号已被其他站点账号绑定
var ErrGithubAlreadyBound = errors.New("github already bound to another account")

// ErrNotBound 当前用户尚未绑定 GitHub
var ErrNotBound = errors.New("github not bound")

// 投稿数据迁移模块

// ErrMigrationInProgress 已有进行中的迁移任务
var ErrMigrationInProgress = errors.New("migration already in progress")

// ErrMigrationTaskNotFound 迁移任务不存在或不属于当前用户
var ErrMigrationTaskNotFound = errors.New("migration task not found")

// 插件设备码授权模块

// ErrPluginAuthCodeExpired 插件授权码不存在或已过期
var ErrPluginAuthCodeExpired = errors.New("plugin auth code expired")

// ErrPluginAuthCodeHandled 插件授权码已被授权或拒绝
var ErrPluginAuthCodeHandled = errors.New("plugin auth code already handled")

// ErrPluginAuthNotFound 插件授权记录不存在或已撤销
var ErrPluginAuthNotFound = errors.New("plugin authorization not found")

// ErrPluginTokenInvalid 插件令牌无效或已撤销
var ErrPluginTokenInvalid = errors.New("plugin token invalid")
