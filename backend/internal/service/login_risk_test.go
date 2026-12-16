package service

import (
	"encoding/json"
	"testing"
)

// 设备记录值必须同时兼容扩展前的纯时间戳旧值与新 JSON，否则老用户列表会整条丢失
func TestParseLoginDeviceRecord(t *testing.T) {
	jsonValue, _ := json.Marshal(loginDeviceRecord{
		Name:     "Samsung Galaxy S24 Ultra · Android 14 · Chrome",
		IP:       "1.2.3.4",
		Location: "中国 浙江 杭州",
		LastSeen: 1765000000,
	})

	cases := []struct {
		name  string
		value string
		want  loginDeviceRecord
	}{
		{
			name:  "新 JSON 记录",
			value: string(jsonValue),
			want:  loginDeviceRecord{Name: "Samsung Galaxy S24 Ultra · Android 14 · Chrome", IP: "1.2.3.4", Location: "中国 浙江 杭州", LastSeen: 1765000000},
		},
		{
			name:  "旧值只有时间戳",
			value: "1765000000",
			want:  loginDeviceRecord{LastSeen: 1765000000},
		},
		{
			name:  "空值与垃圾值",
			value: "not-a-record",
			want:  loginDeviceRecord{},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := parseLoginDeviceRecord(tc.value); got != tc.want {
				t.Fatalf("parseLoginDeviceRecord(%q) = %+v, want %+v", tc.value, got, tc.want)
			}
		})
	}
}
