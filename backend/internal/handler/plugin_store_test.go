package handler

import (
	"reflect"
	"strings"
	"testing"
)

func TestParsePluginArtifactFile(t *testing.T) {
	sha := strings.Repeat("a", 64)
	cases := []struct {
		name    string
		file    string
		wantSHA string
		wantExt string
		wantOK  bool
	}{
		{"zip 命中", sha + ".zip", sha, ".zip", true},
		{"js 命中", sha + ".js", sha, ".js", true},
		{"大写十六进制不命中", strings.Repeat("A", 64) + ".zip", "", "", false},
		{"位数不足不命中", strings.Repeat("a", 63) + ".zip", "", "", false},
		{"不支持的扩展名", sha + ".exe", "", "", false},
		{"空文件名", "", "", "", false},
	}
	for _, tc := range cases {
		gotSHA, gotExt, ok := parsePluginArtifactFile(tc.file)
		if ok != tc.wantOK || gotSHA != tc.wantSHA || gotExt != tc.wantExt {
			t.Errorf("%s: parsePluginArtifactFile(%q) = (%q, %q, %v), want (%q, %q, %v)",
				tc.name, tc.file, gotSHA, gotExt, ok, tc.wantSHA, tc.wantExt, tc.wantOK)
		}
	}
}

func TestParsePluginListChannels(t *testing.T) {
	cases := []struct {
		raw  string
		want []string
	}{
		{"", nil},
		{"trusted-js", []string{"trusted-js"}},
		{" trusted-js , theme ", []string{"trusted-js", "theme"}},
		{"amll-player,theme,theme", []string{"amll-player", "theme"}},
		{"trusted-js,", []string{"trusted-js"}},
		{"unknown", nil},
		{"trusted-js,unknown", nil},
		{" , ", nil},
	}
	for _, tc := range cases {
		got := parsePluginListChannels(tc.raw)
		if !reflect.DeepEqual(got, tc.want) {
			t.Errorf("parsePluginListChannels(%q) = %#v, want %#v", tc.raw, got, tc.want)
		}
	}
}
