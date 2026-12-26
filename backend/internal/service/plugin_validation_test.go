package service

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testLimits() PluginContainerLimits {
	return PluginContainerLimits{
		MaxContainerBytes: 48 << 20,
		MaxTotalBytes:     64 << 20,
		MaxEntryBytes:     33 << 20,
		MaxManifestBytes:  4 << 20,
		MaxEntries:        64,
	}
}

func buildTestZip(t *testing.T, files map[string][]byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatalf("create zip entry %s: %v", name, err)
		}
		if _, err := w.Write(content); err != nil {
			t.Fatalf("write zip entry %s: %v", name, err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("close zip: %v", err)
	}
	return buf.Bytes()
}

func trustedManifest() map[string]any {
	return map[string]any{
		"id":           "test.js",
		"name":         "Test",
		"version":      "1.0.0",
		"apiVersion":   0,
		"kind":         "function",
		"runtime":      "trusted-js",
		"entry":        "index.js",
		"capabilities": []any{},
	}
}

func trustedZip(t *testing.T) []byte {
	t.Helper()
	descriptor := map[string]any{
		"packageVersion": 0,
		"manifest":       trustedManifest(),
	}
	raw, err := json.Marshal(descriptor)
	if err != nil {
		t.Fatalf("marshal descriptor: %v", err)
	}
	return buildTestZip(t, map[string][]byte{
		"manifest.json":   raw,
		"assets/index.js": []byte("export function activate() {}"),
	})
}

func themeManifest() map[string]any {
	return map[string]any{
		"id":              "test.theme",
		"name":            "Theme",
		"version":         "1.0.0",
		"kind":            "theme",
		"themeApiVersion": 0,
		"runtime":         "none",
		"appearance":      "both",
		"tokens":          "theme/tokens.json",
	}
}

func TestPluginValidator_ValidTrustedJS(t *testing.T) {
	v := NewPluginValidator(testLimits())
	result := v.Validate(trustedZip(t))
	if !result.OK {
		t.Fatalf("expected ok, got issues: %+v", result.Issues)
	}
	if result.Kind != PluginKindTrustedJS {
		t.Fatalf("kind = %q, want trusted-js", result.Kind)
	}
	if result.Manifest["id"] != "test.js" {
		t.Fatalf("manifest id = %v", result.Manifest["id"])
	}
}

func TestPluginValidator_ValidTheme(t *testing.T) {
	descriptor := map[string]any{
		"packageVersion": 0,
		"manifest":       themeManifest(),
		"tokens":         map[string]any{"tokenVersion": 0},
	}
	raw, err := json.Marshal(descriptor)
	if err != nil {
		t.Fatal(err)
	}
	v := NewPluginValidator(testLimits())
	result := v.Validate(buildTestZip(t, map[string][]byte{"manifest.json": raw}))
	if !result.OK {
		t.Fatalf("expected ok, got issues: %+v", result.Issues)
	}
	if result.Kind != PluginKindTheme {
		t.Fatalf("kind = %q, want theme", result.Kind)
	}
}

func TestPluginValidator_RejectsNonZip(t *testing.T) {
	v := NewPluginValidator(testLimits())
	if result := v.Validate([]byte(`{"manifest":{}}`)); result.OK {
		t.Fatal("JSON container must be rejected")
	}
	if result := v.Validate([]byte("not a package")); result.OK {
		t.Fatal("unknown format must be rejected")
	}
}

func TestPluginValidator_RejectsInvalidUTF8Entry(t *testing.T) {
	descriptor := map[string]any{"packageVersion": 0, "manifest": trustedManifest()}
	raw, _ := json.Marshal(descriptor)
	v := NewPluginValidator(testLimits())
	result := v.Validate(buildTestZip(t, map[string][]byte{
		"manifest.json":   raw,
		"assets/index.js": {0xff},
	}))
	if result.OK {
		t.Fatal("invalid UTF-8 entry must be rejected")
	}
}

func TestPluginValidator_RejectsMissingAndExtraFiles(t *testing.T) {
	descriptor := map[string]any{"packageVersion": 0, "manifest": trustedManifest()}
	raw, _ := json.Marshal(descriptor)
	v := NewPluginValidator(testLimits())

	missing := v.Validate(buildTestZip(t, map[string][]byte{"manifest.json": raw}))
	if missing.OK {
		t.Fatal("missing assets entry must be rejected")
	}
	extra := v.Validate(buildTestZip(t, map[string][]byte{
		"manifest.json":   raw,
		"assets/index.js": []byte("export {}"),
		"extra.txt":       []byte("x"),
	}))
	if extra.OK {
		t.Fatal("extra file must be rejected")
	}
}

