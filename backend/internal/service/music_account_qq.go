package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	logrus "github.com/sirupsen/logrus"
)

const (
	qqWebUA      = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
	qqFcgUA      = "QQMusic 14090008(android 15)"
	qqMusicuURL  = "https://u.y.qq.com/cgi-bin/musicu.fcg"
	qqLoginRefer = "https://xui.ptlogin2.qq.com/"
	qqWxRefer    = "https://open.weixin.qq.com/"
	qqWxAppID    = "wx48db31d50e334801"
)

var (
	qqWxUUIDQuoteRe = regexp.MustCompile(`uuid=([^"]+)"`)
	qqWxUUIDBareRe  = regexp.MustCompile(`uuid=([a-zA-Z0-9_-]+)`)
	qqUUIDRe        = regexp.MustCompile(`^[a-zA-Z0-9_-]+$`)
	qqPtuiCBRe      = regexp.MustCompile(`ptuiCB\((.*?)\)`)
	qqPtuiArgRe     = regexp.MustCompile(`'((?:\\.|[^'])*)'`)
	qqWxErrRe       = regexp.MustCompile(`window\.wx_errcode=(\d+);window\.wx_code='([^']*)'`)
	qqCodeQueryRe   = regexp.MustCompile(`[?&]code=([^&]+)`)
	qqUinQueryRe    = regexp.MustCompile(`[?&]uin=([^&]+)`)
)

type qqRawAPIError struct {
	Module string
	Method string
	Outer  int
	Inner  int
}

func (e *qqRawAPIError) Error() string {
	if e.Inner != 0 {
		return fmt.Sprintf("qm %s.%s 返回异常 inner=%d", e.Module, e.Method, e.Inner)
	}
	if e.Outer != 0 {
		return fmt.Sprintf("qm %s.%s 返回异常 outer=%d", e.Module, e.Method, e.Outer)
	}
	return fmt.Sprintf("qm %s.%s 响应为空", e.Module, e.Method)
}

func isQQAuthError(err error) bool {
	var apiErr *qqRawAPIError
	if errors.As(err, &apiErr) {
		return apiErr.Inner == 1000 || apiErr.Inner == 2001
	}
	return false
}

func parseCookieHeader(raw string) map[string]string {
	out := make(map[string]string)
	for _, item := range strings.Split(raw, ";") {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		k, v, ok := strings.Cut(item, "=")
		if !ok {
			continue
		}
		k = strings.TrimSpace(k)
		v = strings.TrimSpace(v)
		if k != "" {
			out[k] = v
		}
	}
	return out
}

func cookieMapToString(cookies map[string]string) string {
	parts := make([]string, 0, len(cookies))
	for k, v := range cookies {
		if strings.TrimSpace(k) == "" || strings.TrimSpace(v) == "" {
			continue
		}
		parts = append(parts, k+"="+v)
	}
	return strings.Join(parts, "; ")
}

func extractSetCookies(resp *http.Response, existing map[string]string) map[string]string {
	out := make(map[string]string, len(existing))
	for k, v := range existing {
		out[k] = v
	}
	for _, c := range resp.Cookies() {
		if c.Name != "" && c.Value != "" {
			out[c.Name] = c.Value
		}
	}
	return out
}

func qqHash33(s string, seed uint32) uint32 {
	h := seed
	for _, r := range s {
		h = ((h << 5) + h + uint32(r)) & 0xffffffff
	}
	return h & 0x7fffffff
}

func decodeJSONMap(data []byte) (map[string]any, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var out map[string]any
	if err := dec.Decode(&out); err != nil {
		return nil, err
	}
	return out, nil
}

func jsonMapString(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	v, ok := m[key]
	if !ok || v == nil {
		return ""
	}
	switch t := v.(type) {
	case string:
		return strings.TrimSpace(t)
	case json.Number:
		return t.String()
	case float64:
		return strconv.FormatFloat(t, 'f', -1, 64)
	case bool:
		return strconv.FormatBool(t)
	default:
		return strings.TrimSpace(fmt.Sprint(t))
	}
}

