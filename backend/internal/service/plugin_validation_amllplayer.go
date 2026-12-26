package service

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/amll-dev/amll-hub/backend/internal/pkg"
)

const (
	// amllPlayerAPIVersion 对应 AMLL Player 的 extensionApiNumber
	amllPlayerAPIVersion = 2
	// amllPlayerMetaKeyMaxChars 元数据 key 长度上限
	amllPlayerMetaKeyMaxChars = 64
	// amllPlayerMetaValueMaxChars 单条元数据 value 长度上限（icon data URL 最长 65536 字符）
	amllPlayerMetaValueMaxChars = 65536
	// amllPlayerMetaMaxKeys 元数据字段数量上限
	amllPlayerMetaMaxKeys = 256
	// amllPlayerIDMaxChars 扩展 id 长度上限（对应 plugins.plugin_key VARCHAR(100)）
	amllPlayerIDMaxChars = 100
	// amllPlayerNameMaxChars 插件展示名长度上限（对应 plugins.name VARCHAR(128)）
	amllPlayerNameMaxChars = 128
)

var (
	// amllPlayerMetaLinePattern 与 AMLL Player extension-loader.ts 的 META_REGEX 对齐：
	// 文件头逐行 `// @key value`，遇到第一条非元数据注释/代码即停止解析。
	amllPlayerMetaLinePattern = regexp.MustCompile(`^//\s*@(\S+)\s*(.+)$`)
	// amllPlayerIDPattern 允许常见反向域名与普通短横线 id，同时保证可作为 URL 路径段
	amllPlayerIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)
)

