package service

import (
	"errors"
	"testing"

	"github.com/amll-dev/amll-hub/backend/internal/model"
)

func TestValidateAmllPreferences(t *testing.T) {
	valid := model.DefaultUserPreferences().AMLL
	if err := validateAmllPreferences(&valid); err != nil {
		t.Fatalf("default preferences should be valid: %v", err)
	}
	for _, lang := range []string{"", "auto", "zh-CN", "zh-Hant-TW"} {
		p := model.DefaultUserPreferences().AMLL
		p.TranslationLanguage = lang
		if err := validateAmllPreferences(&p); err != nil {
			t.Errorf("translation language %q should be valid: %v", lang, err)
		}
	}

	tests := []struct {
		name   string
		mutate func(*model.AmllPreferences)
	}{
		{"unknown renderer", func(p *model.AmllPreferences) { p.Renderer = "css-bg" }},
		{"flow speed too low", func(p *model.AmllPreferences) { p.FlowSpeed = 0 }},
		{"flow speed too high", func(p *model.AmllPreferences) { p.FlowSpeed = 20 }},
		{"fps too low", func(p *model.AmllPreferences) { p.FPS = 10 }},
		{"render scale too high", func(p *model.AmllPreferences) { p.RenderScale = 3 }},
		{"unknown size preset", func(p *model.AmllPreferences) { p.SizePreset = "gigantic" }},
		{"font weight out of range", func(p *model.AmllPreferences) { p.FontWeight = 1000 }},
		{"word fade zero", func(p *model.AmllPreferences) { p.WordFadeWidth = 0 }},
		{"unknown palette algorithm", func(p *model.AmllPreferences) { p.PaletteAlgorithm = "quantum" }},
		{"grain out of range", func(p *model.AmllPreferences) { p.Titanium.Grain = 1.2 }},
		{"metalness below zero", func(p *model.AmllPreferences) { p.Titanium.Metalness = -0.1 }},
		{"crest shift negative", func(p *model.AmllPreferences) { p.Titanium.CrestShiftMs = -1 }},
		{"spring mass too low", func(p *model.AmllPreferences) { p.PosYSpring.Mass = 0 }},
		{"spring stiffness too high", func(p *model.AmllPreferences) { p.ScaleSpring.Stiffness = 5000 }},
		{"translation language invalid characters", func(p *model.AmllPreferences) { p.TranslationLanguage = "zh CN" }},
		{"translation language too long", func(p *model.AmllPreferences) { p.TranslationLanguage = "zh-CN-ABCDEFGHIJKLMNOPQRSTUVWXYZ" }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			p := model.DefaultUserPreferences().AMLL
			tt.mutate(&p)
			if err := validateAmllPreferences(&p); !errors.Is(err, ErrInvalidInput) {
				t.Errorf("err = %v, want ErrInvalidInput", err)
			}
		})
	}
}

func TestFillUnsetAmllOptions(t *testing.T) {
	// 模拟旧前端：新增字段全为零值
	p := model.DefaultUserPreferences().AMLL
	p.PaletteAlgorithm = ""
	p.Titanium = model.AmllTitaniumOptions{}
	p.PosYSpring = model.AmllSpringParams{}
	p.ScaleSpring = model.AmllSpringParams{}

	fillUnsetAmllOptions(&p)

	def := model.DefaultUserPreferences().AMLL
	if p.PaletteAlgorithm != def.PaletteAlgorithm {
		t.Errorf("paletteAlgorithm = %q, want %q", p.PaletteAlgorithm, def.PaletteAlgorithm)
	}
	if p.Titanium != def.Titanium {
		t.Errorf("titanium = %+v, want default", p.Titanium)
	}
	if p.PosYSpring != def.PosYSpring || p.ScaleSpring != def.ScaleSpring {
		t.Errorf("spring = %+v / %+v, want default", p.PosYSpring, p.ScaleSpring)
	}
	if err := validateAmllPreferences(&p); err != nil {
		t.Errorf("filled preferences should be valid: %v", err)
	}
}

func TestValidateAmllPreferencesNormalizesText(t *testing.T) {
	p := model.DefaultUserPreferences().AMLL
	p.FontFamily = "  Noto Sans SC  "
	p.LetterSpacing = "  "
	if err := validateAmllPreferences(&p); err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if p.FontFamily != "Noto Sans SC" {
		t.Errorf("fontFamily = %q, want trimmed", p.FontFamily)
	}
	if p.LetterSpacing != "normal" {
		t.Errorf("letterSpacing = %q, want normal", p.LetterSpacing)
	}
}

func TestValidateEditorPreferences(t *testing.T) {
	valid := EditorPreferencesPatch{Opacity: 0.4, Mask: 0.2, Blur: 0, Brightness: 1}
	if err := validateEditorPreferences(&valid); err != nil {
		t.Fatalf("valid patch rejected: %v", err)
	}

	tests := []struct {
		name  string
		patch EditorPreferencesPatch
	}{
		{"opacity below 0", EditorPreferencesPatch{Opacity: -0.1, Brightness: 1}},
		{"opacity above 1", EditorPreferencesPatch{Opacity: 1.1, Brightness: 1}},
		{"mask above 1", EditorPreferencesPatch{Mask: 2, Brightness: 1}},
		{"blur above 24", EditorPreferencesPatch{Blur: 30, Brightness: 1}},
		{"brightness too low", EditorPreferencesPatch{Brightness: 0.1}},
		{"brightness too high", EditorPreferencesPatch{Brightness: 2}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if err := validateEditorPreferences(&tt.patch); !errors.Is(err, ErrInvalidInput) {
				t.Errorf("err = %v, want ErrInvalidInput", err)
			}
		})
	}
}