func jsonMapInt64(m map[string]any, key string) int64 {
	raw := jsonMapString(m, key)
	if raw == "" {
		return 0
	}
	if n, err := strconv.ParseInt(raw, 10, 64); err == nil {
		return n
	}
	if f, err := strconv.ParseFloat(raw, 64); err == nil {
		return int64(f)
	}
	return 0
}

func qqNumber(v any) (float64, bool) {
	switch n := v.(type) {
	case json.Number:
		f, err := n.Float64()
		return f, err == nil
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(n), 64)
		return f, err == nil
	default:
		return toFloat(v)
	}
}

func normalizeQQVip(data map[string]any) (bool, int) {
	if data == nil {
		return false, 0
	}
	identity, _ := data["identity"].(map[string]any)
	userinfo, _ := data["userinfo"].(map[string]any)

	isVip := false
	if v, ok := qqNumber(data["svip"]); ok && v > 0 {
		isVip = true
	}
	if !isVip && identity != nil {
		for _, key := range []string{
			"vip", "HugeVip", "huge_vip", "ExpVip", "exp_vip",
			"GroupVipFlag", "group_vip_flag", "CPLoverFlag", "cp_lover_flag",
		} {
			if v, ok := qqNumber(identity[key]); ok && v > 0 {
				isVip = true
				break
			}
		}
	}

	level := 0
	if identity != nil {
		if v, ok := qqNumber(identity["level"]); ok {
			level = int(v)
		}
	}
	if level == 0 && userinfo != nil {
		if v, ok := qqNumber(userinfo["music_level"]); ok {
			level = int(v)
		}
	}
	return isVip, level
}

func normalizeQQMusicCookieForLogin(raw string) (string, error) {
	cookies := parseCookieHeader(raw)
	if strings.TrimSpace(firstNonEmptyText(cookies["qm_keyst"], cookies["qqmusic_key"])) == "" {
		return "", errors.New("cookie 中缺少 qm_keyst 或 qqmusic_key")
	}
	uin := strings.TrimPrefix(strings.TrimSpace(firstNonEmptyText(
		cookies["qm_str_musicid"], cookies["uin"], cookies["wxuin"], cookies["p_uin"],
	)), "o")
	if uin == "" || uin == "0" {
		return "", errors.New("cookie 中缺少账号 uin")
	}
	return cookieMapToString(cookies), nil
}

