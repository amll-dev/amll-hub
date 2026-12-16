package device

import (
	"net/url"
	"strconv"
	"strings"
)

// Hints 客户端上报的高熵信息，字段缺失时全部逻辑退化为 UA 解析
type Hints struct {
	// Model Sec-CH-UA-Model：仅 Android 有值，如 "Pixel 8"（前端做了 URL 编码）
	Model string
	// Platform Sec-CH-UA-Platform："Windows" / "Android" / "macOS" / "iOS" / "Linux"
	Platform string
	// PlatformVersion Sec-CH-UA-Platform-Version：Windows 上形如 "13.0.0"
	PlatformVersion string
	// Form 前端判定的形态：mobile / tablet / desktop，用于纠正 iPad 桌面模式
	Form string
}

const separator = " · "

// Describe 生成设备名，如 "Samsung Galaxy S24 Ultra · Android 14 · Chrome"。
// 任何分支都降级到「设备 → 系统 → 浏览器」这一层，绝不回退到裸 UA。
func Describe(ua string, hints Hints) string {
	osName := detectOS(ua, hints)
	devicePart, osPart := "", ""

	switch osName {
	case osWindows:
		devicePart = "Windows"
		if version := windowsVersion(hints.PlatformVersion); version != "" {
			devicePart += " " + version
		}
		devicePart += " 桌面设备"
	case osAndroid:
		devicePart = deviceWithModel(ua, hints)
		if devicePart == "" {
			devicePart = "Android 设备"
		}
		osPart = androidVersion(ua, hints)
	case osIOS:
		if isTablet(ua, hints) {
			devicePart = "Apple iPad"
			osPart = iosVersion(ua, "iPadOS")
		} else {
			devicePart = "Apple iPhone"
			osPart = iosVersion(ua, "iOS")
		}
	case osMac:
		// macOS 版本在 Safari / Chrome 上都冻结为 10.15.7，展示出来只会误导
		devicePart = "Apple Mac"
	case osLinux:
		devicePart = "Linux 桌面设备"
	case osHarmony:
		// HarmonyOS NEXT 的 UA 是 OpenHarmony + ArkWeb，既不是 Android 也不带机型；
		// 华为的 Client Hints 支持同样不可靠，所以型号这一段经常只能停在「Huawei 设备」
		devicePart = deviceWithModel(ua, hints)
		if devicePart == "" {
			devicePart = "Huawei 设备"
		}
		osPart = "HarmonyOS"
	}

	parts := make([]string, 0, 3)
	for _, part := range []string{devicePart, osPart, detectBrowser(ua)} {
		if part != "" {
			parts = append(parts, part)
		}
	}
	if len(parts) == 0 {
		return "未知设备"
	}
	return strings.Join(parts, separator)
}

const (
	osWindows = "Windows"
	osAndroid = "Android"
	osIOS     = "iOS"
	osMac     = "macOS"
	osLinux   = "Linux"
	osHarmony = "HarmonyOS"
)

// detectOS 优先采信 Client Hints 的 platform，缺失时按 UA 特征判定。
// Android 判定必须早于 Linux：Android 的 UA 里同样含 "Linux"。
func detectOS(ua string, hints Hints) string {
	var osName string
	switch strings.ToLower(strings.TrimSpace(hints.Platform)) {
	case "windows":
		osName = osWindows
	case "android":
		osName = osAndroid
	case "ios":
		osName = osIOS
	case "macos":
		osName = osMac
	case "linux":
		osName = osLinux
	case "harmonyos", "openharmony":
		osName = osHarmony
	default:
		switch {
		case isHarmonyUA(ua):
			osName = osHarmony
		case strings.Contains(ua, "Windows"):
			osName = osWindows
		case strings.Contains(ua, "Android"):
			osName = osAndroid
		case strings.Contains(ua, "iPhone"), strings.Contains(ua, "iPad"), strings.Contains(ua, "iPod"):
			osName = osIOS
		case strings.Contains(ua, "Mac OS X"), strings.Contains(ua, "Macintosh"):
			osName = osMac
		case strings.Contains(ua, "Linux"), strings.Contains(ua, "X11"):
			osName = osLinux
		}
	}

	// iPad 桌面模式：Client Hints 会老实报 macOS，只能用前端判定的触摸点纠正
	if osName == osMac && isTablet(ua, hints) {
		return osIOS
	}
	return osName
}