func TestPluginValidator_RejectsUnsafePaths(t *testing.T) {
	descriptor := map[string]any{"packageVersion": 0, "manifest": trustedManifest()}
	raw, _ := json.Marshal(descriptor)
	v := NewPluginValidator(testLimits())
	cases := []string{
		"../assets/index.js",
		"/assets/index.js",
		`assets\index.js`,
		"assets//index.js",
	}
	for _, name := range cases {
		result := v.Validate(buildTestZip(t, map[string][]byte{
			"manifest.json": raw,
			name:            []byte("export {}"),
		}))
		if result.OK {
			t.Errorf("unsafe entry %q must be rejected", name)
		}
	}
}

func TestPluginValidator_RejectsTooManyEntries(t *testing.T) {
	descriptor := map[string]any{"packageVersion": 0, "manifest": trustedManifest()}
	raw, _ := json.Marshal(descriptor)
	files := map[string][]byte{
		"manifest.json":   raw,
		"assets/index.js": []byte("export {}"),
	}
	for i := 0; i < 64; i++ {
		files["resources/x"+strings.Repeat("a", i+1)+".json"] = []byte("{}")
	}
	v := NewPluginValidator(testLimits())
	result := v.Validate(buildTestZip(t, files))
	if result.OK {
		t.Fatal("too many entries must be rejected")
	}
}

func TestPluginValidator_RejectsReservedBuiltinRuntime(t *testing.T) {
	manifest := trustedManifest()
	manifest["runtime"] = "builtin"
	descriptor := map[string]any{"packageVersion": 0, "manifest": manifest}
	raw, _ := json.Marshal(descriptor)
	v := NewPluginValidator(testLimits())
	result := v.Validate(buildTestZip(t, map[string][]byte{
		"manifest.json":   raw,
		"assets/index.js": []byte("export {}"),
	}))
	if result.OK {
		t.Fatal("builtin runtime must be rejected for store uploads")
	}
}

func TestPluginValidator_ResourcesFromManifest(t *testing.T) {
	manifest := trustedManifest()
	manifest["overrides"] = []any{
		map[string]any{
			"pluginId": "test.target",
			"kind":     "localization",
			"entry":    "strings/zh-CN.json",
		},
	}
	manifest["dependencies"] = []any{
		map[string]any{"id": "test.target", "version": "*"},
	}
	descriptor := map[string]any{"packageVersion": 0, "manifest": manifest}
	raw, _ := json.Marshal(descriptor)
	v := NewPluginValidator(testLimits())
	ok := v.Validate(buildTestZip(t, map[string][]byte{
		"manifest.json":                raw,
		"assets/index.js":              []byte("export {}"),
		"resources/strings/zh-CN.json": []byte(`{"/commands/test.target.run/title":"运行"}`),
	}))
	if !ok.OK {
		t.Fatalf("expected resource-bearing package to pass, got %+v", ok.Issues)
	}

	missing := v.Validate(buildTestZip(t, map[string][]byte{
		"manifest.json":   raw,
		"assets/index.js": []byte("export {}"),
	}))
	if missing.OK {
		t.Fatal("missing declared resource must be rejected")
	}
}

func TestPluginValidator_StringsContributionResource(t *testing.T) {
	manifest := trustedManifest()
	manifest["contributes"] = map[string]any{
		"strings": []any{"strings/strings.json"},
	}
	descriptor := map[string]any{"packageVersion": 0, "manifest": manifest}
	raw, _ := json.Marshal(descriptor)
	v := NewPluginValidator(testLimits())
	ok := v.Validate(buildTestZip(t, map[string][]byte{
		"manifest.json":                  raw,
		"assets/index.js":                []byte("export {}"),
		"resources/strings/strings.json": []byte(`{"emptyLine":{"default":"Empty"}}`),
	}))
	if !ok.OK {
		t.Fatalf("expected strings contribution package to pass, got %+v", ok.Issues)
	}
	if len(ok.ResourceEntries) != 1 || ok.ResourceEntries[0] != "strings/strings.json" {
		t.Fatalf("resource entries = %v", ok.ResourceEntries)
	}

	missing := v.Validate(buildTestZip(t, map[string][]byte{
		"manifest.json":   raw,
		"assets/index.js": []byte("export {}"),
	}))
	if missing.OK {
		t.Fatal("missing declared strings resource must be rejected")
	}
}