// validateAMLLPlayerScript 校验 AMLL Player 单文件扩展脚本
func (v *PluginValidator) validateAMLLPlayerScript(raw []byte) *PluginValidationResult {
	failIssues := func(issues ...PluginIssue) *PluginValidationResult {
		if len(issues) == 0 {
			issues = []PluginIssue{{Path: "/", Message: "扩展校验未通过"}}
		}
		return &PluginValidationResult{OK: false, Kind: PluginKindAMLLPlayer, Issues: issues}
	}

	data := bytes.TrimPrefix(raw, []byte{0xef, 0xbb, 0xbf})
	if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return pluginFailMsg("无法识别的插件包格式（需要 ZIP 或 AMLL Player 扩展 .js）")
	}

	lines := strings.Split(string(data), "\n")
	meta := make(map[string]any)
	order := make([]string, 0, 16)
	seen := make(map[string]struct{}, 16)
	metaBytes := 0
	metaCount := 0
	bodyStart := len(lines)
	parsedHeader := false

	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		matched := amllPlayerMetaLinePattern.FindStringSubmatch(trimmed)
		if matched == nil {
			bodyStart = i
			break
		}
		parsedHeader = true
		key, value := matched[1], matched[2]

		if pkg.UTF16Len(key) > amllPlayerMetaKeyMaxChars {
			return failIssues(PluginIssue{Path: "/meta", Message: "metadata key is too long"})
		}
		if pkg.UTF16Len(value) > amllPlayerMetaValueMaxChars {
			return failIssues(PluginIssue{
				Path:    "/meta/" + key,
				Message: fmt.Sprintf("must contain at most %d characters", amllPlayerMetaValueMaxChars),
			})
		}
		metaBytes += len(line) + 1
		if int64(metaBytes) > v.limits.MaxManifestBytes {
			return failIssues(PluginIssue{Path: "/meta", Message: "metadata exceeds the size limit"})
		}
		metaCount++
		if metaCount > amllPlayerMetaMaxKeys {
			return failIssues(PluginIssue{Path: "/meta", Message: "contains too many metadata fields"})
		}
		if _, exists := seen[key]; !exists {
			seen[key] = struct{}{}
			order = append(order, key)
		}
		// 与 extension-loader 的 applyExtensionMetaLine 一致：dependency 初始为数组，
		// 其余重复字段第一次存字符串，再次出现时折叠成字符串数组。
		if key == "dependency" {
			arr, _ := meta[key].([]string)
			meta[key] = append(arr, value)
			continue
		}
		if prev, exists := meta[key]; exists {
			switch current := prev.(type) {
			case []string:
				meta[key] = append(current, value)
			case string:
				if current == "" {
					meta[key] = value
				} else {
					meta[key] = []string{current, value}
				}
			default:
				meta[key] = value
			}
		} else {
			meta[key] = value
		}
	}

	if !parsedHeader {
		return pluginFailMsg("无法识别的插件包格式（需要 ZIP 或带 // @ 头部元数据的 AMLL Player 扩展 .js）")
	}

	body := ""
	if bodyStart < len(lines) {
		body = strings.Join(lines[bodyStart:], "\n")
	}

	var issues []PluginIssue

	// id / version / icon 与 AMLL Player extension-loader 一致，为必需元数据
	singleMeta := func(key string) (string, string) {
		raw, exists := meta[key]
		if !exists {
			return "", "required property is missing"
		}
		value, ok := raw.(string)
		if !ok {
			return "", "must appear only once"
		}
		return value, ""
	}

	id, idErr := singleMeta("id")
	if idErr != "" {
		issues = append(issues, PluginIssue{Path: "/meta/id", Message: idErr})
	} else {
		if len(id) > amllPlayerIDMaxChars {
			issues = append(issues, PluginIssue{Path: "/meta/id", Message: "must contain at most 100 characters"})
		} else if !amllPlayerIDPattern.MatchString(id) {
			issues = append(issues, PluginIssue{
				Path:    "/meta/id",
				Message: "must contain only letters, digits, dots, underscores and hyphens",
			})
		}
	}

	version, versionErr := singleMeta("version")
	if versionErr != "" {
		issues = append(issues, PluginIssue{Path: "/meta/version", Message: versionErr})
	} else if len(version) > 64 {
		issues = append(issues, PluginIssue{Path: "/meta/version", Message: "must contain at most 64 characters"})
	} else if !semverPattern.MatchString(version) || !IsValidPluginVersion(version) {
		issues = append(issues, PluginIssue{Path: "/meta/version", Message: "must be a semver version"})
	}

	var iconData []byte
	var iconMime string
	iconRaw, iconErr := singleMeta("icon")
	if iconErr != "" {
		issues = append(issues, PluginIssue{Path: "/meta/icon", Message: iconErr})
	} else if pkg.UTF16Len(iconRaw) > amllPlayerMetaValueMaxChars {
		issues = append(issues, PluginIssue{
			Path:    "/meta/icon",
			Message: fmt.Sprintf("must contain at most %d characters", amllPlayerMetaValueMaxChars),
		})
	} else {
		iconIssues := []PluginIssue(nil)
		iconData, iconMime, iconIssues = extractAMLLPlayerIcon(iconRaw)
		issues = append(issues, iconIssues...)
	}

	name := pickAMLLPlayerName(meta, order)
	if name == "" {
		// AMLL Player 不要求 name，但商店需要展示名：缺省回退到 id
		name = id
	}
	if name != "" && pkg.UTF16Len(name) > amllPlayerNameMaxChars {
		issues = append(issues, PluginIssue{Path: "/meta/name", Message: "must contain at most 128 characters"})
	}
	if author, ok := meta["author"].(string); ok && pkg.UTF16Len(author) > 256 {
		issues = append(issues, PluginIssue{Path: "/meta/author", Message: "must contain at most 256 characters"})
	}
	if raw, exists := meta["homepage"]; exists {
		homepage, ok := raw.(string)
		if !ok {
			issues = append(issues, PluginIssue{Path: "/meta/homepage", Message: "must appear only once"})
		} else {
			homepage = strings.TrimSpace(homepage)
			if homepage != "" {
				if pkg.UTF16Len(homepage) > 500 {
					issues = append(issues, PluginIssue{Path: "/meta/homepage", Message: "must contain at most 500 characters"})
				} else if !strings.HasPrefix(strings.ToLower(homepage), "https://") {
					issues = append(issues, PluginIssue{Path: "/meta/homepage", Message: "must be a valid https URL"})
				} else if _, err := validateExternalURL(homepage); err != nil {
					issues = append(issues, PluginIssue{Path: "/meta/homepage", Message: "must be a valid https URL"})
				}
			}
		}
	}

	if strings.TrimSpace(body) == "" {
		issues = append(issues, PluginIssue{Path: "/", Message: "扩展脚本内容为空"})
	}
	if len(issues) > 0 {
		return failIssues(issues...)
	}

	// 归一化 manifest：保留全部原始元数据便于展示/调试，去掉可能很大的 icon 数据
	manifest := make(map[string]any, len(meta)+5)
	for key, value := range meta {
		manifest[key] = value
	}
	delete(manifest, "icon")
	manifest["id"] = id
	manifest["name"] = name
	manifest["version"] = version
	manifest["kind"] = PluginKindAMLLPlayer
	manifest["apiVersion"] = amllPlayerAPIVersion
	if _, ok := manifest["dependency"]; !ok {
		manifest["dependency"] = []string{}
	}

	return &PluginValidationResult{
		OK:           true,
		Kind:         PluginKindAMLLPlayer,
		Manifest:     manifest,
		Entry:        id + ".js",
		Icon:         iconData,
		IconMime:     iconMime,
		IconDetected: len(iconData) > 0,
	}
}

