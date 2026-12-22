package handler

import (
	"reflect"
	"testing"
)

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
