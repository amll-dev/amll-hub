package main

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

type sitemapURLSet struct {
	URLs []struct {
		Loc string `xml:"loc"`
	} `xml:"url"`
}

func env(key string) string {
	return strings.TrimSpace(os.Getenv(key))
}

func fetchLocations(siteURL string, client *http.Client) ([]string, error) {
	sitemapURL := strings.TrimRight(siteURL, "/") + "/sitemap.xml"
	resp, err := client.Get(sitemapURL)
	if err != nil {
		return nil, fmt.Errorf("fetch %s: %w", sitemapURL, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("fetch %s: HTTP %d: %s", sitemapURL, resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var set sitemapURLSet
	if err := xml.NewDecoder(resp.Body).Decode(&set); err != nil {
		return nil, fmt.Errorf("parse sitemap: %w", err)
	}
	locs := make([]string, 0, len(set.URLs))
	for _, u := range set.URLs {
		if loc := strings.TrimSpace(u.Loc); loc != "" {
			locs = append(locs, loc)
		}
	}
	return locs, nil
}

func chunk(items []string, size int) [][]string {
	var out [][]string
	for len(items) > 0 {
		n := size
		if len(items) < n {
			n = len(items)
		}
		out = append(out, items[:n])
		items = items[n:]
	}
	return out
}

func pushBaidu(client *http.Client, siteURL, token string, locs []string) error {
	u, err := url.Parse(siteURL)
	if err != nil {
		return fmt.Errorf("invalid SITE_URL: %w", err)
	}
	endpoint := fmt.Sprintf("http://data.zz.baidu.com/urls?site=%s&token=%s", url.QueryEscape(u.Host), url.QueryEscape(token))
	failed := 0
	for i, batch := range chunk(locs, 2000) {
		req, err := http.NewRequest(http.MethodPost, endpoint, strings.NewReader(strings.Join(batch, "\n")))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "text/plain")
		resp, err := client.Do(req)
		if err != nil {
			return fmt.Errorf("baidu push batch %d: %w", i+1, err)
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		resp.Body.Close()
		fmt.Printf("[baidu] batch %d (%d urls): HTTP %d %s\n", i+1, len(batch), resp.StatusCode, strings.TrimSpace(string(body)))
		if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), `"success"`) {
			failed++
		}
	}
	if failed > 0 {
		return fmt.Errorf("baidu push: %d batch(es) failed", failed)
	}
	return nil
}

func pushIndexNow(client *http.Client, siteURL, key string, locs []string) error {
	u, err := url.Parse(siteURL)
	if err != nil {
		return fmt.Errorf("invalid SITE_URL: %w", err)
	}
	keyLocation := strings.TrimRight(siteURL, "/") + "/" + key + ".txt"
	failed := 0
	for i, batch := range chunk(locs, 10000) {
		payload, _ := json.Marshal(map[string]any{
			"host":        u.Host,
			"key":         key,
			"keyLocation": keyLocation,
			"urlList":     batch,
		})
		resp, err := client.Post("https://api.indexnow.org/indexnow", "application/json; charset=utf-8", bytes.NewReader(payload))
		if err != nil {
			return fmt.Errorf("indexnow batch %d: %w", i+1, err)
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		resp.Body.Close()
		fmt.Printf("[indexnow] batch %d (%d urls): HTTP %d %s\n", i+1, len(batch), resp.StatusCode, strings.TrimSpace(string(body)))
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			failed++
		}
	}
	if failed > 0 {
		return fmt.Errorf("indexnow push: %d batch(es) failed", failed)
	}
	return nil
}

func main() {
	siteURL := strings.TrimRight(env("SITE_URL"), "/")
	baiduToken := env("BAIDU_PUSH_TOKEN")
	indexNowKey := env("INDEXNOW_KEY")
	if siteURL == "" {
		siteURL = "http://localhost:5173"
	}
	if baiduToken == "" && indexNowKey == "" {
		fmt.Fprintln(os.Stderr, "usage: SITE_URL=https://amllhub.bikonoo.com BAIDU_PUSH_TOKEN=xxx INDEXNOW_KEY=yyy go run ./cmd/seopush")
		fmt.Fprintln(os.Stderr, "at least one of BAIDU_PUSH_TOKEN / INDEXNOW_KEY is required")
		os.Exit(2)
	}

	client := &http.Client{Timeout: 30 * time.Second}
	locs, err := fetchLocations(siteURL, client)
	if err != nil {
		fmt.Fprintf(os.Stderr, "seopush: %v\n", err)
		os.Exit(1)
	}
	if len(locs) == 0 {
		fmt.Fprintln(os.Stderr, "seopush: sitemap has no URLs")
		os.Exit(1)
	}
	fmt.Printf("seopush: %d urls from %s/sitemap.xml\n", len(locs), siteURL)

	var firstErr error
	if baiduToken != "" {
		if err := pushBaidu(client, siteURL, baiduToken, locs); err != nil {
			fmt.Fprintf(os.Stderr, "seopush: %v\n", err)
			if firstErr == nil {
				firstErr = err
			}
		}
	}
	if indexNowKey != "" {
		if err := pushIndexNow(client, siteURL, indexNowKey, locs); err != nil {
			fmt.Fprintf(os.Stderr, "seopush: %v\n", err)
			if firstErr == nil {
				firstErr = err
			}
		}
	}
	if firstErr != nil {
		os.Exit(1)
	}
	fmt.Println("seopush: done")
}