// extractAMLLPlayerIcon 尝试从 @icon 提取位图图标。远程 URL / SVG 等无法安全落库的
// 格式保持元数据合法但不提取商店图标（返回 nil 且无 issue）。
func extractAMLLPlayerIcon(raw string) ([]byte, string, []PluginIssue) {
	type iconPrefix struct {
		prefix string
		kind   string
	}
	prefixes := []iconPrefix{
		{"data:image/png;base64,", "png"},
		{"data:image/jpeg;base64,", "jpeg"},
		{"data:image/webp;base64,", "webp"},
	}
	payload := ""
	kind := ""
	for _, item := range prefixes {
		if strings.HasPrefix(raw, item.prefix) {
			payload = raw[len(item.prefix):]
			kind = item.kind
			break
		}
	}
	if kind == "" {
		return nil, "", nil
	}
	if payload == "" || strings.ContainsAny(payload, "\r\n") {
		return nil, "", []PluginIssue{{Path: "/meta/icon", Message: "must be valid base64"}}
	}
	data, err := base64.StdEncoding.Strict().DecodeString(payload)
	if err != nil {
		return nil, "", []PluginIssue{{Path: "/meta/icon", Message: "must be valid base64"}}
	}
	ext, mime, ok := DetectPluginIcon(data)
	if !ok {
		return nil, "", []PluginIssue{{Path: "/meta/icon", Message: "must be a PNG, JPEG or WebP image"}}
	}
	if kind == "png" && ext == ".png" && !validPluginIconDimensions(data) {
		return nil, "", []PluginIssue{{Path: "/meta/icon", Message: "must be a valid PNG image"}}
	}
	return data, mime, nil
}

// pickAMLLPlayerName 从元数据推导展示名：优先 name，其次 zh-CN / en-US，最后取任意
// name:<locale>。模板里常见的 `// @name undefined` 视为未填写。
func pickAMLLPlayerName(meta map[string]any, order []string) string {
	use := func(key string) (string, bool) {
		value, ok := meta[key].(string)
		if !ok {
			return "", false
		}
		value = strings.TrimSpace(value)
		if value == "" || value == "undefined" {
			return "", false
		}
		return value, true
	}
	preferred := []string{"name", "name:zh-CN", "name:en-US"}
	picked := make(map[string]struct{}, len(preferred))
	for _, key := range preferred {
		picked[key] = struct{}{}
		if value, ok := use(key); ok {
			return value
		}
	}
	var rest []string
	for _, key := range order {
		if _, done := picked[key]; done {
			continue
		}
		if strings.HasPrefix(key, "name:") {
			rest = append(rest, key)
		}
	}
	sort.Strings(rest)
	for _, key := range rest {
		if value, ok := use(key); ok {
			return value
		}
	}
	return ""
}