// qqRawCall 发送一次 QQ 音乐 fcg 请求，返回 request.data 数据段
func (s *MusicAccountService) qqRawCall(
	ctx context.Context,
	cookieStr, module, method string,
	param any,
	extraComm map[string]any,
) (map[string]any, error) {
	cookies := parseCookieHeader(cookieStr)
	musicKey := firstNonEmptyText(cookies["qm_keyst"], cookies["qqmusic_key"])
	uin := strings.TrimPrefix(firstNonEmptyText(
		cookies["qm_str_musicid"], cookies["uin"], cookies["wxuin"], cookies["p_uin"],
	), "o")

	comm := map[string]any{
		"ct":        11,
		"cv":        14090008,
		"v":         14090008,
		"chid":      "10003505",
		"os_ver":    "15",
		"phonetype": "24122RKC7C",
		"tmeAppID":  "qqmusic",
		"nettype":   "NETWORK_WIFI",
		"udid":      "0",
		"OpenUDID":  "0",
		"QIMEI36":   "0",
		"uin":       "0",
	}
	if musicKey != "" {
		loginType := 2
		if rawType := strings.TrimSpace(cookies["tmeLoginType"]); rawType != "" {
			if n, err := strconv.Atoi(rawType); err == nil && n != 0 {
				loginType = n
			}
		} else if strings.HasPrefix(musicKey, "W_X") {
			loginType = 1
		}
		comm["authst"] = musicKey
		comm["tmeLoginType"] = loginType
		if uin != "" && uin != "0" {
			comm["uin"] = uin
			comm["qq"] = uin
		}
	}
	for k, v := range extraComm {
		comm[k] = v
	}

	cookieHeader := strings.TrimSpace(cookieStr)
	if cookieHeader == "" || musicKey == "" {
		cookieHeader = "tmeLoginType=-1;"
	}

	body := map[string]any{
		"comm": comm,
		"request": map[string]any{
			"module": module,
			"method": method,
			"param":  param,
		},
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, qqMusicuURL, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", qqFcgUA)
	req.Header.Set("Referer", "https://y.qq.com")
	req.Header.Set("Cookie", cookieHeader)

	resp, err := s.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	rawBody, err := io.ReadAll(io.LimitReader(resp.Body, 10<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, fmt.Errorf("QM 接口 HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(rawBody)))
	}

	var env struct {
		Code    int `json:"code"`
		Request *struct {
			Code int             `json:"code"`
			Data json.RawMessage `json:"data"`
		} `json:"request"`
	}
	if err := json.Unmarshal(rawBody, &env); err != nil {
		return nil, fmt.Errorf("解析 QM 响应失败: %w", err)
	}
	if env.Code != 0 || env.Request == nil {
		return nil, &qqRawAPIError{Module: module, Method: method, Outer: env.Code}
	}
	if env.Request.Code != 0 {
		return nil, &qqRawAPIError{Module: module, Method: method, Inner: env.Request.Code}
	}
	return decodeJSONMap(env.Request.Data)
}

func (s *MusicAccountService) qqFetchProfile(ctx context.Context, cookieStr string, allowRefresh bool) (*MusicAccountProfile, error) {
	profile, authFailed, err := s.qqFetchProfileOnce(ctx, cookieStr)
	if err != nil || profile != nil || !authFailed || !allowRefresh || s.qm == nil {
		return profile, err
	}

	// 参考 SPlayer Next：命中登录失效码（1000/2001）时自动续期一次后重试
	if rerr := s.qm.RefreshCredential(ctx); rerr != nil {
		logrus.WithError(rerr).Warn("qm credential refresh failed")
		return nil, nil
	}
	fresh := s.qm.Credential()
	if strings.TrimSpace(fresh) == "" || fresh == cookieStr {
		return nil, nil
	}
	logrus.Info("qm credential refreshed while checking account status")
	profile, _, err = s.qqFetchProfileOnce(ctx, fresh)
	return profile, err
}

func (s *MusicAccountService) qqFetchProfileOnce(ctx context.Context, cookieStr string) (*MusicAccountProfile, bool, error) {
	cookies := parseCookieHeader(cookieStr)
	musicKey := firstNonEmptyText(cookies["qm_keyst"], cookies["qqmusic_key"])
	uin := strings.TrimPrefix(firstNonEmptyText(
		cookies["qm_str_musicid"], cookies["uin"], cookies["wxuin"], cookies["p_uin"],
	), "o")
	if musicKey == "" || uin == "" || uin == "0" {
		return nil, false, nil
	}

	extra := map[string]any{}
	if uid, sid, userip, ok := s.qqFetchSession(ctx, cookieStr, uin); ok {
		extra["uid"] = uid
		extra["sid"] = sid
		extra["userip"] = userip
	}

	var info map[string]any
	var infoErr error
	if data, err := s.qqRawCall(ctx, cookieStr, "music.UserInfo.userInfoServer", "GetLoginUserInfo", map[string]any{}, extra); err != nil {
		infoErr = err
	} else if m, ok := data["info"].(map[string]any); ok {
		info = m
	}

	var vipData map[string]any
	var vipErr error
	if data, err := s.qqRawCall(ctx, cookieStr, "VipLogin.VipLoginInter", "vip_login_base", map[string]any{}, extra); err != nil {
		vipErr = err
	} else {
		vipData = data
	}

	hasCreator := false
	if info != nil {
		hasCreator = firstNonEmptyText(jsonMapString(info, "nick"), jsonMapString(info, "nickname"),
			jsonMapString(info, "name"), jsonMapString(info, "logo")) != ""
	}
	if !hasCreator && vipData == nil {
		if isQQAuthError(infoErr) || isQQAuthError(vipErr) {
			return nil, true, nil
		}
		if infoErr != nil && vipErr != nil {
			return nil, false, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, infoErr)
		}
		return nil, false, nil
	}

	nickname := ""
	avatar := ""
	if info != nil {
		nickname = firstNonEmptyText(jsonMapString(info, "nick"), jsonMapString(info, "nickname"), jsonMapString(info, "name"))
		avatar = firstNonEmptyText(jsonMapString(info, "logo"), jsonMapString(info, "headpic"))
	}
	avatar = strings.Replace(avatar, "http://", "https://", 1)
	isVip, vipLevel := normalizeQQVip(vipData)
	return &MusicAccountProfile{
		UserID:    uin,
		Nickname:  nickname,
		AvatarURL: avatar,
		IsVIP:     isVip,
		VIPLevel:  vipLevel,
	}, false, nil
}

func (s *MusicAccountService) qqFetchSession(ctx context.Context, cookieStr, uin string) (uid, sid, userip string, ok bool) {
	uinNum, _ := strconv.ParseInt(uin, 10, 64)
	data, err := s.qqRawCall(ctx, cookieStr, "music.getSession.session", "GetSession", map[string]any{
		"caller": 0,
		"uid":    uinNum,
		"vkey":   0,
	}, nil)
	if err != nil {
		return "", "", "", false
	}
	sess, _ := data["session"].(map[string]any)
	if sess == nil {
		return "", "", "", false
	}
	uid = jsonMapString(sess, "uid")
	sid = jsonMapString(sess, "sid")
	userip = jsonMapString(sess, "userip")
	if uid == "" {
		return "", "", "", false
	}
	return uid, sid, userip, true
}

func (s *MusicAccountService) qqCreateQR(ctx context.Context, loginType string) (*MusicQRCode, error) {
	if loginType == musicLoginTypeWX {
		key, content, err := s.qqCreateWXQR(ctx)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
		}
		return &MusicQRCode{Key: key, Content: content, LoginType: loginType}, nil
	}
	key, content, err := s.qqCreateQQQR(ctx)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}
	return &MusicQRCode{Key: key, Content: content, LoginType: loginType}, nil
}

