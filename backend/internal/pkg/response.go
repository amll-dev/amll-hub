package pkg

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

// Response 统一 JSON 响应
type Response struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

// OK 成功响应
func OK(c *gin.Context, data any) {
	c.JSON(http.StatusOK, Response{
		Code:    http.StatusOK,
		Message: "success",
		Data:    NormalizeResourceURLs(data),
	})
}

// OKWithMsg 自定义 message 的成功响应
func OKWithMsg(c *gin.Context, data any, message string) {
	c.JSON(http.StatusOK, Response{
		Code:    http.StatusOK,
		Message: message,
		Data:    NormalizeResourceURLs(data),
	})
}

// 业务错误码：需要前端按「原因」分支、而不是按文案分支时使用。
// 文案随时会改，文案判断会在改字之后静默失效。
const (
	// CodeCaptchaFailed 人机验证未通过：前端据此保留验证码弹窗让用户重试
	CodeCaptchaFailed = 4001
	// 一键登录业务码：前端据此决定回退文案与是否隐藏入口
	CodeOneClickInvalidToken = 4101
	CodeOneClickUserNotFound = 4102
	CodeOneClickMfaRequired  = 4103
	CodeOneClickDisabled     = 4104
	CodeOneClickRateLimited  = 4105
	// 一键登录签发的注册票据失效 / 过期
	CodeOneClickSignupTicketInvalid = 4106
)

// FailWithData 失败响应（附带结构化数据，供前端按需读取）
func FailWithData(c *gin.Context, httpCode, code int, message string, data any) {
	c.JSON(httpCode, Response{
		Code:    code,
		Message: message,
		Data:    data,
	})
}

// 失败响应
func Fail(c *gin.Context, httpCode, code int, message string) {
	c.JSON(httpCode, Response{
		Code:    code,
		Message: message,
	})
}

// BadRequest 400
func BadRequest(c *gin.Context, message string) {
	Fail(c, http.StatusBadRequest, http.StatusBadRequest, message)
}

// Unauthorized 401 未登录
func Unauthorized(c *gin.Context) {
	Fail(c, http.StatusUnauthorized, http.StatusUnauthorized, "未登录")
}

// Forbidden 403 无权限
func Forbidden(c *gin.Context) {
	Fail(c, http.StatusForbidden, http.StatusForbidden, "无权限")
}

// NotFound 404
func NotFound(c *gin.Context, message string) {
	Fail(c, http.StatusNotFound, http.StatusNotFound, message)
}

// InternalError 500
func InternalError(c *gin.Context, message string) {
	Fail(c, http.StatusInternalServerError, http.StatusInternalServerError, message)
}
