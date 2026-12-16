package device

import (
	"strings"
	"sync"

	dd "github.com/skalibog/device-detector-go"
)

// 型号库：Matomo device-detector 的原生 Go 移植（内嵌正则数据库，覆盖 2000+ 品牌）。
//
// 为什么需要它：Android 的机型只能来自 Sec-CH-UA-Model，而型号代码（SM-S938B、
// 23127PN0CC…）到宣传名的对应关系是几千条数据，手写表必然追不上新机。
//
// 已知缺口由 modelAliases 补丁表覆盖（该表优先级更高）：数据库随版本更新，
// 发售后半年内的新机经常只有代码没有宣传名，个别 BBK 机型还会串成同集团另一品牌。
var (
	detectorOnce sync.Once
	detectorInst *dd.DeviceDetector
	detectorErr  error
)

func init() {
	// 异步预热：把约 200ms 的初始化 + 首次正则编译挪出登录请求路径。
	// 失败也不影响鉴权，lookupModel 会退化为只靠手写规则。
	go Warmup()
}

// Warmup 提前完成型号库初始化，可重复调用
func Warmup() {
	_, _ = detector()
}

func detector() (*dd.DeviceDetector, error) {
	detectorOnce.Do(func() {
		// 惰性编译：构造快，正则留到真正用到时编译（内嵌库本身是合法的）
		detectorInst, detectorErr = dd.New(dd.WithLazyCompile())
	})
	return detectorInst, detectorErr
}

// lookupModel 用型号库把 UA + Client Hints 还原成品牌与机型。
// 返回空串表示库不认识（或库初始化失败），由调用方继续降级。
func lookupModel(ua string, hints Hints) (brand, model string) {
	inst, err := detector()
	if err != nil || inst == nil {
		return "", ""
	}

	hintMap := map[string]any{
		"sec-ch-ua-platform-version": hints.PlatformVersion,
		"sec-ch-ua-mobile":           mobileHint(hints.Form),
	}
	if model := decodeHint(hints.Model); model != "" {
		hintMap["sec-ch-ua-model"] = model
	}
	if platform := hintPlatform(hints.Platform); platform != "" {
		hintMap["sec-ch-ua-platform"] = platform
	}

	info, err := inst.ParseWithHints(ua, dd.NewClientHintsFromMap(hintMap))
	if err != nil || info == nil {
		return "", ""
	}
	return normalizeBrand(info.Brand()), info.Model()
}

// hintPlatform 型号库靠「还原 UA」来匹配机型（把 model 拼回 UA 再跑正则），
// 它只认 Android / iOS / Windows / macOS / Linux 这类平台名；
// HarmonyOS 的型号代码与 Android 同源，按 Android 传才能命中机型。
func hintPlatform(platform string) string {
	switch strings.ToLower(strings.TrimSpace(platform)) {
	case "harmonyos", "openharmony":
		return "Android"
	}
	return platform
}

func mobileHint(form string) string {
	switch strings.ToLower(strings.TrimSpace(form)) {
	case "mobile", "tablet":
		return "?1"
	}
	return "?0"
}

// brandDisplay 数据库里的品牌写法与官方写法不一致时做归一
var brandDisplay = map[string]string{
	"Honor":   "HONOR",
	"Realme":  "realme",
	"Vivo":    "vivo",
	"Oppo":    "OPPO",
	"Nubia":   "nubia",
	"Zte":     "ZTE",
	"Lg":      "LG",
	"Htc":     "HTC",
	"Asus":    "ASUS",
	"Tcl":     "TCL",
	"Umidigi": "UMIDIGI",
}

func normalizeBrand(brand string) string {
	if display, ok := brandDisplay[brand]; ok {
		return display
	}
	return brand
}

// joinBrandModel 拼「品牌 + 机型」，避免 "Xiaomi Redmi K80 Pro" 这类冗余
func joinBrandModel(brand, model string) string {
	if model == "" {
		return ""
	}
	if brand == "" {
		return model
	}
	lowerModel := strings.ToLower(model)
	if strings.HasPrefix(lowerModel, strings.ToLower(brand)) {
		return model
	}
	// 小米集团子品牌的机型名自带品牌
	if brand == "Xiaomi" {
		for _, sub := range []string{"redmi", "poco", "mi "} {
			if strings.HasPrefix(lowerModel, sub) {
				return model
			}
		}
	}
	return brand + " " + model
}