func (s *MusicAccountService) qqCreateQQQR(ctx context.Context) (string, string, error) {
	qrURL := fmt.Sprintf(
		"https://ssl.ptlogin2.qq.com/ptqrshow?appid=716027609&e=2&l=M&s=3&d=72&v=4&t=%d&daid=383&pt_3rd_aid=100497308",
		time.Now().UnixNano(),
	)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, qrURL, nil)
	if err != nil {
		return "", "", err
	}
	req.Header.Set("Referer", qqLoginRefer)
	req.Header.Set("User-Agent", qqWebUA)

	resp, err := s.http.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", "", fmt.Errorf("获取 QQ 登录二维码失败: HTTP %d", resp.StatusCode)
	}

	img, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return "", "", err
	}
	qrsig := ""
	for _, c := range resp.Cookies() {
		if c.Name == "qrsig" {
			qrsig = c.Value
		}
	}
	if strings.TrimSpace(qrsig) == "" {
		return "", "", errors.New("未能获取到 QQ 登录 qrsig")
	}
	return qrsig, "data:image/png;base64," + base64.StdEncoding.EncodeToString(img), nil
}

func (s *MusicAccountService) qqCreateWXQR(ctx context.Context) (string, string, error) {
	params := url.Values{}
	params.Set("appid", qqWxAppID)
	params.Set("redirect_uri", "https://y.qq.com/portal/wx_redirect.html?login_type=2&surl=https://y.qq.com/")
	params.Set("response_type", "code")
	params.Set("scope", "snsapi_login")
	params.Set("state", "STATE")
	params.Set("href", "https://y.qq.com/mediastyle/music_v17/src/css/popup_wechat.css#wechat_redirect")

	pageURL := "https://open.weixin.qq.com/connect/qrconnect?" + params.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, pageURL, nil)
	if err != nil {
		return "", "", err
	}
	req.Header.Set("User-Agent", qqWebUA)
	resp, err := s.http.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", "", fmt.Errorf("获取微信登录页面失败: HTTP %d", resp.StatusCode)
	}
	html, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return "", "", err
	}

	uuidStr := ""
	if m := qqWxUUIDQuoteRe.FindStringSubmatch(string(html)); len(m) > 1 {
		uuidStr = m[1]
	}
	if !qqUUIDRe.MatchString(uuidStr) {
		uuidStr = ""
		if m := qqWxUUIDBareRe.FindStringSubmatch(string(html)); len(m) > 1 {
			uuidStr = m[1]
		}
	}
	if !qqUUIDRe.MatchString(uuidStr) {
		return "", "", errors.New("获取微信登录二维码 uuid 失败")
	}

	qrReq, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://open.weixin.qq.com/connect/qrcode/"+uuidStr, nil)
	if err != nil {
		return "", "", err
	}
	qrReq.Header.Set("Referer", "https://open.weixin.qq.com/connect/qrconnect")
	qrReq.Header.Set("User-Agent", qqWebUA)
	qrResp, err := s.http.Do(qrReq)
	if err != nil {
		return "", "", err
	}
	defer qrResp.Body.Close()
	if qrResp.StatusCode != http.StatusOK {
		return "", "", fmt.Errorf("获取微信登录二维码图片失败: HTTP %d", qrResp.StatusCode)
	}
	img, err := io.ReadAll(io.LimitReader(qrResp.Body, 2<<20))
	if err != nil {
		return "", "", err
	}
	return uuidStr, "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(img), nil
}

