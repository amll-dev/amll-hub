package device

// modelAliases 型号补丁表
var modelAliases = map[string]string{
	// ── 华为 Mate 90 / Mate 80 系列 ──
	"HLS-AL00": "Huawei Mate 90",
	"CMS-AL20": "Huawei Mate 90 Pro",
	"VYG-AL00": "Huawei Mate 80",
	"VYG-AL30": "Huawei Mate 80",
	"SGT-AL00": "Huawei Mate 80 Pro",
	"SGT-AL50": "Huawei Mate 80 Pro",
	"SGT-AL10": "Huawei Mate 80 Pro Max",
	"SGU-AL10": "Huawei Mate 80 RS 非凡大师",

	// ── 一加 15 / 15T ──
	"PLK110":  "OnePlus 15",
	"CPH2745": "OnePlus 15",
	"CPH2747": "OnePlus 15",
	"PLZ110":  "OnePlus 15T",

	// ── 一加 Ace 6 系列 ──
	"PLQ110": "OnePlus Ace 6",
	"PLR110": "OnePlus Ace 6T",

	// OPPO Find X10
	"PMW110": "OPPO Find X10",
	// 荣耀 Magic9 / WIN2
	"MLY-AN00": "HONOR Magic9",
	"BRM-AN00": "HONOR WIN2",
	// 小米 18 系列
	"M154FF": "Xiaomi 18 Pro",
	"M610BB": "Xiaomi 18 Pro Max",
	"M261DB": "Xiaomi 18",
	// iQOO 16
	"V2606A": "iQOO 16",
	// Redmi K90
	"2510DRK44C": "Redmi K90",

	// vivo X300（V2509A 国行 / V2515 海外）
	"V2509A": "vivo X300",
	"V2515":  "vivo X300",
	// OPPO Reno15 / Reno15 Pro
	"PLW110": "OPPO Reno15",
	"PLV110": "OPPO Reno15 Pro",
	// nubia Z80 Ultra
	"NX741J": "nubia Z80 Ultra",
	// iQOO Neo11 / Neo11 至尊版
	"V2520A": "iQOO Neo11",
	"V2573A": "iQOO Neo11 至尊版",
	// 一加 Ace 6 至尊版
	"PMB110": "OnePlus Ace 6 至尊版",
	// 一加 Ace 7
	"PYF110": "OnePlus Ace 7",
	"PMS110": "OnePlus Ace 7 Pro",
	// 一加 16
	"PYB110": "OnePlus 16",
	// OPPO Find X10 Pro Max
	"PMX110": "OPPO Find X10 Pro Max",

	// 华为 nova 15
	"PSN-AL00": "Huawei nova 15",
	// 真我 Neo8
	"RMX8899": "realme Neo8",
	// 荣耀 Power2
	"SER-AN00": "HONOR Power2",
	// 红魔 11 Pro
	"NX809J": "Red Magic 11 Pro",
	// Redmi Note 15 系列
	"2510DRA23E": "Redmi Note 15",
	"25098RA98G": "Redmi Note 15 5G",
	"25100RA69G": "Redmi Note 15 Pro",
	"25080RABDG": "Redmi Note 15 Pro 5G",
}

// modelSeries 型号前缀 系列名
var modelSeries = []struct{ prefix, name string }{
	{"SM-S948", "Samsung Galaxy S26 Ultra"},
	{"SM-S947", "Samsung Galaxy S26+"},
	{"SM-S942", "Samsung Galaxy S26"},
	{"SM-A576", "Samsung Galaxy A57 5G"},
	{"SM-A376", "Samsung Galaxy A37 5G"},
	{"SM-A276", "Samsung Galaxy A27 5G"},
	{"SM-A175", "Samsung Galaxy A17"},
}

var brandPrefixes = []struct{ prefix, brand string }{
	{"SM-", "Samsung"},
	{"GT-", "Samsung"},
	{"PIXEL", "Google"},
	{"ALN-", "Huawei"},
	{"MNA-", "Huawei"},
	{"ELS-", "Huawei"},
	{"NOH-", "Huawei"},
	{"LIO-", "Huawei"},
	{"HLS-", "Huawei"},
	{"CMS-", "Huawei"},
	{"VYG-", "Huawei"},
	{"SGT-", "Huawei"},
	{"SGU-", "Huawei"},
	{"BVL-", "HONOR"},
	{"PGT-", "HONOR"},
	{"ANY-", "HONOR"},
	{"ELP-", "HONOR"},
	{"RMX", "realme"},
	{"M2", "Xiaomi"},
	{"XQ-", "Sony"},
	{"XT2", "Motorola"},
	{"NX", "nubia"},
	{"MZ-", "Meizu"},
	{"ASUS_", "ASUS"},
}
