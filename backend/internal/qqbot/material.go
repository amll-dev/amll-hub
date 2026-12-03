package qqbot

import (
	"bytes"
	"context"
	"crypto/md5"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	logrus "github.com/sirupsen/logrus"
)

const (
	materialMaxBytes = 10 << 20
	// 素材删除延后执行，避免消息刚发出、客户端还没渲染图片就被删掉
	materialDeleteDelay = 5 * time.Minute
)

type materialImage struct {
	Data        []byte
	FileName    string
	ContentType string
}

// safeMediaTransport 在建立连接时校验目标 IP 为公网地址，防止封面 URL 指向内网服务（SSRF）。
var safeMediaTransport = &http.Transport{
	Proxy: nil, // 禁止通过环境变量代理绕过校验
	DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
		if err != nil {
			return nil, fmt.Errorf("解析域名失败: %w", err)
		}
		var v4, v6 string
		for _, item := range ips {
			if !isPublicMaterialIP(item.IP) {
				return nil, fmt.Errorf("blocked non-public address: %s", host)
			}
			if item.IP.To4() != nil && v4 == "" {
				v4 = net.JoinHostPort(item.IP.String(), port)
			} else if v6 == "" {
				v6 = net.JoinHostPort(item.IP.String(), port)
			}
		}
		dialAddr := v4
		if dialAddr == "" {
			dialAddr = v6
		}
		if dialAddr == "" {
			return nil, fmt.Errorf("无法解析地址: %s", host)
		}
		d := &net.Dialer{Timeout: 10 * time.Second}
		return d.DialContext(ctx, network, dialAddr)
	},
}

// isPublicMaterialIP 判断 IP 是否为公网地址（拒绝回环/私网/链路本地/组播/未指定/CGNAT）
func isPublicMaterialIP(ip net.IP) bool {
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() || ip.IsUnspecified() || ip.IsMulticast() {
		return false
	}
	if ip4 := ip.To4(); ip4 != nil && ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127 {
		return false
	}
	return true
}

// newSafeMediaHTTPClient 封面下载专用客户端：限制协议与重定向，禁止降级到 http。
func newSafeMediaHTTPClient() *http.Client {
	return &http.Client{
		Timeout:   imageTimeout,
		Transport: safeMediaTransport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if req.URL.Scheme != "http" && req.URL.Scheme != "https" {
				return fmt.Errorf("不支持的跳转协议: %s", req.URL.Scheme)
			}
			if len(via) >= 5 {
				return fmt.Errorf("封面重定向次数过多")
			}
			return nil
		},
	}
}

// markdownReplyWithCovers 把正文和封面合并成一条 Markdown 消息。
// 封面按正文里的 {{cover:i}} 占位符原位插入；单张失败只移除该占位符。
func (b *Bot) markdownReplyWithCovers(ctx context.Context, rep reply) (string, []string, bool) {
	ids := make([]string, 0, len(rep.Images))
	rendered := make([]string, len(rep.Images))

	for i, image := range rep.Images {
		if b.materialBroken.Load() {
			break
		}
		qqURL, imageID, err := b.uploadMarkdownImage(ctx, image)
		if err != nil {
			logrus.WithError(err).WithField("url", image.URL).
				Warn("[qqbot] 上传 Markdown 封面失败，跳过该封面")
			continue
		}
		ids = append(ids, imageID)
		rendered[i] = imageMarkdown(image, qqURL)
	}

	content := rep.Text
	for i, md := range rendered {
		content = strings.ReplaceAll(content, coverMarker(i), md)
	}
	content = coverMarkerPattern.ReplaceAllString(content, "")
	content = strings.TrimSpace(content)

	// 正文没有占位符时（例如每日推荐卡片），图片统一追加在末尾
	if !coverMarkerPattern.MatchString(rep.Text) {
		for _, md := range rendered {
			if md == "" {
				continue
			}
			if content != "" {
				content += "\n\n"
			}
			content += md
		}
	}

	content = tidyMarkdown(content)
	if content == "" {
		return "", ids, false
	}
	return content, ids, true
}

func imageMarkdown(image coverImage, qqURL string) string {
	caption := image.Caption
	if caption == "" {
		caption = "封面"
	}
	width, height := image.Width, image.Height
	if width <= 0 {
		width = 600
	}
	if height <= 0 {
		height = 600
	}
	// QQ 的 Markdown 图片必须带尺寸，否则客户端只显示 alt 文本
	return fmt.Sprintf("![%s #%dpx #%dpx](%s)",
		escapeMarkdown(caption), width, height, qqURL)
}