func TestPluginValidator_ValidateFile(t *testing.T) {
	v := NewPluginValidator(testLimits())
	path := filepath.Join(t.TempDir(), "plugin.zip")
	if err := os.WriteFile(path, trustedZip(t), 0o600); err != nil {
		t.Fatal(err)
	}
	result, size, err := v.ValidateFile(path)
	if err != nil {
		t.Fatalf("ValidateFile error: %v", err)
	}
	if !result.OK {
		t.Fatalf("ValidateFile issues: %+v", result.Issues)
	}
	if size <= 0 {
		t.Fatal("expected non-zero size")
	}
}

const testPNGBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

func buildDescriptorZip(t *testing.T, descriptor map[string]any) []byte {
	t.Helper()
	raw, err := json.Marshal(descriptor)
	if err != nil {
		t.Fatalf("marshal descriptor: %v", err)
	}
	return buildTestZip(t, map[string][]byte{
		"manifest.json":   raw,
		"assets/index.js": []byte("export function activate() {}"),
	})
}

func TestPluginValidator_ManifestIcon(t *testing.T) {
	icon := "data:image/png;base64," + testPNGBase64
	decoded, err := base64.StdEncoding.DecodeString(testPNGBase64)
	if err != nil {
		t.Fatal(err)
	}
	v := NewPluginValidator(testLimits())

	t.Run("accepts and strips trusted-js icon", func(t *testing.T) {
		manifest := trustedManifest()
		manifest["icon"] = icon
		result := v.Validate(buildDescriptorZip(t, map[string]any{
			"packageVersion": 0,
			"manifest":       manifest,
		}))
		if !result.OK {
			t.Fatalf("expected ok, got issues: %+v", result.Issues)
		}
		if !result.IconDetected {
			t.Fatal("expected iconDetected")
		}
		if !bytes.Equal(result.Icon, decoded) {
			t.Fatal("decoded icon mismatch")
		}
		if _, exists := result.Manifest["icon"]; exists {
			t.Fatal("manifest icon must be stripped before storage")
		}
	})

	t.Run("accepts theme icon", func(t *testing.T) {
		manifest := themeManifest()
		manifest["icon"] = icon
		descriptor := map[string]any{
			"packageVersion": 0,
			"manifest":       manifest,
			"tokens":         map[string]any{"tokenVersion": 0},
		}
		raw, _ := json.Marshal(descriptor)
		result := v.Validate(buildTestZip(t, map[string][]byte{"manifest.json": raw}))
		if !result.OK {
			t.Fatalf("expected ok, got issues: %+v", result.Issues)
		}
		if !result.IconDetected || len(result.Icon) == 0 {
			t.Fatal("expected theme icon")
		}
	})

	t.Run("rejects invalid icons", func(t *testing.T) {
		huge := append([]byte(nil), decoded...)
		binary.BigEndian.PutUint32(huge[16:20], pluginManifestIconMaxDimension+1)
		cases := []struct {
			name  string
			value any
		}{
			{"non-string", 1},
			{"empty", ""},
			{"remote url", "https://example.com/icon.png"},
			{"package path", "assets/icon.png"},
			{"jpeg data url", "data:image/jpeg;base64," + testPNGBase64},
			{"invalid base64", "data:image/png;base64,not base64"},
			{"newline base64", "data:image/png;base64," + testPNGBase64[:16] + "\n" + testPNGBase64[16:]},
			{"not png", "data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte("not a png"))},
			{"oversized dimension", "data:image/png;base64," + base64.StdEncoding.EncodeToString(huge)},
			{"too many chars", "data:image/png;base64," + strings.Repeat("A", pluginManifestIconMaxChars)},
		}
		for _, tc := range cases {
			manifest := trustedManifest()
			manifest["icon"] = tc.value
			result := v.Validate(buildDescriptorZip(t, map[string]any{
				"packageVersion": 0,
				"manifest":       manifest,
			}))
			if result.OK {
				t.Errorf("%s: expected rejection", tc.name)
				continue
			}
			if len(result.Issues) != 1 || result.Issues[0].Path != "/manifest/icon" {
				t.Errorf("%s: issues = %+v", tc.name, result.Issues)
			}
		}
	})
}

func TestPluginValidator_SHAAndFormHelpers(t *testing.T) {
	if got := normalizePlatforms([]string{"web", "WEB", "desktop", "ios"}); len(got) != 2 {
		t.Fatalf("normalizePlatforms = %+v", got)
	}
	if got := normalizePluginTags([]string{"a", "a", "", "b"}); len(got) != 2 {
		t.Fatalf("normalizePluginTags = %+v", got)
	}
	if !IsValidPluginVersion("1.2.3-beta.1") {
		t.Fatal("semver prerelease should be valid")
	}
	if IsValidPluginVersion("1.2") {
		t.Fatal("1.2 must be invalid semver")
	}
}

func amllPlayerScript(extraLines ...string) []byte {
	lines := []string{
		"// @id net.stevexmh.demo",
		"// @name:zh-CN 演示扩展",
		"// @name:en-US Demo Extension",
		"// @version 1.2.3",
		"// @icon data:image/png;base64," + testPNGBase64,
		"// @license MIT",
	}
	lines = append(lines, extraLines...)
	lines = append(lines, "", "extensionContext.addEventListener('extension-load', () => {});")
	return []byte(strings.Join(lines, "\n"))
}

func TestPluginValidator_ValidAMLLPlayerScript(t *testing.T) {
	decoded, err := base64.StdEncoding.DecodeString(testPNGBase64)
	if err != nil {
		t.Fatal(err)
	}
	v := NewPluginValidator(testLimits())
	result := v.Validate(amllPlayerScript(
		"// @dependency net.stevexmh.base",
		"// @dependency net.stevexmh.other",
	))
	if !result.OK {
		t.Fatalf("expected ok, got issues: %+v", result.Issues)
	}
	if result.Kind != PluginKindAMLLPlayer {
		t.Fatalf("kind = %q, want amll-player", result.Kind)
	}
	if result.Manifest["id"] != "net.stevexmh.demo" {
		t.Fatalf("manifest id = %v", result.Manifest["id"])
	}
	if result.Manifest["name"] != "演示扩展" {
		t.Fatalf("manifest name = %v", result.Manifest["name"])
	}
	if result.Manifest["version"] != "1.2.3" {
		t.Fatalf("manifest version = %v", result.Manifest["version"])
	}
	if result.Manifest["kind"] != PluginKindAMLLPlayer {
		t.Fatalf("manifest kind = %v", result.Manifest["kind"])
	}
	if result.Manifest["apiVersion"] != amllPlayerAPIVersion {
		t.Fatalf("manifest apiVersion = %v", result.Manifest["apiVersion"])
	}
	deps, ok := result.Manifest["dependency"].([]string)
	if !ok || len(deps) != 2 || deps[0] != "net.stevexmh.base" || deps[1] != "net.stevexmh.other" {
		t.Fatalf("manifest dependency = %#v", result.Manifest["dependency"])
	}
	if _, exists := result.Manifest["icon"]; exists {
		t.Fatal("icon must be stripped from manifest before storage")
	}
	if !result.IconDetected || result.IconMime != "image/png" || !bytes.Equal(result.Icon, decoded) {
		t.Fatalf("icon not extracted correctly: detected=%v mime=%q", result.IconDetected, result.IconMime)
	}
}

func TestPluginValidator_AMLLPlayerValidateFile(t *testing.T) {
	v := NewPluginValidator(testLimits())
	path := filepath.Join(t.TempDir(), "demo.js")
	if err := os.WriteFile(path, amllPlayerScript(), 0o600); err != nil {
		t.Fatal(err)
	}
	result, size, err := v.ValidateFile(path)
	if err != nil {
		t.Fatalf("ValidateFile error: %v", err)
	}
	if !result.OK || result.Kind != PluginKindAMLLPlayer || size <= 0 {
		t.Fatalf("ValidateFile result = %+v, size = %d", result, size)
	}
}

func TestPluginValidator_AMLLPlayerMetadataRules(t *testing.T) {
	v := NewPluginValidator(testLimits())
	hasIssue := func(result *PluginValidationResult, path string) bool {
		for _, issue := range result.Issues {
			if issue.Path == path {
				return true
			}
		}
		return false
	}

	t.Run("missing required metadata", func(t *testing.T) {
		result := v.Validate([]byte("// @id net.stevexmh.demo\nconsole.log(1)"))
		if result.OK {
			t.Fatal("missing version and icon must be rejected")
		}
		if !hasIssue(result, "/meta/version") || !hasIssue(result, "/meta/icon") {
			t.Fatalf("issues = %+v", result.Issues)
		}
	})

	t.Run("invalid id and version", func(t *testing.T) {
		script := "// @id bad id!\n// @version 1.0\n// @icon https://example.com/a.png\nconsole.log(1)"
		result := v.Validate([]byte(script))
		if result.OK {
			t.Fatal("invalid id/version must be rejected")
		}
		if !hasIssue(result, "/meta/id") || !hasIssue(result, "/meta/version") {
			t.Fatalf("issues = %+v", result.Issues)
		}
	})

	t.Run("duplicate required field", func(t *testing.T) {
		script := "// @id net.stevexmh.demo\n// @id net.stevexmh.other\n// @version 1.0.0\n// @icon https://example.com/a.png\nconsole.log(1)"
		result := v.Validate([]byte(script))
		if result.OK {
			t.Fatal("duplicate id must be rejected")
		}
		if !hasIssue(result, "/meta/id") {
			t.Fatalf("issues = %+v", result.Issues)
		}
	})

	t.Run("empty script body", func(t *testing.T) {
		script := "// @id net.stevexmh.demo\n// @version 1.0.0\n// @icon https://example.com/a.png"
		result := v.Validate([]byte(script))
		if result.OK {
			t.Fatal("metadata-only script must be rejected")
		}
		if !hasIssue(result, "/") {
			t.Fatalf("issues = %+v", result.Issues)
		}
	})

	t.Run("remote and svg icons accepted without store icon", func(t *testing.T) {
		for _, icon := range []string{
			"https://example.com/icon.png",
			"data:image/svg+xml,%3Csvg%3E%3C/svg%3E",
		} {
			script := "// @id net.stevexmh.demo\n// @version 1.0.0\n// @icon " + icon + "\nconsole.log(1)"
			result := v.Validate([]byte(script))
			if !result.OK {
				t.Fatalf("icon %q should be accepted, issues: %+v", icon, result.Issues)
			}
			if result.IconDetected {
				t.Fatalf("icon %q should not produce store icon", icon)
			}
		}
	})

	t.Run("name fallback", func(t *testing.T) {
		script := "// @id net.stevexmh.demo\n// @version 1.0.0\n// @icon https://example.com/a.png\n// @name undefined\nconsole.log(1)"
		result := v.Validate([]byte(script))
		if !result.OK {
			t.Fatalf("expected ok, got issues: %+v", result.Issues)
		}
		if result.Manifest["name"] != "net.stevexmh.demo" {
			t.Fatalf("manifest name = %v, want id fallback", result.Manifest["name"])
		}
	})

	t.Run("author and homepage limits", func(t *testing.T) {
		base := "// @id net.stevexmh.demo\n// @version 1.0.0\n// @icon https://example.com/a.png\n"
		longAuthor := base + "// @author " + strings.Repeat("a", 257) + "\nconsole.log(1)"
		result := v.Validate([]byte(longAuthor))
		if result.OK || !hasIssue(result, "/meta/author") {
			t.Fatalf("author > 256 should be rejected, issues: %+v", result.Issues)
		}
		longHomepage := base + "// @homepage https://example.com/" + strings.Repeat("a", 490) + "\nconsole.log(1)"
		result = v.Validate([]byte(longHomepage))
		if result.OK || !hasIssue(result, "/meta/homepage") {
			t.Fatalf("homepage > 500 should be rejected, issues: %+v", result.Issues)
		}
		insecureHomepage := base + "// @homepage http://example.com\nconsole.log(1)"
		result = v.Validate([]byte(insecureHomepage))
		if result.OK || !hasIssue(result, "/meta/homepage") {
			t.Fatalf("http homepage should be rejected, issues: %+v", result.Issues)
		}
		valid := base + "// @author " + strings.Repeat("a", 256) + "\n// @homepage https://example.com\nconsole.log(1)"
		result = v.Validate([]byte(valid))
		if !result.OK {
			t.Fatalf("valid author/homepage should be accepted, issues: %+v", result.Issues)
		}
	})

	t.Run("non-extension text and binary rejected", func(t *testing.T) {
		if result := v.Validate([]byte("console.log(1)")); result.OK {
			t.Fatal("script without metadata header must be rejected")
		}
		if result := v.Validate([]byte{0xff, 0xfe, 0x00}); result.OK {
			t.Fatal("binary payload must be rejected")
		}
		if result := v.Validate([]byte(`{"id":"net.stevexmh.demo"}`)); result.OK {
			t.Fatal("JSON container must still be rejected")
		}
	})
}
