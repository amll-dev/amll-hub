package device

import (
	"net/url"
	"testing"
)

// 真实 UA 样本：冻结后的 Android Chrome 只剩 "Android 10; K"
const (
	uaWindowsChrome = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36"
	uaAndroidChrome = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36"
	uaAndroidOld    = "Mozilla/5.0 (Linux; Android 9; SM-G960F Build/PPR1.180610.011) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Mobile Safari/537.36"
	uaAndroidFF     = "Mozilla/5.0 (Android 14; Mobile; rv:132.0) Gecko/132.0 Firefox/132.0"
	uaiPhone        = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1"
	uaiPad          = "Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1"
	uaiPadDesktop   = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"
	uaMacChrome     = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36"
	uaLinuxChrome   = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36"
	// HarmonyOS NEXT：ArkWeb 内核，不带 Android 标识，也不含机型
	uaHarmonyArkWeb = "Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36 ArkWeb/4.1.6.1 Mobile"
	uaOnePlus13     = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36"
)

func TestDescribe(t *testing.T) {
	tests := []struct {
		name  string
		ua    string
		hints Hints
		want  string
	}{
		{
			name:  "Windows 11 有 platformVersion",
			ua:    uaWindowsChrome,
			hints: Hints{Platform: "Windows", PlatformVersion: "15.0.0"},
			want:  "Windows 11 桌面设备 · Chrome",
		},
		{
			name:  "Windows 10 有 platformVersion",
			ua:    uaWindowsChrome,
			hints: Hints{Platform: "Windows", PlatformVersion: "10.0.0"},
			want:  "Windows 10 桌面设备 · Chrome",
		},
		{
			name: "Windows 缺 platformVersion（Firefox 等）不猜版本",
			ua:   uaWindowsChrome,
			want: "Windows 桌面设备 · Chrome",
		},
		{
			name:  "Android 映射表命中",
			ua:    uaAndroidChrome,
			hints: Hints{Platform: "Android", Model: "SM-S928B", PlatformVersion: "14.0.0"},
			want:  "Samsung Galaxy S24 Ultra · Android 14 · Chrome",
		},
		{
			name:  "Android 映射表未命中回退品牌 + 原始代码",
			ua:    uaAndroidChrome,
			hints: Hints{Platform: "Android", Model: "SM-A075F", PlatformVersion: "14.0.0"},
			want:  "Samsung SM-A075F · Android 14 · Chrome",
		},
		{
			name:  "型号库能补出品牌（UA 里没有品牌信息）",
			ua:    uaAndroidChrome,
			hints: Hints{Platform: "Android", Model: "Nexus 5X", PlatformVersion: "14.0.0"},
			want:  "Google Nexus 5X · Android 14 · Chrome",
		},
		{
			name:  "Android 型号经 URL 编码传输",
			ua:    uaAndroidChrome,
			hints: Hints{Platform: "Android", Model: "Galaxy%20S24%20Ultra", PlatformVersion: "14.0.0"},
			want:  "Samsung Galaxy S24 Ultra · Android 14 · Chrome",
		},
		{
			name: "小米年份代码识别为 Xiaomi",
			ua:   uaAndroidChrome,
			hints: Hints{
				Platform: "Android", Model: "23127PN0CC", PlatformVersion: "14.0.0",
			},
			want: "Xiaomi 14 · Android 14 · Chrome",
		},
		{
			name: "冻结 UA 且无 Hints 时不展示被冻结的 Android 10",
			ua:   uaAndroidChrome,
			want: "Android 设备 · Android · Chrome",
		},
		{
			name: "Android 无 Hints（Firefox）只到系统层",
			ua:   uaAndroidFF,
			want: "Android 设备 · Android 14 · Firefox",
		},
		{
			name: "旧版 UA 自带型号",
			ua:   uaAndroidOld,
			want: "Samsung Galaxy S9 · Android 9 · Chrome",
		},
		{
			name: "华为 Mate 90（ArkWeb 不带 platform 提示，靠 UA 判 HarmonyOS + 补丁表给型号）",
			ua:   uaHarmonyArkWeb,
			// ArkWeb 不一定发送 Client Hints，platform 留空才符合真实情况
			hints: Hints{Model: "HLS-AL00"},
			want:  "Huawei Mate 90 · HarmonyOS · Chrome",
		},
		{
			name:  "华为 Mate 80 Pro Max（补丁表）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "SGT-AL10", PlatformVersion: "15.0.0"},
			want:  "Huawei Mate 80 Pro Max · Android 15 · Chrome",
		},
		{
			name:  "三星 Galaxy S25 Ultra（库直出宣传名）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "SM-S938B", PlatformVersion: "15.0.0"},
			want:  "Samsung Galaxy S25 Ultra · Android 15 · Chrome",
		},
		{
			name:  "红米 K80 Pro（库把子品牌机型名带出来，不重复小米前缀）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "24122RKC7C", PlatformVersion: "15.0.0"},
			want:  "Redmi K80 Pro · Android 15 · Chrome",
		},
		{
			name:  "摩托罗拉（长尾品牌，库认得）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "XT2451-4", PlatformVersion: "14.0.0"},
			want:  "Motorola Moto Razr 50 Ultra · Android 14 · Chrome",
		},
		{
			name:  "索尼 Xperia",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "XQ-EC72", PlatformVersion: "14.0.0"},
			want:  "Sony Xperia 1 VI · Android 14 · Chrome",
		},
		{
			name:  "Nothing Phone",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "A142", PlatformVersion: "14.0.0"},
			want:  "Nothing Phone 2a · Android 14 · Chrome",
		},
		{
			name:  "华硕 ROG（品牌写法归一为 ASUS）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "ASUS_AI2401_A", PlatformVersion: "14.0.0"},
			want:  "ASUS ROG Phone 8 · Android 14 · Chrome",
		},
		{
			name: "HarmonyOS 无型号时停在设备层",
			ua:   uaHarmonyArkWeb,
			want: "Huawei 设备 · HarmonyOS · Chrome",
		},
		{
			name:  "一加 13 国行代码",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "PJZ110", PlatformVersion: "15.0.0"},
			want:  "OnePlus 13 · Android 15 · Chrome",
		},
		{
			name:  "一加 15 海外代码",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "CPH2747", PlatformVersion: "16.0.0"},
			want:  "OnePlus 15 · Android 16 · Chrome",
		},
		{
			name:  "一加 Ace 6T（库未收录，靠补丁表）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "PLR110", PlatformVersion: "16.0.0"},
			want:  "OnePlus Ace 6T · Android 16 · Chrome",
		},
		{
			name:  "一加 Ace 6（库未收录，靠补丁表）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "PLQ110", PlatformVersion: "16.0.0"},
			want:  "OnePlus Ace 6 · Android 16 · Chrome",
		},
		{
			name:  "一加 15T（库未收录，靠补丁表）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "PLZ110", PlatformVersion: "16.0.0"},
			want:  "OnePlus 15T · Android 16 · Chrome",
		},
		{
			name:  "荣耀 Power2（库未收录）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "SER-AN00", PlatformVersion: "15.0.0"},
			want:  "HONOR Power2 · Android 15 · Chrome",
		},
		{
			name:  "红魔 11 Pro（库未收录）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "NX809J", PlatformVersion: "16.0.0"},
			want:  "Red Magic 11 Pro · Android 16 · Chrome",
		},
		{
			name:  "Redmi Note 15 Pro（库未收录）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "25100RA69G", PlatformVersion: "16.0.0"},
			want:  "Redmi Note 15 Pro · Android 16 · Chrome",
		},
		{
			name:  "一加 Ace 7 Pro（库未收录）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "PMS110", PlatformVersion: "17.0.0"},
			want:  "OnePlus Ace 7 Pro · Android 17 · Chrome",
		},
		{
			name:  "一加 16（库未收录）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "PYB110", PlatformVersion: "17.0.0"},
			want:  "OnePlus 16 · Android 17 · Chrome",
		},
		{
			name:  "OPPO Find X10 Pro Max（库未收录）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "PMX110", PlatformVersion: "17.0.0"},
			want:  "OPPO Find X10 Pro Max · Android 17 · Chrome",
		},
		{
			name:  "一加 Ace 7（2026-10 上市，库未收录）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "PYF110", PlatformVersion: "17.0.0"},
			want:  "OnePlus Ace 7 · Android 17 · Chrome",
		},
		{
			name:  "vivo X300 国行代码",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "V2509A", PlatformVersion: "16.0.0"},
			want:  "vivo X300 · Android 16 · Chrome",
		},
		{
			name:  "OPPO Reno15 Pro",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "PLV110", PlatformVersion: "16.0.0"},
			want:  "OPPO Reno15 Pro · Android 16 · Chrome",
		},
		{
			name:  "nubia Z80 Ultra",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "NX741J", PlatformVersion: "16.0.0"},
			want:  "nubia Z80 Ultra · Android 16 · Chrome",
		},
		{
			name:  "Galaxy A57 5G 按系列前缀归一",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "SM-A5760", PlatformVersion: "16.0.0"},
			want:  "Samsung Galaxy A57 5G · Android 16 · Chrome",
		},
		{
			name:  "Redmi K90（库只给代码，靠补丁表）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "2510DRK44C", PlatformVersion: "16.0.0"},
			want:  "Redmi K90 · Android 16 · Chrome",
		},
		{
			name:  "iQOO 16（库未收录，靠补丁表）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "V2606A", PlatformVersion: "17.0.0"},
			want:  "iQOO 16 · Android 17 · Chrome",
		},
		{
			name:  "荣耀 Magic9（库未收录，靠补丁表）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "MLY-AN00", PlatformVersion: "17.0.0"},
			want:  "HONOR Magic9 · Android 17 · Chrome",
		},
		{
			name:  "OPPO Find X10（库未收录，靠补丁表）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "PMW110", PlatformVersion: "17.0.0"},
			want:  "OPPO Find X10 · Android 17 · Chrome",
		},
		{
			name:  "小米 18 Pro（库未收录，靠补丁表）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "M154FF", PlatformVersion: "17.0.0"},
			want:  "Xiaomi 18 Pro · Android 17 · Chrome",
		},
		{
			name:  "Galaxy S26 系列按前缀归一（库只给代码）",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "SM-S942U1", PlatformVersion: "16.0.0"},
			want:  "Samsung Galaxy S26 · Android 16 · Chrome",
		},
		{
			name:  "Galaxy S26 Ultra 国行后缀",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "SM-S9480", PlatformVersion: "16.0.0"},
			want:  "Samsung Galaxy S26 Ultra · Android 16 · Chrome",
		},
		{
			name:  "realme 只靠前缀判品牌",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "RMX9999", PlatformVersion: "14.0.0"},
			want:  "realme RMX9999 · Android 14 · Chrome",
		},
		{
			name:  "OPPO Find X7 Ultra：库直接给出品牌与宣传名",
			ua:    uaOnePlus13,
			hints: Hints{Platform: "Android", Model: "PHY110", PlatformVersion: "14.0.0"},
			want:  "OPPO Find X7 Ultra · Android 14 · Chrome",
		},
		{
			name:  "iPhone",
			ua:    uaiPhone,
			hints: Hints{Form: "mobile"},
			want:  "Apple iPhone · iOS 17.1 · Safari",
		},
		{
			name: "iPad 原生 UA",
			ua:   uaiPad,
			want: "Apple iPad · iPadOS 16.6 · Safari",
		},
		{
			name:  "iPad 桌面模式靠 Form 纠正",
			ua:    uaiPadDesktop,
			hints: Hints{Platform: "macOS", Form: "tablet"},
			want:  "Apple iPad · iPadOS · Safari",
		},
		{
			name: "iPad 桌面模式未上报 Form 时按 Mac 展示",
			ua:   uaiPadDesktop,
			want: "Apple Mac · Safari",
		},
		{
			name:  "macOS 不展示冻结的版本号",
			ua:    uaMacChrome,
			hints: Hints{Platform: "macOS", PlatformVersion: "14.5.0"},
			want:  "Apple Mac · Chrome",
		},
		{
			name: "Linux",
			ua:   uaLinuxChrome,
			want: "Linux 桌面设备 · Chrome",
		},
		{
			name: "空 UA",
			want: "未知设备",
		},
		{
			name: "只有浏览器标识",
			ua:   "Chrome/141.0.0.0",
			want: "Chrome",
		},
		{
			name:  "Hints Platform 大小写不敏感",
			ua:    uaWindowsChrome,
			hints: Hints{Platform: "windows", PlatformVersion: "13.0.0"},
			want:  "Windows 11 桌面设备 · Chrome",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := Describe(tt.ua, tt.hints); got != tt.want {
				t.Fatalf("Describe() = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestWindowsVersion(t *testing.T) {
	cases := map[string]string{
		"13.0.0": "11",
		"15.0.0": "11",
		"10.0.0": "10",
		"1.0.0":  "10",
		"0.1.0":  "",
		"":       "",
		"abc":    "",
	}
	for raw, want := range cases {
		if got := windowsVersion(raw); got != want {
			t.Fatalf("windowsVersion(%q) = %q, want %q", raw, got, want)
		}
	}
}

// TestPatchTableWired 保证补丁表每一条都真的能生效：
// 键写成小写、模型段拼错之类的问题，靠人眼看不出来
func TestPatchTableWired(t *testing.T) {
	for code, want := range modelAliases {
		hints := Hints{Platform: "Android", Model: url.QueryEscape(code), PlatformVersion: "16.0.0"}
		if got := deviceWithModel(uaAndroidChrome, hints); got != want {
			t.Errorf("补丁表 %s 未生效：得到 %q，期望 %q", code, got, want)
		}
	}
}

// TestSeriesWired 保证系列前缀规则能命中带地区后缀的真实代码
func TestSeriesWired(t *testing.T) {
	for _, rule := range modelSeries {
		code := rule.prefix + "B"
		hints := Hints{Platform: "Android", Model: code, PlatformVersion: "16.0.0"}
		if got := deviceWithModel(uaAndroidChrome, hints); got != rule.name {
			t.Errorf("系列规则 %s 未生效（%s 得到 %q）", rule.prefix, code, got)
		}
	}
}
