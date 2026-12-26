package service

import (
	"strings"
	"testing"
)

func TestQMRedisStoreCredentialEncryption(t *testing.T) {
	store := newRedisCredentialStore(nil, "test:key", "default:key", "", "unit-test-secret")
	encrypted, err := store.encodeStored("MUSIC_U=abc; __csrf=xyz")
	if err != nil {
		t.Fatalf("encodeStored: %v", err)
	}
	if !strings.HasPrefix(encrypted, credentialEncryptedPrefix) {
		t.Fatalf("encrypted value should carry prefix, got %q", encrypted)
	}
	if strings.Contains(encrypted, "MUSIC_U") {
		t.Fatalf("encrypted value leaked plaintext: %q", encrypted)
	}
	plain, err := store.decodeStored(encrypted)
	if err != nil {
		t.Fatalf("decodeStored: %v", err)
	}
	if plain != "MUSIC_U=abc; __csrf=xyz" {
		t.Fatalf("decoded = %q", plain)
	}
	// 旧明文兼容
	if legacy, err := store.decodeStored("MUSIC_U=legacy"); err != nil || legacy != "MUSIC_U=legacy" {
		t.Fatalf("legacy plaintext decode = %q, err=%v", legacy, err)
	}
	// 未配置密钥时仍可明文写入，但无法读取密文
	noKey := newRedisCredentialStore(nil, "test:key", "default:key", "", "")
	stored, err := noKey.encodeStored("plain-cookie")
	if err != nil || stored != "plain-cookie" {
		t.Fatalf("no-key encode should degrade to plaintext, got %q err=%v", stored, err)
	}
	if _, err := noKey.decodeStored(encrypted); err == nil {
		t.Fatal("decoding encrypted payload without key should fail")
	}
	// 篡改密文应解密失败
	tampered := encrypted[:len(encrypted)-2] + "AA"
	if _, err := store.decodeStored(tampered); err == nil {
		t.Fatal("tampered ciphertext should fail to decrypt")
	}
}

func TestLyricPlayAnonymousIPQuotaWithDeviceHeader(t *testing.T) {
	svc := &LyricPlayService{}
	if got := lyricPlayIdentity("", "dev-a", "1.2.3.4"); got != "ip:1.2.3.4|dev:dev-a" {
		t.Fatalf("lyricPlayIdentity should keep device id, got %q", got)
	}
	day := "2026-12-25"
	for i := 1; i <= lyricPlayMaxPerIPPerDay; i++ {
		if !svc.allowAnonymousIPLocal(day, 42, "1.2.3.4") {
			t.Fatalf("attempt %d should be allowed", i)
		}
	}
	if svc.allowAnonymousIPLocal(day, 42, "1.2.3.4") {
		t.Fatal("IP aggregate quota should block attempts beyond limit even with rotated device ids")
	}
	if !svc.allowAnonymousIPLocal(day, 42, "5.6.7.8") {
		t.Fatal("other IP should have independent quota")
	}
}