// isHarmonyUA HarmonyOS NEXT 的 ArkWeb UA 含 OpenHarmony；纯血鸿蒙不再带 Android 标识
func isHarmonyUA(ua string) bool {
	return strings.Contains(ua, "OpenHarmony") ||
		strings.Contains(ua, "HarmonyOS") ||
		strings.Contains(ua, "ArkWeb")
}

func isTablet(ua string, hints Hints) bool {
	switch strings.ToLower(strings.TrimSpace(hints.Form)) {
	case "tablet", "ipados":
		return true
	}
	return strings.Contains(ua, "iPad")
}

// detectBrowser 顺序敏感：Edge / Opera 的 UA 同时含 Chrome 与 Safari 标识
func detectBrowser(ua string) string {
	switch {
	case strings.Contains(ua, "Edg/"):
		return "Edge"
	case strings.Contains(ua, "OPR/"), strings.Contains(ua, "Opera"):
		return "Opera"
	case strings.Contains(ua, "Firefox/"):
		return "Firefox"
	case strings.Contains(ua, "Chrome/"), strings.Contains(ua, "Chromium"):
		return "Chrome"
	case strings.Contains(ua, "Safari/"):
		return "Safari"
	}
	return ""
}

// windowsVersion Client Hints 规范：platformVersion 13.0.0 及以上为 Windows 11，
// 1.0.0 ~ 10.0.0 为 Windows 10；其余（含空值）不猜，只展示 "Windows"。
func windowsVersion(raw string) string {
	raw = strings.Trim(strings.TrimSpace(raw), `"`)
	if raw == "" {
		return ""
	}
	major, err := strconv.Atoi(strings.SplitN(raw, ".", 2)[0])
	if err != nil {
		return ""
	}
	switch {
	case major >= 13:
		return "11"
	case major >= 1:
		return "10"
	}
	return ""
}

// deviceWithModel 机型解析顺序：
//  1. modelAliases 补丁表（库的缺口与错误修正，优先级最高）
//  2. 型号库给出的宣传名（库把地区/运营商后缀归一到同一机型）
//  3. modelSeries 系列前缀（同系列多地区后缀共用一个宣传名）
//  4. 型号库给出的品牌 + 原始代码
//  5. modelBrand 前缀规则兜底
//
// 任何一层都拿不到型号时返回空串，由调用方降级到「系统 + 设备类型」。
func deviceWithModel(ua string, hints Hints) string {
	model := strings.TrimSpace(decodeHint(hints.Model))
	if model == "" {
		model = uaAndroidModel(ua)
	}

	if model != "" {
		if alias, ok := modelAliases[strings.ToUpper(model)]; ok {
			return alias
		}
	}

	brand, name := lookupModel(ua, hints)
	// 库只有把代码翻译成宣传名才算有价值；原样返回代码时继续往下走
	if name != "" && !strings.EqualFold(name, model) {
		return joinBrandModel(brand, name)
	}

	if model != "" {
		if series := seriesName(model); series != "" {
			return series
		}
	}
	if brand != "" && name != "" {
		return joinBrandModel(brand, name)
	}

	if model == "" {
		return ""
	}
	if brand := modelBrand(model); brand != "" {
		return brand + " " + model
	}
	return model
}

// seriesName 按系列前缀匹配宣传名，如 SM-S9420 → Samsung Galaxy S26
func seriesName(model string) string {
	upper := strings.ToUpper(model)
	for _, rule := range modelSeries {
		if strings.HasPrefix(upper, rule.prefix) {
			return rule.name
		}
	}
	return ""
}