func (s *MusicAccountService) qqCheckQR(ctx context.Context, loginType, key string) (*MusicQRCheckResult, string, error) {
	if loginType == musicLoginTypeWX {
		return s.qqCheckWXQR(ctx, key)
	}
	return s.qqCheckQQQR(ctx, key)
}

func (s *MusicAccountService) qqCheckQQQR(ctx context.Context, key string) (*MusicQRCheckResult, string, error) {
	ptqrtoken := qqHash33(key, 0)
	query := url.Values{}
	query.Set("u1", "https://graph.qq.com/oauth2.0/login_jump")
	query.Set("ptqrtoken", strconv.FormatUint(uint64(ptqrtoken), 10))
	query.Set("ptredirect", "0")
	query.Set("h", "1")
	query.Set("t", "1")
	query.Set("g", "1")
	query.Set("from_ui", "1")
	query.Set("ptlang", "2052")
	query.Set("action", fmt.Sprintf("0-0-%d", time.Now().UnixMilli()))
	query.Set("js_ver", "20102616")
	query.Set("js_type", "1")
	query.Set("pt_uistyle", "40")
	query.Set("aid", "716027609")
	query.Set("daid", "383")
	query.Set("pt_3rd_aid", "100497308")
	query.Set("has_onekey", "1")

	checkURL := "https://ssl.ptlogin2.qq.com/ptqrlogin?" + query.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, checkURL, nil)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("Referer", qqLoginRefer)
	req.Header.Set("Cookie", "qrsig="+key+";")
	req.Header.Set("User-Agent", qqWebUA)

	resp, err := s.http.Do(req)
	if err != nil {
		return nil, "", fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}
	defer resp.Body.Close()

	textBytes, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, "", fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}
	match := qqPtuiCBRe.FindStringSubmatch(string(textBytes))
	if len(match) < 2 {
		return &MusicQRCheckResult{State: musicQRStateWaiting}, "", nil
	}
	argMatches := qqPtuiArgRe.FindAllStringSubmatch(match[1], -1)
	args := make([]string, 0, len(argMatches))
	for _, am := range argMatches {
		if len(am) > 1 {
			args = append(args, strings.ReplaceAll(am[1], `\'`, `'`))
		}
	}
	if len(args) == 0 {
		return &MusicQRCheckResult{State: musicQRStateWaiting}, "", nil
	}

	nickname := ""
	if len(args) > 5 {
		nickname = args[5]
	}
	switch args[0] {
	case "65":
		return &MusicQRCheckResult{State: musicQRStateExpired}, "", nil
	case "67":
		return &MusicQRCheckResult{
			State:    musicQRStateScanned,
			Nickname: nickname,
		}, "", nil
	case "0":
		if len(args) < 3 || !strings.HasPrefix(args[2], "http") {
			return nil, "", fmt.Errorf("%w: QQ 登录响应缺少有效跳转链接", ErrUpstreamUnavailable)
		}
		initialCookies := extractSetCookies(resp, map[string]string{"qrsig": key})
		return s.qqCompleteQQLogin(ctx, args[2], initialCookies, nickname)
	default:
		return &MusicQRCheckResult{State: musicQRStateWaiting}, "", nil
	}
}