func tidyMarkdown(content string) string {
	for strings.Contains(content, "\n\n\n") {
		content = strings.ReplaceAll(content, "\n\n\n", "\n\n")
	}
	return strings.TrimSpace(content)
}

func (b *Bot) uploadMarkdownImage(ctx context.Context, image coverImage) (string, string, error) {
	img, err := b.materialImageFor(ctx, image)
	if err != nil {
		return "", "", err
	}

	md5sum := md5.Sum(img.Data)
	sha1sum := sha1.Sum(img.Data)
	md5hex := hex.EncodeToString(md5sum[:])

	prepareData, err := b.postJSON(ctx, "/v2/media-images/prepare", map[string]any{
		"file_name":    img.FileName,
		"file_size":    len(img.Data),
		"content_type": img.ContentType,
		"md5":          md5hex,
		"sha1":         hex.EncodeToString(sha1sum[:]),
	})
	if err != nil {
		if isClientError(err) {
			// 机器人没有素材管理权限，本次进程内不再尝试
			b.materialBroken.Store(true)
		}
		return "", "", fmt.Errorf("申请上传: %w", err)
	}

	var prepared struct {
		UploadID     string `json:"upload_id"`
		PresignedURL string `json:"presigned_url"`
	}
	if err := json.Unmarshal(prepareData, &prepared); err != nil {
		return "", "", err
	}
	if prepared.UploadID == "" || prepared.PresignedURL == "" {
		return "", "", fmt.Errorf("申请上传返回缺少字段: %s", clip(string(prepareData), 200))
	}

	if err := b.putBinary(ctx, prepared.PresignedURL, img.ContentType, img.Data); err != nil {
		return "", "", fmt.Errorf("上传图片: %w", err)
	}

	completeData, err := b.postJSON(ctx, "/v2/media-images/complete", map[string]any{
		"upload_id": prepared.UploadID,
		"md5":       md5hex,
	})
	if err != nil {
		return "", "", fmt.Errorf("完成上传: %w", err)
	}

	var completed struct {
		ImageID string `json:"image_id"`
		URL     string `json:"url"`
	}
	if err := json.Unmarshal(completeData, &completed); err != nil {
		return "", "", err
	}
	if completed.ImageID == "" || completed.URL == "" {
		return "", "", fmt.Errorf("完成上传返回缺少字段: %s", clip(string(completeData), 200))
	}
	logrus.WithFields(logrus.Fields{
		"image_id": completed.ImageID,
		"file":     img.FileName,
	}).Info("[qqbot] 素材图片上传完成")
	return completed.URL, completed.ImageID, nil
}

// scheduleMarkdownImageDeletion 延迟释放素材配额，保证消息有足够时间渲染。
func (b *Bot) scheduleMarkdownImageDeletion(imageIDs []string) {
	if len(imageIDs) == 0 {
		return
	}
	pkg.GoSafe("qqbot-media-cleanup", func() {
		timer := time.NewTimer(materialDeleteDelay)
		defer timer.Stop()
		<-timer.C

		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		b.deleteMarkdownImages(ctx, imageIDs)
	})
}

// deleteMarkdownImages 发送完成后释放素材配额。
// 已发送消息在发送时已转存副本，删除素材不影响历史消息。
func (b *Bot) deleteMarkdownImages(ctx context.Context, imageIDs []string) {
	for _, imageID := range imageIDs {
		if imageID == "" {
			continue
		}
		if err := b.deleteJSON(ctx, "/v2/media-images/"+url.PathEscape(imageID)+"/delete"); err != nil {
			logrus.WithError(err).WithField("image_id", imageID).
				Warn("[qqbot] 删除素材图片失败")
		}
	}
}

func (b *Bot) materialImageFor(ctx context.Context, image coverImage) (*materialImage, error) {
	if len(image.Data) > 0 {
		return buildMaterialImage(image.Data, image.FileName, image.ContentType)
	}
	return b.fetchMaterialImage(ctx, image.URL)
}

