package service

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	mrand "math/rand"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/cybaka520/AMLLHub-Music-API/pkg/crypto"
	logrus "github.com/sirupsen/logrus"
)

const (
	neteaseEAPIBase = "https://interfacepc.music.163.com"
	neteaseWebBase  = "https://music.163.com"

	neteaseDefaultOS      = "pc"
	neteaseDefaultAppVer  = "3.1.29.205117"
	neteaseDefaultOSVer   = "Microsoft-Windows-10-Professional-build-19045-64bit"
	neteaseDefaultChannel = "netease"
	neteaseDeviceID       = "amllhub-pc"

	neteaseEapiUA  = "NeteaseMusic 9.0.90/5038 (iPhone; iOS 16.2; zh_CN)"
	neteaseWeapiUA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
		"AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0"

	neteasePresetKey = "0CoJUm6Qyw8W8jud"
	neteaseIV        = "0102030405060708"
	neteaseBase62    = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"

	neteasePublicKey = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ37BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvaklV8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44oncaTWz7OBGLbCiK45wIDAQAB
-----END PUBLIC KEY-----`
)

type neteaseAccountInfo struct {
	ID        int64 `json:"id"`
	Anonimous bool  `json:"anonimous"`
}

type neteaseUserProfile struct {
	UserID    int64  `json:"userId"`
	Nickname  string `json:"nickname"`
	AvatarURL string `json:"avatarUrl"`
	VipType   int    `json:"vipType"`
}

type neteaseAccountData struct {
	Code    int                 `json:"code"`
	Account *neteaseAccountInfo `json:"account"`
	Profile *neteaseUserProfile `json:"profile"`
}

type neteaseAccountResponse struct {
	Code    int                 `json:"code"`
	Message string              `json:"message"`
	Msg     string              `json:"msg"`
	Account *neteaseAccountInfo `json:"account"`
	Profile *neteaseUserProfile `json:"profile"`
	Data    *neteaseAccountData `json:"data"`
}

type neteaseQRKeyResponse struct {
	Code    int    `json:"code"`
	Unikey  string `json:"unikey"`
	Message string `json:"message"`
	Msg     string `json:"msg"`
	Data    *struct {
		Code   int    `json:"code"`
		Unikey string `json:"unikey"`
	} `json:"data"`
}

type neteaseQRCheckResponse struct {
	Code      int    `json:"code"`
	Message   string `json:"message"`
	Msg       string `json:"msg"`
	Nickname  string `json:"nickname"`
	AvatarURL string `json:"avatarUrl"`
	Cookie    string `json:"cookie"`
}

func normalizeNeteaseCookieForLogin(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", errors.New("cookie 不能为空")
	}
	// 允许只粘贴 MUSIC_U 的值
	if !strings.Contains(raw, "=") {
		raw = "MUSIC_U=" + raw
	}
	cookies := parseCookieHeader(raw)
	if strings.TrimSpace(cookies["MUSIC_U"]) == "" {
		return "", errors.New("cookie 中缺少 MUSIC_U")
	}
	return cookieMapToString(cookies), nil
}

func (s *MusicAccountService) neteaseFetchProfile(ctx context.Context, cookieStr string) (*MusicAccountProfile, error) {
	body, err := s.neteaseWEAPIRequest(ctx, "/api/w/nuser/account/get", map[string]any{}, cookieStr)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}

	var resp neteaseAccountResponse
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("%w: 解析网易云账号响应失败: %v", ErrUpstreamUnavailable, err)
	}

	code := resp.Code
	account := resp.Account
	profile := resp.Profile
	if resp.Data != nil {
		if code == 0 {
			code = resp.Data.Code
		}
		if resp.Data.Account != nil {
			account = resp.Data.Account
		}
		if resp.Data.Profile != nil {
			profile = resp.Data.Profile
		}
	}
	if code != 0 && code != 200 {
		if code == 301 || code == 400 {
			return nil, nil
		}
		return nil, fmt.Errorf("%w: 网易云账号状态返回 code=%d %s", ErrUpstreamUnavailable, code, firstNonEmptyText(resp.Message, resp.Msg))
	}

	if account == nil || account.Anonimous || profile == nil || profile.UserID == 0 || profile.Nickname == "" {
		return nil, nil
	}
	return &MusicAccountProfile{
		UserID:    strconv.FormatInt(profile.UserID, 10),
		Nickname:  profile.Nickname,
		AvatarURL: profile.AvatarURL,
		IsVIP:     profile.VipType > 0,
		VIPType:   profile.VipType,
	}, nil
}

func (s *MusicAccountService) neteaseCreateQR(ctx context.Context) (*MusicQRCode, error) {
	body, _, err := s.neteaseEAPIRequest(ctx, "/api/login/qrcode/unikey", map[string]any{"type": 3}, "")
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}

	var resp neteaseQRKeyResponse
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("%w: 解析网易云二维码响应失败: %v", ErrUpstreamUnavailable, err)
	}
	unikey := strings.TrimSpace(resp.Unikey)
	code := resp.Code
	if resp.Data != nil {
		if unikey == "" {
			unikey = strings.TrimSpace(resp.Data.Unikey)
		}
		if code == 0 {
			code = resp.Data.Code
		}
	}
	if code != 0 && code != 200 {
		return nil, fmt.Errorf("%w: 获取网易云二维码失败 code=%d %s", ErrUpstreamUnavailable, code, firstNonEmptyText(resp.Message, resp.Msg))
	}
	if unikey == "" {
		return nil, fmt.Errorf("%w: 获取网易云二维码失败: %s", ErrUpstreamUnavailable, firstNonEmptyText(resp.Message, resp.Msg))
	}
	return &MusicQRCode{
		Key:     unikey,
		Content: "https://music.163.com/login?codekey=" + unikey,
	}, nil
}

func (s *MusicAccountService) neteaseCheckQR(ctx context.Context, key string) (*MusicQRCheckResult, string, error) {
	body, setCookies, err := s.neteaseEAPIRequest(ctx, "/api/login/qrcode/client/login", map[string]any{
		"key":  key,
		"type": 3,
	}, "")
	if err != nil {
		return nil, "", fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}

	var resp neteaseQRCheckResponse
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, "", fmt.Errorf("%w: 解析网易云扫码响应失败: %v", ErrUpstreamUnavailable, err)
	}

	switch resp.Code {
	case 800:
		return &MusicQRCheckResult{State: musicQRStateExpired}, "", nil
	case 801:
		return &MusicQRCheckResult{State: musicQRStateWaiting}, "", nil
	case 802:
		return &MusicQRCheckResult{
			State:     musicQRStateScanned,
			Nickname:  resp.Nickname,
			AvatarURL: resp.AvatarURL,
		}, "", nil
	case 803:
		cookies := make(map[string]string, len(setCookies))
		for k, v := range setCookies {
			cookies[k] = v
		}
		if strings.TrimSpace(resp.Cookie) != "" {
			for k, v := range parseCookieHeader(resp.Cookie) {
				if strings.TrimSpace(cookies[k]) == "" {
					cookies[k] = v
				}
			}
		}
		if strings.TrimSpace(cookies["MUSIC_U"]) == "" {
			return nil, "", fmt.Errorf("%w: 网易云登录响应缺少 MUSIC_U", ErrUpstreamUnavailable)
		}

		cookieStr := cookieMapToString(cookies)
		result := &MusicQRCheckResult{
			State:     musicQRStateSuccess,
			Nickname:  resp.Nickname,
			AvatarURL: resp.AvatarURL,
		}
		if profile, err := s.neteaseFetchProfile(ctx, cookieStr); err == nil && profile != nil {
			result.Profile = profile
			if result.Nickname == "" {
				result.Nickname = profile.Nickname
			}
			if result.AvatarURL == "" {
				result.AvatarURL = profile.AvatarURL
			}
		} else if err != nil {
			logrus.WithError(err).Warn("netease fetch profile after qr login failed")
		}
		return result, cookieStr, nil
	default:
		return nil, "", fmt.Errorf("%w: 网易云扫码状态异常 code=%d %s", ErrUpstreamUnavailable, resp.Code, firstNonEmptyText(resp.Message, resp.Msg))
	}
}

func (s *MusicAccountService) neteaseLogout(ctx context.Context, cookieStr string) error {
	_, _, err := s.neteaseEAPIRequest(ctx, "/api/logout", map[string]any{}, cookieStr)
	return err
}

// neteaseEAPIRequest 发送网易云 eapi 加密请求，返回响应体与 Set-Cookie 集合
func (s *MusicAccountService) neteaseEAPIRequest(
	ctx context.Context,
	apiPath string,
	payload map[string]any,
	cookieStr string,
) ([]byte, map[string]string, error) {
	cookies := parseCookieHeader(cookieStr)
	header := map[string]string{
		"osver":       neteaseDefaultOSVer,
		"deviceId":    neteaseDeviceID,
		"os":          neteaseDefaultOS,
		"appver":      neteaseDefaultAppVer,
		"versioncode": "140",
		"mobilename":  "",
		"buildver":    strconv.FormatInt(time.Now().Unix(), 10),
		"resolution":  "1920x1080",
		"__csrf":      cookies["__csrf"],
		"channel":     neteaseDefaultChannel,
		"requestId":   fmt.Sprintf("%d_%04d", time.Now().UnixMilli(), mrand.Intn(10000)),
	}
	for _, key := range []string{"MUSIC_U", "MUSIC_A", "NMTID"} {
		if v := strings.TrimSpace(cookies[key]); v != "" {
			header[key] = v
		}
	}

	requestPayload := make(map[string]any, len(payload)+2)
	for k, v := range payload {
		requestPayload[k] = v
	}
	requestPayload["e_r"] = false
	requestPayload["header"] = header

	paramsHex, err := crypto.EncryptAPIRequest(apiPath, requestPayload)
	if err != nil {
		return nil, nil, fmt.Errorf("加密网易云请求失败: %w", err)
	}

	reqURL := neteaseEAPIBase + "/eapi/" + strings.TrimPrefix(apiPath, "/api/")
	form := url.Values{}
	form.Set("params", paramsHex)

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, reqURL, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", neteaseEapiUA)
	req.Header.Set("Cookie", cookieMapToString(header))

	resp, err := s.http.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 10<<20))
	if err != nil {
		return nil, nil, err
	}
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, nil, fmt.Errorf("网易云接口 HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	setCookies := make(map[string]string)
	for _, c := range resp.Cookies() {
		if c.Name != "" && c.Value != "" {
			setCookies[c.Name] = c.Value
		}
	}
	return body, setCookies, nil
}

// neteaseWEAPIRequest 发送网易云 weapi 加密请求
func (s *MusicAccountService) neteaseWEAPIRequest(
	ctx context.Context,
	apiPath string,
	payload map[string]any,
	cookieStr string,
) ([]byte, error) {
	cookies := neteaseProcessedCookieMap(cookieStr)
	requestPayload := make(map[string]any, len(payload)+2)
	for k, v := range payload {
		requestPayload[k] = v
	}
	requestPayload["csrf_token"] = cookies["__csrf"]
	requestPayload["e_r"] = false

	params, encSecKey, err := neteaseWEAPIEncrypt(requestPayload)
	if err != nil {
		return nil, fmt.Errorf("加密网易云请求失败: %w", err)
	}

	reqURL := neteaseWebBase + "/weapi/" + strings.TrimPrefix(apiPath, "/api/")
	form := url.Values{}
	form.Set("params", params)
	form.Set("encSecKey", encSecKey)

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, reqURL, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", neteaseWeapiUA)
	req.Header.Set("Referer", neteaseWebBase)
	req.Header.Set("Cookie", cookieMapToString(cookies))

	resp, err := s.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 10<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, fmt.Errorf("网易云接口 HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return body, nil
}

func neteaseProcessedCookieMap(cookieStr string) map[string]string {
	cookies := parseCookieHeader(cookieStr)
	setDefault := func(key, value string) {
		if strings.TrimSpace(cookies[key]) == "" {
			cookies[key] = value
		}
	}

	nuid := strings.TrimSpace(cookies["_ntes_nuid"])
	if nuid == "" {
		nuid = randomHexString(16)
	}
	setDefault("_ntes_nuid", nuid)
	setDefault("_ntes_nnid", fmt.Sprintf("%s,%d", nuid, time.Now().UnixMilli()))
	setDefault("__remember_me", "true")
	setDefault("ntes_kaola_ad", "1")
	setDefault("WNMCID", fmt.Sprintf("%s.%d.01.0", randomLowercase(6), time.Now().UnixMilli()))
	setDefault("WEVNSM", "1.0.0")
	setDefault("osver", neteaseDefaultOSVer)
	setDefault("deviceId", neteaseDeviceID)
	setDefault("os", neteaseDefaultOS)
	setDefault("channel", neteaseDefaultChannel)
	setDefault("appver", neteaseDefaultAppVer)
	return cookies
}

func neteaseWEAPIEncrypt(payload map[string]any) (params, encSecKey string, err error) {
	text, err := json.Marshal(payload)
	if err != nil {
		return "", "", err
	}
	secretKey, err := randomBase62String(16)
	if err != nil {
		return "", "", err
	}
	first, err := aesCBCEncryptBase64(text, []byte(neteasePresetKey), []byte(neteaseIV))
	if err != nil {
		return "", "", err
	}
	params, err = aesCBCEncryptBase64([]byte(first), []byte(secretKey), []byte(neteaseIV))
	if err != nil {
		return "", "", err
	}
	encSecKey, err = rsaRawEncryptHex(reverseString(secretKey))
	if err != nil {
		return "", "", err
	}
	return params, encSecKey, nil
}

func aesCBCEncryptBase64(plain, key, iv []byte) (string, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	padLen := aes.BlockSize - len(plain)%aes.BlockSize
	padded := make([]byte, len(plain)+padLen)
	copy(padded, plain)
	for i := len(plain); i < len(padded); i++ {
		padded[i] = byte(padLen)
	}
	ciphertext := make([]byte, len(padded))
	cipher.NewCBCEncrypter(block, iv).CryptBlocks(ciphertext, padded)
	return base64.StdEncoding.EncodeToString(ciphertext), nil
}

func rsaRawEncryptHex(text string) (string, error) {
	block, _ := pem.Decode([]byte(neteasePublicKey))
	if block == nil {
		return "", errors.New("解析网易云公钥失败")
	}
	pub, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return "", err
	}
	rsaPub, ok := pub.(*rsa.PublicKey)
	if !ok {
		return "", errors.New("网易云公钥类型异常")
	}

	const keySize = 128
	data := []byte(text)
	if len(data) > keySize {
		return "", errors.New("待加密内容过长")
	}
	padded := make([]byte, keySize)
	copy(padded[keySize-len(data):], data)

	c := new(big.Int).SetBytes(padded)
	m := new(big.Int).Exp(c, big.NewInt(int64(rsaPub.E)), rsaPub.N)
	out := make([]byte, keySize)
	mBytes := m.Bytes()
	copy(out[keySize-len(mBytes):], mBytes)
	return hex.EncodeToString(out), nil
}

func randomBase62String(n int) (string, error) {
	out := make([]byte, 0, n)
	max := big.NewInt(int64(len(neteaseBase62)))
	for i := 0; i < n; i++ {
		idx, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", err
		}
		out = append(out, neteaseBase62[idx.Int64()])
	}
	return string(out), nil
}

func randomHexString(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return strings.Repeat("0", n*2)
	}
	return hex.EncodeToString(b)
}

func randomLowercase(n int) string {
	const letters = "abcdefghijklmnopqrstuvwxyz"
	out := make([]byte, 0, n)
	max := big.NewInt(int64(len(letters)))
	for i := 0; i < n; i++ {
		idx, err := rand.Int(rand.Reader, max)
		if err != nil {
			out = append(out, 'a')
			continue
		}
		out = append(out, letters[idx.Int64()])
	}
	return string(out)
}

func reverseString(s string) string {
	b := []byte(s)
	for i, j := 0, len(b)-1; i < j; i, j = i+1, j-1 {
		b[i], b[j] = b[j], b[i]
	}
	return string(b)
}