func (s *MusicAccountService) qqCompleteQQLogin(
	ctx context.Context,
	jumpURL string,
	initialCookies map[string]string,
	fallbackNickname string,
) (*MusicQRCheckResult, string, error) {
	checkReq, err := http.NewRequestWithContext(ctx, http.MethodGet, jumpURL, nil)
	if err != nil {
		return nil, "", err
	}
	checkReq.Header.Set("Referer", qqLoginRefer)
	checkReq.Header.Set("Cookie", cookieMapToString(initialCookies))
	checkReq.Header.Set("User-Agent", qqWebUA)

	checkResp, err := s.redirectHTTP.Do(checkReq)
	if err != nil {
		return nil, "", fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}
	sessionCookies := extractSetCookies(checkResp, initialCookies)
	_, _ = io.Copy(io.Discard, io.LimitReader(checkResp.Body, 1<<20))
	checkResp.Body.Close()

	pSkey := firstNonEmptyText(
		sessionCookies["p_skey"], sessionCookies["p_sKey"], sessionCookies["skey"], sessionCookies["pskey"],
	)
	if pSkey == "" {
		logrus.WithField("status", checkResp.StatusCode).Warn("qm login: check_sig 未提取到 p_skey")
		return nil, "", fmt.Errorf("%w: 获取 QQ 授权 p_skey 失败", ErrUpstreamUnavailable)
	}

	authForm := url.Values{}
	authForm.Set("response_type", "code")
	authForm.Set("client_id", "100497308")
	authForm.Set("redirect_uri", "https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https://y.qq.com/")
	authForm.Set("scope", "get_user_info,get_app_friends")
	authForm.Set("state", "state")
	authForm.Set("switch", "")
	authForm.Set("from_ptlogin", "1")
	authForm.Set("src", "1")
	authForm.Set("update_auth", "1")
	authForm.Set("openapi", "1010_1030")
	authForm.Set("g_tk", strconv.FormatUint(uint64(qqHash33(pSkey, 5381)), 10))
	authForm.Set("auth_time", strconv.FormatInt(time.Now().UnixMilli(), 10))
	authForm.Set("ui", uuid.NewString())

	authReq, err := http.NewRequestWithContext(
		ctx,
		http.MethodPost,
		"https://graph.qq.com/oauth2.0/authorize",
		strings.NewReader(authForm.Encode()),
	)
	if err != nil {
		return nil, "", err
	}
	authReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	authReq.Header.Set("Referer", qqLoginRefer)
	authReq.Header.Set("Cookie", cookieMapToString(sessionCookies))
	authReq.Header.Set("User-Agent", qqWebUA)

	authResp, err := s.redirectHTTP.Do(authReq)
	if err != nil {
		return nil, "", fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}
	location := authResp.Header.Get("Location")
	_, _ = io.Copy(io.Discard, io.LimitReader(authResp.Body, 1<<20))
	authResp.Body.Close()

	code := ""
	if locURL, err := url.Parse(location); err == nil {
		code = locURL.Query().Get("code")
	}
	if code == "" {
		if m := qqCodeQueryRe.FindStringSubmatch(location); len(m) > 1 {
			code = m[1]
		}
	}
	if code == "" {
		logrus.WithField("location", location).Warn("qm login: authorize 未返回 code")
		return nil, "", fmt.Errorf("%w: 获取 QQ 授权 code 失败", ErrUpstreamUnavailable)
	}

	cred, err := s.qqLoginExchange(ctx, "QQConnectLogin.LoginServer", "QQLogin", map[string]any{"code": code}, 2)
	if err != nil {
		return nil, "", fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}

	uinFallback := ""
	if m := qqUinQueryRe.FindStringSubmatch(jumpURL); len(m) > 1 {
		uinFallback = m[1]
	}
	session, uin := qqCredentialToSession(cred, 2, uinFallback)
	if uin == "" || session["qm_keyst"] == "" {
		return nil, "", fmt.Errorf("%w: QQ 登录响应缺少有效凭据", ErrUpstreamUnavailable)
	}
	cookieStr := cookieMapToString(session)
	return s.qqQRSuccessResult(ctx, cred, cookieStr, uin, fallbackNickname), cookieStr, nil
}

