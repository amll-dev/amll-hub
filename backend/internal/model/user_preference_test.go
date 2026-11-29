package model

import "testing"

func TestUserPreferencesScan(t *testing.T) {
	// 缺字段时保留默认值
	var p UserPreferences
	if err := p.Scan([]byte(`{"amll":{"renderer":"titanium"}}`)); err != nil {
		t.Fatalf("scan: %v", err)
	}
	if p.AMLL.Renderer != "titanium" {
		t.Errorf("renderer = %q, want titanium", p.AMLL.Renderer)
	}
	if p.AMLL.FlowSpeed != DefaultUserPreferences().AMLL.FlowSpeed {
		t.Errorf("flowSpeed = %v, want default", p.AMLL.FlowSpeed)
	}
	if p.Editor.Brightness != DefaultUserPreferences().Editor.Brightness {
		t.Errorf("brightness = %v, want default", p.Editor.Brightness)
	}

	// 显式 0 值应当覆盖默认值（不透明度 0 是合法配置）
	var zero UserPreferences
	if err := zero.Scan([]byte(`{"editor":{"opacity":0}}`)); err != nil {
		t.Fatalf("scan: %v", err)
	}
	if zero.Editor.Opacity != 0 {
		t.Errorf("opacity = %v, want 0", zero.Editor.Opacity)
	}

	// nil / 空对象回落到默认值
	var empty UserPreferences
	if err := empty.Scan(nil); err != nil {
		t.Fatalf("scan nil: %v", err)
	}
	if empty.AMLL.Renderer != DefaultUserPreferences().AMLL.Renderer {
		t.Errorf("renderer = %q, want default", empty.AMLL.Renderer)
	}
}

func TestUserPreferencesValueRoundTrip(t *testing.T) {
	in := DefaultUserPreferences()
	in.AMLL.Renderer = "pixi"
	in.Editor.BackgroundKey = "user-background/alice-1.webp"

	v, err := in.Value()
	if err != nil {
		t.Fatalf("value: %v", err)
	}
	bytes, ok := v.([]byte)
	if !ok {
		t.Fatalf("value type = %T, want []byte", v)
	}
	var out UserPreferences
	if err := out.Scan(bytes); err != nil {
		t.Fatalf("scan: %v", err)
	}
	if out.AMLL.Renderer != "pixi" || out.Editor.BackgroundKey != in.Editor.BackgroundKey {
		t.Errorf("round trip mismatch: %+v", out)
	}
}