func (b *Bot) fetchMaterialImage(ctx context.Context, imageURL string) (*materialImage, error) {
	imageURL = normalizeImageURL(imageURL)
	if imageURL == "" {
		return nil, fmt.Errorf("封面 URL 为空")
	}
	// 只允许 http(s)，不做 https → http 降级
	u, err := url.Parse(imageURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, fmt.Errorf("不支持的封面地址: %s", imageURL)
	}

	candidates := make([]string, 0, 2)
	if strings.Contains(imageURL, "music.126.net") && !strings.Contains(imageURL, "?") {
		// 网易云原图可能是 20MB 级别，优先取 600x600 缩略图
		candidates = append(candidates, imageURL+"?param=600y600", imageURL)
	} else {
		candidates = append(candidates, imageURL)
		if !strings.Contains(imageURL, "?") {
			candidates = append(candidates, imageURL+"?param=600y600")
		}
	}

	var lastErr error
	for _, candidate := range candidates {
		data, contentType, err := b.downloadImage(ctx, candidate)
		if err != nil {
			lastErr = err
			continue
		}
		return buildMaterialImage(data, "", contentType)
	}
	return nil, lastErr
}

func (b *Bot) downloadImage(ctx context.Context, imageURL string) ([]byte, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, imageURL, nil)
	if err != nil {
		return nil, "", err
	}
	// 部分 CDN 对无 UA/Referer 的请求返回空响应
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36")
	req.Header.Set("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8")
	req.Header.Set("Referer", "https://music.163.com/")

	resp, err := b.mediaHTTP.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()

	finalURL := imageURL
	if resp.Request != nil && resp.Request.URL != nil {
		finalURL = resp.Request.URL.String()
	}
	if resp.StatusCode >= 300 {
		return nil, "", fmt.Errorf("下载封面 HTTP %d url=%s", resp.StatusCode, finalURL)
	}

	data, err := io.ReadAll(io.LimitReader(resp.Body, materialMaxBytes+1))
	if err != nil {
		return nil, "", err
	}
	if len(data) == 0 {
		return nil, "", fmt.Errorf("封面响应为空 status=%d content-type=%q content-length=%q url=%s",
			resp.StatusCode, resp.Header.Get("Content-Type"), resp.Header.Get("Content-Length"), finalURL)
	}
	if len(data) > materialMaxBytes {
		return nil, "", fmt.Errorf("封面超过 10MB: %d bytes url=%s", len(data), finalURL)
	}
	return data, resp.Header.Get("Content-Type"), nil
}

func buildMaterialImage(data []byte, fileName, contentType string) (*materialImage, error) {
	if len(data) == 0 || len(data) > materialMaxBytes {
		return nil, fmt.Errorf("图片为空或超过 10MB")
	}

	// 以文件魔数为准，不信任上游 Content-Type（服务端可声称 image/png 但内容是任意字节）
	detectedType, ext := sniffMaterialImageType(data)
	if detectedType == "" {
		return nil, fmt.Errorf("不支持的图片内容（Content-Type=%q）", contentType)
	}
	contentType = detectedType
	if fileName == "" {
		fileName = "cover" + ext
	}
	return &materialImage{Data: data, FileName: fileName, ContentType: contentType}, nil
}

// sniffMaterialImageType 识别 png/jpeg/gif/webp 魔数
func sniffMaterialImageType(data []byte) (string, string) {
	switch {
	case len(data) >= 8 && bytes.Equal(data[:8], []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a}):
		return "image/png", ".png"
	case len(data) >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF:
		return "image/jpeg", ".jpg"
	case len(data) >= 6 && (string(data[:6]) == "GIF87a" || string(data[:6]) == "GIF89a"):
		return "image/gif", ".gif"
	case len(data) >= 12 && string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP":
		return "image/webp", ".webp"
	}
	return "", ""
}

func (b *Bot) putBinary(ctx context.Context, presignedURL, contentType string, data []byte) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, presignedURL, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", contentType)

	resp, err := b.mediaHTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("HTTP %d: %s", resp.StatusCode, clip(string(body), 200))
	}
	return nil
}

// normalizeImageURL 清理封面 URL 中混入的空白/反引号，并补全协议相对地址。
func normalizeImageURL(raw string) string {
	imageURL := strings.TrimSpace(raw)
	imageURL = strings.ReplaceAll(imageURL, "`", "")
	imageURL = strings.Trim(imageURL, " \t\r\n\"'<>\u200b\ufeff")
	if strings.HasPrefix(imageURL, "//") {
		imageURL = "https:" + imageURL
	}
	return imageURL
}