// uaAndroidModel 老版本 UA（Chrome 110 之前）还带真实型号；冻结后只剩 "K"
func uaAndroidModel(ua string) string {
	idx := strings.Index(ua, "Android ")
	if idx < 0 {
		return ""
	}
	rest := ua[idx+len("Android "):]
	cut := strings.Index(rest, "; ")
	if cut < 0 {
		return ""
	}
	rest = rest[cut+2:]

	if end := strings.IndexAny(rest, ";)"); end >= 0 {
		rest = rest[:end]
	}
	if end := strings.Index(rest, " Build/"); end >= 0 {
		rest = rest[:end]
	}

	model := strings.TrimSpace(rest)
	if isPlaceholderModel(model) {
		return ""
	}
	return model
}

// isPlaceholderModel 冻结后的 UA 用 "K" 占位，Firefox 的这段是 "Mobile"，
// 都不是机型，展示出来只会误导
func isPlaceholderModel(model string) bool {
	switch strings.ToLower(model) {
	case "", "k", "unknown", "mobile", "tablet", "desktop":
		return true
	}
	return strings.HasPrefix(strings.ToLower(model), "rv:")
}

// androidVersion 优先 Client Hints：UA 冻结后 Android 版本被固定成 "10"，
// 直接展示会把 Android 15 的机器说成 Android 10，所以 UA 里读到 10 时宁可不写版本。
func androidVersion(ua string, hints Hints) string {
	if major := majorVersion(hints.PlatformVersion); major != "" {
		return "Android " + major
	}
	if fromUA := uaAndroidVersion(ua); fromUA != "" && fromUA != "10" {
		return "Android " + fromUA
	}
	return "Android"
}

func uaAndroidVersion(ua string) string {
	const marker = "Android "
	idx := strings.Index(ua, marker)
	if idx < 0 {
		return ""
	}
	rest := ua[idx+len(marker):]
	if end := strings.IndexAny(rest, ";)"); end >= 0 {
		rest = rest[:end]
	}
	return strings.TrimSpace(rest)
}

// majorVersion 取 "14.0.0" / "15.0.0" 的主版本号
func majorVersion(raw string) string {
	raw = strings.Trim(strings.TrimSpace(raw), `"`)
	if raw == "" {
		return ""
	}
	major := strings.SplitN(raw, ".", 2)[0]
	if !isDigits(major) || major == "0" {
		return ""
	}
	return major
}

// iosVersion 从 "CPU iPhone OS 17_1 like Mac OS X" 里取 17.1；
// iPad 桌面模式的 UA 没有 " like Mac OS X"，因此只返回系统名
func iosVersion(ua, name string) string {
	marker := strings.Index(ua, " like Mac OS X")
	if marker < 0 {
		return name
	}
	head := ua[:marker]
	at := strings.LastIndex(head, "OS ")
	if at < 0 {
		return name
	}
	version := strings.ReplaceAll(strings.TrimSpace(head[at+len("OS "):]), "_", ".")
	if version == "" {
		return name
	}
	return name + " " + version
}

// decodeHint header 只允许 ISO-8859-1，前端对型号做了 URL 编码以兼容非 ASCII
func decodeHint(raw string) string {
	raw = strings.Trim(strings.TrimSpace(raw), `"`)
	if raw == "" {
		return raw
	}
	if decoded, err := url.QueryUnescape(raw); err == nil {
		return decoded
	}
	return raw
}

// modelBrand 型号代码前缀 → 厂商。仅在映射表未命中时兜底，
// 因此前缀宁可少写也不要写宽（CPH 同时被 OPPO 与 OnePlus 使用）。
func modelBrand(model string) string {
	upper := strings.ToUpper(model)
	for _, rule := range brandPrefixes {
		if strings.HasPrefix(upper, rule.prefix) {
			return rule.brand
		}
	}
	// 小米 / Redmi 常用「年份+周数」开头的纯数字代码，如 23127PN0CC
	if len(upper) >= 8 && isDigits(upper[:2]) {
		return "Xiaomi"
	}
	return ""
}

func isDigits(s string) bool {
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return s != ""
}
