package main

import (
	"context"
	"encoding/json"
	"fmt"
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

func testServer(gotKey *string) http.Handler {
	s := &server{
		loadtests: newLimiter(rate.Every(time.Hour), 2),
		mcpCalls:  newLimiter(rate.Every(time.Hour), 5),
		analyze: func(_ context.Context, key string, in ai.Input) (ai.Advice, error) {
			*gotKey = key
			return ai.Advice{Summary: "ok", BottleneckNodeID: "app"}, nil
		},
	}
	return s.routes(".")
}

func post(t *testing.T, handler http.Handler, path, body string, headers map[string]string) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, req)
	var out map[string]any
	if err := json.Unmarshal(res.Body.Bytes(), &out); err != nil {
		t.Fatalf("invalid JSON response (%d): %v", res.Code, err)
	}
	return res.Code, out
}

func TestLoadTestFindsBreakingPointAndRateLimits(t *testing.T) {
	var k string
	ts := testServer(&k)
	body := `{"graph":` + graph + `,"profile":{"type":"ramp","startRps":0,"peakRps":600,"durationS":30}}`
	code, out := post(t, ts, "/api/loadtest", body, nil)
	if code != 200 || out["firstSaturated"] != "app" {
		t.Fatalf("got %d %v", code, out)
	}
	post(t, ts, "/api/loadtest", body, nil)
	if code, _ := post(t, ts, "/api/loadtest", body, nil); code != 429 {
		t.Fatalf("third request should be rate limited, got %d", code)
	}
}

func TestRateLimitsVisitorsBehindAProxySeparately(t *testing.T) {
	l := newLimiter(rate.Every(time.Hour), 2)
	allow := func(forwarded string) bool {
		req := httptest.NewRequest(http.MethodPost, "/api/loadtest", nil)
		req.Header.Set("X-Forwarded-For", forwarded)
		return l.allowRequest(req)
	}
	allow("visitor-a, proxy")
	if !allow("visitor-a, proxy") || allow("visitor-a, proxy") {
		t.Fatal("a visitor should get 2 requests")
	}
	if allow("visitor-a, another-proxy") {
		t.Fatal("a visitor got a new limit from the proxy's other address")
	}
	if !allow("visitor-b, proxy") {
		t.Fatal("one visitor used up another's limit")
	}
	passed := 3 // so far, through this proxy
	for i := range 100 {
		if allow(fmt.Sprintf("made-up-%d, proxy", i)) {
			passed++
		}
	}
	if passed != 2*sharedFactor {
		t.Fatalf("one address passed on %d requests, want %d", passed, 2*sharedFactor)
	}
	if !allow("visitor-c") || !allow("visitor-c") || allow("visitor-c") {
		t.Fatal("a direct visitor should get 2 requests")
	}
}

func TestLoadTestRejectsBadInput(t *testing.T) {
	var k string
	ts := testServer(&k)
	cycle := `{"graph":{"nodes":[{"id":"a","kind":"server","capacity":1},{"id":"b","kind":"server","capacity":1}],"edges":[{"from":"a","to":"b"},{"from":"b","to":"a"}]},"profile":{"type":"soak","peakRps":1,"durationS":5}}`
	if code, out := post(t, ts, "/api/loadtest", cycle, nil); code != 400 || !strings.Contains(out["error"].(string), "cycle") {
		t.Fatalf("got %d %v", code, out)
	}
	if code, _ := post(t, ts, "/api/loadtest", `{"graph":`+graph+`,"profile":{"type":"ramp","peakRps":1,"durationS":99999}}`, nil); code != 400 {
		t.Fatalf("long duration should be rejected, got %d", code)
	}
}

func TestLoadTestRejectsTrailingJSON(t *testing.T) {
	body := `{"graph":` + graph + `,"profile":{"type":"soak","peakRps":10,"durationS":1}} {}`
	if code, _ := post(t, testServer(new(string)), "/api/loadtest", body, nil); code != http.StatusBadRequest {
		t.Fatalf("expected 400 for trailing JSON, got %d", code)
	}
}

func TestAnalyzeNeedsVisitorKey(t *testing.T) {
	t.Setenv("ANTHROPIC_API_KEY", "server-key") // must never be used
	var got string
	body := `{"graph":` + graph + `,"rps":200}`
	ts := testServer(&got)
	if code, _ := post(t, ts, "/api/analyze", body, nil); code != 401 || got != "" {
		t.Fatalf("no visitor key should be 401 without calling the AI, got %d key=%q", code, got)
	}
	for i := 0; i < 3; i++ { // the visitor pays, so no shared allowance applies
		if code, out := post(t, ts, "/api/analyze", body, map[string]string{"X-Anthropic-Key": "visitor-key"}); code != 200 || got != "visitor-key" || out["bottleneckNodeId"] != "app" {
			t.Fatalf("visitor key should work, got %d %v key=%q", code, out, got)
		}
	}
}

func TestServesHomeAndWorkspaces(t *testing.T) {
	dir := t.TempDir()
	const index = "<!doctype html><title>Headroom</title>"
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte(index), 0o644); err != nil {
		t.Fatal(err)
	}
	handler := (&server{}).routes(dir)
	for _, path := range []string{"/", "/system-design", "/application-design", "/application-design?design=example"} {
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, path, nil))
		if res.Code != http.StatusOK || res.Body.String() != index {
			t.Errorf("%s returned %d %q", path, res.Code, res.Body.String())
		}
	}
}