func (s *MusicAccountService) qqCheckWXQR(ctx context.Context, key string) (*MusicQRCheckResult, string, error) {
	query := url.Values{}
	query.Set("uuid", key)
	query.Set("_", strconv.FormatInt(time.Now().UnixMilli(), 10))
	wxURL := "https://lp.open.weixin.qq.com/connect/l/qrconnect?" + query.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, wxURL, nil)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("Referer", qqWxRefer)
	req.Header.Set("User-Agent", qqWebUA)

	resp, err := s.wxHTTP.Do(req)
	if err != nil {
		// 长轮询超时按等待处理，避免前端整轮失败
		if isTimeoutError(err) {
			return &MusicQRCheckResult{State: musicQRStateWaiting}, "", nil
		}
		return nil, "", fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}
	defer resp.Body.Close()

	textBytes, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, "", fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}
	match := qqWxErrRe.FindStringSubmatch(string(textBytes))
	if len(match) < 3 {
		return &MusicQRCheckResult{State: musicQRStateWaiting}, "", nil
	}

	errCode := match[1]
	wxCode := match[2]
	switch errCode {
	case "404":
		return &MusicQRCheckResult{State: musicQRStateScanned}, "", nil
	case "402", "403":
		return &MusicQRCheckResult{State: musicQRStateExpired}, "", nil
	case "405":
		if strings.TrimSpace(wxCode) == "" {
			return &MusicQRCheckResult{State: musicQRStateWaiting}, "", nil
		}
		cred, err := s.qqLoginExchange(ctx, "music.login.LoginServer", "Login", map[string]any{
			"code":     wxCode,
			"strAppid": qqWxAppID,
		}, 1)
		if err != nil {
			return nil, "", fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
		}
		session, uin := qqCredentialToSession(cred, 1, "")
		if uin == "" || session["qm_keyst"] == "" {
			return nil, "", fmt.Errorf("%w: 微信登录响应缺少有效凭据", ErrUpstreamUnavailable)
		}
		cookieStr := cookieMapToString(session)
		return s.qqQRSuccessResult(ctx, cred, cookieStr, uin, ""), cookieStr, nil
	default:
		return &MusicQRCheckResult{State: musicQRStateWaiting}, "", nil
	}
}

