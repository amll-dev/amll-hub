package service

import "testing"

// 与官方 amll-dev/amll-ttml-api 文档示例保持一致：同一文件名必须得到相同 ID
func TestAMLLLyricIDMatchesOfficialExample(t *testing.T) {
	const filename = "1768754400682-250306205-r6IrpmBd.ttml"
	if got := AMLLLyricID(filename); got != 269710089745311 {
		t.Fatalf("AMLLLyricID(%q) = %d, want 269710089745311", filename, got)
	}
}

func TestAMLLLyricIDIsStableAndMasked(t *testing.T) {
	first := AMLLLyricID("1702791169000-50747104-65652a93.ttml")
	second := AMLLLyricID("1702791169000-50747104-65652a93.ttml")
	if first != second {
		t.Fatalf("AMLLLyricID 不稳定: %d != %d", first, second)
	}
	if first < 0 || uint64(first) > AMLLLyricIDMask {
		t.Fatalf("AMLLLyricID 超出 53 位范围: %d", first)
	}
}

func TestAMLLCreatedAtFromFilename(t *testing.T) {
	cases := map[string]int64{
		"1768754400682-250306205-r6IrpmBd.ttml": 1768754400682,
		"not-a-timestamp.ttml":                  0,
		"":                                      0,
	}
	for filename, want := range cases {
		if got := amllCreatedAtFromFilename(filename); got != want {
			t.Errorf("amllCreatedAtFromFilename(%q) = %d, want %d", filename, got, want)
		}
	}
}

func TestFormatAMLLLrc(t *testing.T) {
	raw := `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal">
	<body><div>
		<p begin="00:01.500" end="00:04.000">First line<span ttm:role="x-bg" begin="00:01.500" end="00:03.500">bg vocal</span></p>
		<p begin="00:05.123" end="00:08.456">Second line</p>
	</div></body></tt>`
	formatted := formatAMLLLrc(raw)
	if formatted.PlainLyrics == nil || formatted.SyncedLyrics == nil {
		t.Fatalf("歌词解析结果为空: %+v", formatted)
	}
	if *formatted.PlainLyrics != "First line\n(bg vocal)\nSecond line" {
		t.Errorf("plainLyrics = %q", *formatted.PlainLyrics)
	}
	if *formatted.SyncedLyrics != "[00:01.50] First line\n[00:01.50] (bg vocal)\n[00:05.12] Second line" {
		t.Errorf("syncedLyrics = %q", *formatted.SyncedLyrics)
	}
	if formatted.Duration != 8.456 {
		t.Errorf("duration = %v, want 8.456", formatted.Duration)
	}
}

func TestFormatAMLLLrcTimestamp(t *testing.T) {
	cases := map[float64]string{
		0:      "[00:00.00]",
		1500:   "[00:01.50]",
		65123:  "[01:05.12]",
		600000: "[10:00.00]",
	}
	for ms, want := range cases {
		if got := formatAMLLLrcTimestamp(ms); got != want {
			t.Errorf("formatAMLLLrcTimestamp(%v) = %q, want %q", ms, got, want)
		}
	}
}

func TestAmllLyricMatchEnough(t *testing.T) {
	item := AMLLSongItem{
		MusicNames:  []string{"ME! (feat. Brendon Urie of Panic! At The Disco)"},
		ArtistNames: []string{"Taylor Swift", "Brendon Urie"},
	}
	if !amllLyricMatchEnough("ME!", "Taylor Swift", item) {
		t.Error("应判定为匹配")
	}
	if amllLyricMatchEnough("Completely Different Song", "Taylor Swift", item) {
		t.Error("不应判定为匹配")
	}
	if amllLyricMatchEnough("ME!", "Ed Sheeran", item) {
		t.Error("歌手不匹配时不应通过")
	}
}