func TestServesCompressedFiles(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{
		"index.html": "page", "logo.png": "picture",
		"assets/engine-a1.wasm": "raw", "assets/engine-a1.wasm.gz": "gz", "assets/engine-a1.wasm.br": "br",
		"assets/index-b2.js": "raw", "assets/index-b2.js.gz": "gz", "assets/index-b2.js.br": "br",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	const kept, checked = "public, max-age=31536000, immutable", "no-cache"
	handler := (&server{}).routes(dir)
	for _, tc := range []struct {
		path, accept, body, encoding, kind, cache, vary string
		status                                          int
	}{
		{"/assets/engine-a1.wasm", "gzip, deflate, br, zstd", "br", "br", "application/wasm", kept, "Accept-Encoding", 200},
		{"/assets/engine-a1.wasm", "gzip", "gz", "gzip", "application/wasm", kept, "Accept-Encoding", 200},
		{"/assets/engine-a1.wasm", "gzip;q=0.5, br;q=0", "gz", "gzip", "application/wasm", kept, "Accept-Encoding", 200},
		{"/assets/engine-a1.wasm", "gzip;q=0", "raw", "", "application/wasm", kept, "Accept-Encoding", 200},
		{"/assets/engine-a1.wasm", "", "raw", "", "application/wasm", kept, "Accept-Encoding", 200},
		{"/assets/index-b2.js", "br", "br", "br", "text/javascript; charset=utf-8", kept, "Accept-Encoding", 200},
		{"/logo.png", "br", "picture", "", "image/png", checked, "", 200},
		{"/", "br", "page", "", "text/html; charset=utf-8", checked, "", 200},
		{"/system-design", "br", "page", "", "text/html; charset=utf-8", checked, "", 200},
		{"/assets/index-old.js", "br", "404 page not found\n", "", "text/plain; charset=utf-8", "", "", 404},
	} {
		req := httptest.NewRequest(http.MethodGet, tc.path, nil)
		req.Header.Set("Accept-Encoding", tc.accept)
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		h := res.Header()
		if res.Code != tc.status || res.Body.String() != tc.body || h.Get("Content-Encoding") != tc.encoding ||
			h.Get("Content-Type") != tc.kind || h.Get("Cache-Control") != tc.cache || h.Get("Vary") != tc.vary {
			t.Errorf("%s accepting %q: %d %q, headers %v", tc.path, tc.accept, res.Code, res.Body.String(), h)
		}
	}
}

func TestServesMCP(t *testing.T) {
	ts := testServer(new(string))
	code, out := post(t, ts, "/mcp", `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`,
		map[string]string{"Accept": "application/json, text/event-stream", "Content-Type": "application/json"})
	if code != 200 {
		t.Fatalf("status %d %v", code, out)
	}
	b, _ := json.Marshal(out)
	if !strings.Contains(string(b), "run_load_test") || !strings.Contains(string(b), "apply_fixes") {
		t.Fatalf("tools: %s", b)
	}
}

func TestLoadTestOutage(t *testing.T) {
	ts := testServer(new(string))
	body := `{"graph":` + graph + `,"profile":{"type":"soak","peakRps":100,"durationS":20,"outages":[{"node":"app","atS":5,"forS":5}]}}`
	if code, out := post(t, ts, "/api/loadtest", body, nil); code != 200 || out["maxErrorRate"].(float64) < 0.99 {
		t.Fatalf("outage should fail every request while the app is down, got %d %v", code, out)
	}
	bad := `{"graph":` + graph + `,"profile":{"type":"soak","peakRps":100,"durationS":20,"outages":[{"node":"nope","atS":5,"forS":5}]}}`
	if code, _ := post(t, ts, "/api/loadtest", bad, nil); code != 400 {
		t.Fatalf("unknown outage node should be rejected, got %d", code)
	}
}

func TestFitMeasurements(t *testing.T) {
	ts := testServer(new(string))
	rows := `[{"rps":50,"latencyMs":41},{"rps":100,"latencyMs":42},{"rps":190,"latencyMs":120,"errorRate":0},{"rps":300,"latencyMs":900,"errorRate":0.33}]`
	code, out := post(t, ts, "/api/fit", `{"graph":`+graph+`,"node":"app","alone":true,"measurements":`+rows+`}`, nil)
	if code != 200 || len(out["expected"].([]any)) != 4 || out["capacityHigh"].(float64) < 190 || out["capacityHigh"].(float64) > 215 {
		t.Fatalf("got %d %v", code, out)
	}
	if code, out := post(t, ts, "/api/fit", `{"graph":`+graph+`,"node":"nope","measurements":`+rows+`}`, nil); code != 400 || out["error"] == "" {
		t.Fatalf("got %d %v", code, out)
	}
}

func TestCheapest(t *testing.T) {
	ts := testServer(new(string))
	body := func(p99 string) string {
		return `{"options":[{"graph":` + graph + `,"prices":{"app":{"month":70,"million":0}}}],"profile":{"type":"ramp","startRps":0,"peakRps":1000,"durationS":30},"goals":{"p99Ms":` + p99 + `,"spare":0.2}}`
	}
	code, out := post(t, ts, "/api/cheapest", body("500"), nil)
	if code != 200 || out["met"] != true || len(out["settings"].([]any)) != 1 {
		t.Fatalf("got %d %v", code, out)
	}
	if n := out["settings"].([]any)[0].(map[string]any)["value"].(float64); n < 4 || n > 5 {
		t.Errorf("1,200 req/s need 4 or 5 servers, got %v", n)
	}
	if code, out := post(t, ts, "/api/cheapest", body("-1"), nil); code != 400 || out["error"] == "" {
		t.Fatalf("got %d %v", code, out)
	}
}