func (s *MusicAccountService) qqLoginExchange(ctx context.Context, module, method string, param map[string]any, loginType int) (map[string]any, error) {
	return s.qqRawCall(ctx, "", module, method, param, map[string]any{"tmeLoginType": loginType})
}

func qqCredentialToSession(cred map[string]any, loginType int, fallbackMusicID string) (map[string]string, string) {
	musicKey := jsonMapString(cred, "musickey")
	musicID := firstNonEmptyText(jsonMapString(cred, "str_musicid"), jsonMapString(cred, "musicid"), fallbackMusicID)
	musicID = strings.TrimPrefix(musicID, "o")

	lt := loginType
	if v := jsonMapInt64(cred, "loginType"); v != 0 {
		lt = int(v)
	}

	session := map[string]string{
		"uin":            musicID,
		"qm_str_musicid": musicID,
		"qm_keyst":       musicKey,
		"qqmusic_key":    musicKey,
		"tmeLoginType":   strconv.Itoa(lt),
	}
	if lt == 1 {
		session["wxuin"] = musicID
	}
	if v := jsonMapString(cred, "encryptUin"); v != "" {
		session["euin"] = v
	}
	if v := jsonMapString(cred, "openid"); v != "" {
		if lt == 1 {
			session["wxopenid"] = v
		} else {
			session["psrf_qqopenid"] = v
		}
	}
	if v := jsonMapString(cred, "unionid"); v != "" {
		session["psrf_qqunionid"] = v
	}
	if v := jsonMapString(cred, "refresh_token"); v != "" {
		if lt == 1 {
			session["wxrefresh_token"] = v
		} else {
			session["psrf_qqrefresh_token"] = v
		}
	}
	if v := jsonMapString(cred, "access_token"); v != "" {
		session["psrf_qqaccess_token"] = v
	}
	if v := jsonMapString(cred, "refresh_key"); v != "" {
		session["qm_refresh_key"] = v
	}
	if v := jsonMapInt64(cred, "expired_at"); v != 0 {
		session["psrf_access_token_expiresAt"] = strconv.FormatInt(v, 10)
	}
	if v := jsonMapInt64(cred, "musickeyCreateTime"); v != 0 {
		session["psrf_musickey_createtime"] = strconv.FormatInt(v, 10)
	}
	if v := jsonMapInt64(cred, "keyExpiresIn"); v != 0 {
		session["qm_key_expires_in"] = strconv.FormatInt(v, 10)
	}
	return session, musicID
}

func (s *MusicAccountService) qqQRSuccessResult(
	ctx context.Context,
	cred map[string]any,
	cookieStr, uin, fallbackNickname string,
) *MusicQRCheckResult {
	profile, err := s.qqFetchProfile(ctx, cookieStr, false)
	if err != nil {
		logrus.WithError(err).Warn("qm fetch profile after qr login failed")
	}
	if profile == nil {
		nickname := firstNonEmptyText(jsonMapString(cred, "nick"), jsonMapString(cred, "nickname"), fallbackNickname)
		avatar := firstNonEmptyText(jsonMapString(cred, "logo"), jsonMapString(cred, "avatarUrl"))
		if avatar == "" && uin != "" {
			avatar = "https://q.qlogo.cn/headimg_dl?dst_uin=" + uin + "&spec=100"
		}
		profile = &MusicAccountProfile{
			UserID:    uin,
			Nickname:  nickname,
			AvatarURL: avatar,
		}
	}
	return &MusicQRCheckResult{
		State:     musicQRStateSuccess,
		Nickname:  profile.Nickname,
		AvatarURL: profile.AvatarURL,
		Profile:   profile,
	}
}

func isTimeoutError(err error) bool {
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}
