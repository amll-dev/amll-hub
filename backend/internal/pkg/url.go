package pkg

import (
	"bytes"
	"encoding/json"
	"net/url"
	"strings"
)

// legacyResourcePort MinIO 默认端口，对外返回的资源链接不应携带
const legacyResourcePort = "9000"

// NormalizeResourceURL 删除资源链接中遗留的 :9000 端口，并把协议升级为 https。
// 只处理能解析出主机且端口恰为 9000 的 http(s) 链接，其余原样返回。
func NormalizeResourceURL(raw string) string {
	if !strings.Contains(raw, ":"+legacyResourcePort) {
		return raw
	}
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" || u.Port() != legacyResourcePort {
		return raw
	}
	switch u.Scheme {
	case "http", "https", "":
	default:
		return raw
	}
	host := u.Hostname()
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	u.Host = host
	u.Scheme = "https"
	return u.String()
}

// NormalizeResourceURLs 递归转换响应数据中的资源链接（封面、图片、头像等字段）。
// 用 JSON 往返实现，数字使用 UseNumber 保留原文，避免大整数精度丢失。
func NormalizeResourceURLs(data any) any {
	raw, err := json.Marshal(data)
	if err != nil || !bytes.Contains(raw, []byte(":"+legacyResourcePort)) {
		return data
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return data
	}
	if !rewriteResourceURLs(v) {
		return data
	}
	out, err := json.Marshal(v)
	if err != nil {
		return data
	}
	return json.RawMessage(out)
}

func rewriteResourceURLs(v any) bool {
	changed := false
	switch node := v.(type) {
	case map[string]any:
		for k, child := range node {
			if s, ok := child.(string); ok {
				if next := NormalizeResourceURL(s); next != s {
					node[k] = next
					changed = true
				}
				continue
			}
			if rewriteResourceURLs(child) {
				changed = true
			}
		}
	case []any:
		for i, child := range node {
			if s, ok := child.(string); ok {
				if next := NormalizeResourceURL(s); next != s {
					node[i] = next
					changed = true
				}
				continue
			}
			if rewriteResourceURLs(child) {
				changed = true
			}
		}
	}
	return changed
}
