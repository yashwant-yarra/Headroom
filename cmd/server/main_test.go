package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/time/rate"

	"github.com/yashwant-yarra/Headroom/internal/ai"
)

const graph = `{"nodes":[{"id":"u","kind":"client","rps":1},{"id":"app","kind":"server","capacity":300,"replicas":1,"latencyMs":20}],"edges":[{"from":"u","to":"app"}]}`

func testServer(gotKey *string) *httptest.Server {
	s := &server{
		loadtests: newLimiter(rate.Every(time.Hour), 2),
		mcpCalls:  newLimiter(rate.Every(time.Hour), 5),
		analyze: func(_ context.Context, key string, in ai.Input) (ai.Advice, error) {
			*gotKey = key
			return ai.Advice{Summary: "ok", BottleneckNodeID: "app"}, nil
		},
	}
	return httptest.NewServer(s.routes(".")) // static dir irrelevant here
}

func post(t *testing.T, url, body string, headers map[string]string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest("POST", url, strings.NewReader(body))
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func TestLoadTestFindsBreakingPointAndRateLimits(t *testing.T) {
	var k string
	ts := testServer(&k)
	defer ts.Close()
	body := `{"graph":` + graph + `,"profile":{"type":"ramp","startRps":0,"peakRps":600,"durationS":30}}`
	code, out := post(t, ts.URL+"/api/loadtest", body, nil)
	if code != 200 || out["firstSaturated"] != "app" {
		t.Fatalf("got %d %v", code, out)
	}
	post(t, ts.URL+"/api/loadtest", body, nil)
	if code, _ := post(t, ts.URL+"/api/loadtest", body, nil); code != 429 {
		t.Fatalf("third request should be rate limited, got %d", code)
	}
}

func TestLoadTestRejectsBadInput(t *testing.T) {
	var k string
	ts := testServer(&k)
	defer ts.Close()
	cycle := `{"graph":{"nodes":[{"id":"a","kind":"server","capacity":1},{"id":"b","kind":"server","capacity":1}],"edges":[{"from":"a","to":"b"},{"from":"b","to":"a"}]},"profile":{"type":"soak","peakRps":1,"durationS":5}}`
	if code, out := post(t, ts.URL+"/api/loadtest", cycle, nil); code != 400 || !strings.Contains(out["error"].(string), "cycle") {
		t.Fatalf("got %d %v", code, out)
	}
	if code, _ := post(t, ts.URL+"/api/loadtest", `{"graph":`+graph+`,"profile":{"type":"ramp","peakRps":1,"durationS":9999}}`, nil); code != 400 {
		t.Fatalf("long duration should be rejected, got %d", code)
	}
}

func TestAnalyzeNeedsVisitorKey(t *testing.T) {
	t.Setenv("ANTHROPIC_API_KEY", "server-key") // must never be used
	var got string
	body := `{"graph":` + graph + `,"rps":200}`
	ts := testServer(&got)
	defer ts.Close()
	if code, _ := post(t, ts.URL+"/api/analyze", body, nil); code != 401 || got != "" {
		t.Fatalf("no visitor key should be 401 without calling the AI, got %d key=%q", code, got)
	}
	for i := 0; i < 3; i++ { // the visitor pays, so no shared allowance applies
		if code, out := post(t, ts.URL+"/api/analyze", body, map[string]string{"X-Anthropic-Key": "visitor-key"}); code != 200 || got != "visitor-key" || out["bottleneckNodeId"] != "app" {
			t.Fatalf("visitor key should work, got %d %v key=%q", code, out, got)
		}
	}
}

func TestServesGzippedWasm(t *testing.T) {
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "engine.wasm"), []byte("raw"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "engine.wasm.gz"), []byte("gz"), 0o644)
	s := &server{loadtests: newLimiter(1, 1)}
	ts := httptest.NewServer(s.routes(dir))
	defer ts.Close()
	for _, tc := range []struct{ accept, body, enc string }{{"gzip, br", "gz", "gzip"}, {"", "raw", ""}} {
		req, _ := http.NewRequest("GET", ts.URL+"/engine.wasm", nil)
		req.Header.Set("Accept-Encoding", tc.accept)
		resp, err := http.DefaultTransport.RoundTrip(req) // no transparent decompression
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if string(b) != tc.body || resp.Header.Get("Content-Encoding") != tc.enc || resp.Header.Get("Content-Type") != "application/wasm" {
			t.Fatalf("accept %q: body %q enc %q type %q", tc.accept, b, resp.Header.Get("Content-Encoding"), resp.Header.Get("Content-Type"))
		}
	}
}

func TestServesMCP(t *testing.T) {
	ts := testServer(new(string))
	defer ts.Close()
	code, out := post(t, ts.URL+"/mcp", `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`,
		map[string]string{"Accept": "application/json, text/event-stream", "Content-Type": "application/json"})
	if code != 200 {
		t.Fatalf("status %d %v", code, out)
	}
	b, _ := json.Marshal(out)
	if !strings.Contains(string(b), "run_load_test") || !strings.Contains(string(b), "apply_fixes") {
		t.Fatalf("tools: %s", b)
	}
}
