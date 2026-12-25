package connector

import (
	"bytes"
	"context"
	"encoding/json"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"runtime"
	"slices"
	"strings"
	"testing"
	"unicode/utf16"

	lzstring "github.com/daku10/go-lz-string"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/yashwant-yarra/Headroom/engine"
	"github.com/yashwant-yarra/Headroom/internal/ai"
)

// monolith was packed by the web app's lz-string: users -> app (300 rps) -> db, 200 rps.
const monolith = "N4IgdiBcDa0grgZwKYCdEgDSgJYBMoQsQBrHMAyEAYwBsdkwAXY2gQwCNlbCBVFdMVQAHDJABMABkkBfTJMwAOSQF1McNsOFZclIplLk9AgG5pWnboQCCWgAQBlNGdTFqmttRxMAnlADM0gbsTIzUPgCyYlJy4gAsCspqcHgcOiD4hMRkFIR4bEycbCgWXDxUACIFRSUG7sKe3n6QAKxBICFhkWIAjC1yccpKqmogyFCwCAIYBpraySBzxKkgKqOuEtIyQA"

func TestDecodeReadsWebLinksAndRoundTrips(t *testing.T) {
	for _, link := range []string{monolith, "#d=" + monolith, "https://example.run.app/#d=" + monolith, "https://example.run.app/system-design#d=" + monolith} {
		d, err := Decode(link)
		if err != nil {
			t.Fatalf("%q: %v", link[:20], err)
		}
		if len(d.Nodes) != 3 || len(d.Edges) != 2 || d.RPS != 200 || d.Nodes[1].Params.Capacity != 300 || d.Nodes[1].X != 240 {
			t.Fatalf("decoded %+v", d)
		}
	}
	d, _ := Decode(monolith)
	v, err := d.Encode()
	if err != nil {
		t.Fatal(err)
	}
	again, err := Decode(v)
	if err != nil || len(again.Nodes) != 3 || again.Nodes[2].Params.LatencyMs != 15 {
		t.Fatalf("round trip: %+v %v", again, err)
	}
	if _, err := Decode("not a link"); err == nil {
		t.Fatal("garbage should not decode")
	}
}

// bomb writes an LZ stream in which every code means "the last phrase plus its first
// character", the fastest a link can grow. It returns the link and its decompressed size.
func bomb(chars int) (string, int) {
	var out strings.Builder
	val, n := 0, 0
	put := func(v, bits int) {
		for i := range bits {
			val = val<<1 | v>>i&1
			if n++; n == 6 {
				out.WriteByte(linkAlphabet[val])
				val, n = 0, 0
			}
		}
	}
	put(0, 2)
	put('a', 8)
	size, last, width, room := 1, 1, 3, 4
	for code := 4; out.Len() < chars-4; code++ {
		put(code, width)
		last++
		size += last
		if room--; room == 0 {
			room = 1 << width
			width++
		}
	}
	put(2, width)
	put(0, 6)
	return out.String(), size
}

func TestDecodeRefusesLinksThatExpandTooFar(t *testing.T) {
	link, size := bomb(maxLink)
	if len(link) > maxLink || size < 30e6 {
		t.Fatalf("the bomb should fit in a link and expand past 30 MB: %d chars, %d", len(link), size)
	}
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	_, err := Decode(link)
	runtime.ReadMemStats(&after)
	if err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("got %v", err)
	}
	if used := after.TotalAlloc - before.TotalAlloc; used > 1<<20 {
		t.Fatalf("refusing the link allocated %d bytes", used)
	}
}

func TestDecodeRefusesTooManyConnections(t *testing.T) {
	for name, body := range map[string]string{
		"edges":     `{"n":[],"r":1,"e":[` + strings.Repeat(`["",""],`, engine.MaxEdges) + `["",""]]}`,
		"latencies": `{"n":[],"r":1,"e":[],"l":[{}]}`,
	} {
		link, err := lzstring.CompressToEncodedURIComponent(body)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := Decode(link); err == nil || !strings.Contains(err.Error(), "too many connections") {
			t.Errorf("%s: got %v", name, err)
		}
	}
}

// expandedSize must agree with the real decompressor, or the cap could be bypassed.
func TestExpandedSizeMatchesDecompressor(t *testing.T) {
	small, _ := bomb(400)
	links := []string{monolith, strings.ReplaceAll(monolith, "+", " "), small}
	r := rand.New(rand.NewPCG(1, 2))
	letters := []rune(`ab{}[]",:0日本é😀`)
	for range 300 {
		text := make([]rune, 1+r.IntN(3000))
		for i := range text {
			text[i] = letters[r.IntN(1+r.IntN(len(letters)))]
		}
		link, err := lzstring.CompressToEncodedURIComponent(string(text))
		if err != nil {
			t.Fatal(err)
		}
		links = append(links, link)
	}
	for range 3000 { // arbitrary streams, as an attacker would send
		link := make([]byte, 1+r.IntN(200))
		for i := range link {
			link[i] = linkAlphabet[r.IntN(len(linkAlphabet))]
		}
		links = append(links, string(link))
	}
	decoded := 0
	for _, link := range links {
		text, err := lzstring.DecompressFromEncodedURIComponent(link)
		if err != nil {
			continue
		}
		decoded++
		if got, want := expandedSize(link, 1<<30), len(utf16.Encode([]rune(text))); got != want {
			t.Fatalf("%q: expandedSize %d, decompressed %d", link[:min(len(link), 40)], got, want)
		}
	}
	if decoded < 303 {
		t.Fatalf("only %d links decoded", decoded)
	}
}

func TestApplyMirrorsWebRules(t *testing.T) {
	d, _ := Decode(monolith)
	fixed, skipped := d.Apply([]ai.Change{
		{Op: "set_param", NodeID: "app", Field: "replicas", Value: 3.4},
		{Op: "insert_between", Kind: "cache", Label: "Redis", From: "app", To: "db"},
		{Op: "set_param", NodeID: "ghost", Field: "replicas", Value: 2},  // no such node
		{Op: "insert_between", Kind: "client", From: "users", To: "app"}, // clients can't be inserted
		{Op: "insert_between", Kind: "cache", From: "users", To: "db"},   // no such edge
		{Op: "set_param", NodeID: "app", Field: "capacity", Value: 0},    // invalid capacity
		{Op: "set_param", NodeID: "app", Field: "replicas", Value: 1001},
		{Op: "set_param", NodeID: "app", Field: "retries", Value: 2.6},
		{Op: "set_param", NodeID: "app", Field: "maxReplicas", Value: 8},
		{Op: "set_param", NodeID: "app", Field: "retries", Value: 12}, // over 10
	})
	if skipped != 6 {
		t.Fatalf("skipped %d, want 6", skipped)
	}
	if p := fixed.Nodes[1].Params; p.Replicas != 3 || p.Retries != 3 || p.MaxReplicas != 8 {
		t.Fatalf("params %+v", p)
	}
	c := fixed.Nodes[3]
	if c.ID != "cache" || c.Params.Label != "Redis" || c.X != 360 || c.Y != 190 {
		t.Fatalf("inserted %+v", c)
	}
	if want := [][2]string{{"users", "app"}, {"app", "cache"}, {"cache", "db"}}; len(fixed.Edges) != 3 || fixed.Edges[1] != want[1] || fixed.Edges[2] != want[2] {
		t.Fatalf("edges %v", fixed.Edges)
	}
	if len(d.Edges) != 2 || d.Nodes[1].Params.Replicas != 0 {
		t.Fatal("Apply changed the original design")
	}
}

func TestVerticalPortsSurviveConnectorEdits(t *testing.T) {
	d, err := Decode(monolith)
	if err != nil {
		t.Fatal(err)
	}
	d.placements = []edgePlacement{{From: "app", To: "db", Bottom: true, Top: true}}
	fixed, skipped := d.Apply([]ai.Change{{Op: "insert_between", Kind: "cache", From: "app", To: "db"}})
	if skipped != 0 {
		t.Fatal("cache insertion was skipped")
	}
	link, err := fixed.Encode()
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := Decode(link)
	if err != nil {
		t.Fatal(err)
	}
	want := []edgePlacement{{From: "app", To: "cache", Bottom: true}, {From: "cache", To: "db", Top: true}}
	if !slices.Equal(reopened.placements, want) {
		t.Fatalf("placements = %v, want %v", reopened.placements, want)
	}
}

func TestToolsOverMCP(t *testing.T) {
	ctx := context.Background()
	ct, st := mcp.NewInMemoryTransports()
	if _, err := NewServer("https://headroom.test").Connect(ctx, st, nil); err != nil {
		t.Fatal(err)
	}
	cs, err := mcp.NewClient(&mcp.Implementation{Name: "test"}, nil).Connect(ctx, ct, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer cs.Close()
	if !strings.Contains(cs.InitializeResult().Instructions, "maxBacklog") {
		t.Fatal("instructions should carry the simulator rules")
	}

	call := func(name string, args any, out any) {
		t.Helper()
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
		if err != nil || res.IsError {
			t.Fatalf("%s: %v %+v", name, err, res)
		}
		b, _ := json.Marshal(res.StructuredContent)
		if err := json.Unmarshal(b, out); err != nil {
			t.Fatal(err)
		}
	}

	var test TestOut
	call("run_load_test", map[string]any{"link": monolith}, &test)
	if test.Report.FirstSaturated != "app" || test.Report.Profile.PeakRPS != 600 {
		t.Fatalf("report %+v", test.Report.Profile)
	}
	call("run_load_test", map[string]any{"link": monolith, "profile": map[string]any{"type": "soak", "peakRps": 0}}, &test)
	if test.Report.Profile.PeakRPS != 0 || test.Report.FinalThroughput != 0 {
		t.Fatalf("zero-load test returned %+v", test.Report)
	}
	call("run_load_test", map[string]any{"link": monolith, "profile": map[string]any{"type": "soak", "peakRps": 100, "outages": []map[string]any{
		{"node": "db", "atS": 10, "forS": 10, "slower": 3}, {"node": "app", "atS": 40, "forS": 5}}}}, &test)
	if test.Report.MaxErrorRate < 0.99 || len(test.Report.Profile.Outages) != 2 || test.Report.Profile.Outages[0].Slower != 3 {
		t.Fatalf("test with failures returned %+v", test.Report)
	}
	call("run_load_test", map[string]any{"link": monolith, "profile": map[string]any{"type": "day", "outages": []map[string]any{{"node": "app", "atS": 50000, "forS": 60}}}}, &test)
	if p := test.Report.Profile; p.DurationS != 86400 || p.StartRPS != 200 || p.PeakRPS != 600 || len(test.Report.Series) != 30 {
		t.Fatalf("a day returned %+v with %d samples", p, len(test.Report.Series))
	}
	if !slices.ContainsFunc(test.Report.Series, func(s engine.Sample) bool { return s.ErrorRate > 0.99 }) {
		t.Fatal("a minute's failure should show in a day's samples")
	}
	call("run_load_test", map[string]any{"link": monolith, "profile": map[string]any{"type": "custom", "points": [][2]float64{{0, 50}, {40, 250}, {90, 100}}}}, &test)
	if p := test.Report.Profile; p.DurationS != 90 || p.StartRPS != 50 || p.PeakRPS != 250 || p.Points != nil {
		t.Fatalf("custom traffic returned %+v", p)
	}

	var fix FixOut
	call("apply_fixes", map[string]any{"link": monolith, "changes": []ai.Change{{Op: "set_param", NodeID: "app", Field: "replicas", Value: 3}}}, &fix)
	if !strings.HasPrefix(fix.Link, "https://headroom.test/system-design#d=") || fix.Before.BreakingRPS == 0 || fix.After.Profile.PeakRPS != 600 {
		t.Fatalf("fix %+v", fix)
	}
	// The app now serves 900 rps, so the database (500) is what tops out.
	if fix.After.FirstSaturated != "db" {
		t.Fatalf("after: first saturated %q", fix.After.FirstSaturated)
	}
	if d, err := Decode(fix.Link); err != nil || d.Nodes[1].Params.Replicas != 3 {
		t.Fatalf("returned link: %v", err)
	}

	res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: "run_load_test", Arguments: map[string]any{"link": "nope"}})
	if err != nil || !res.IsError {
		t.Fatalf("bad link should be a tool error: %v %+v", err, res)
	}
}

func TestGroupBoxesStayOutOfTheSimAndSurviveFixes(t *testing.T) {
	raw := `{"n":[["vpc",{"kind":"group","label":"VPC","width":400,"height":200},-20,-20],` +
		`["u",{"kind":"client","label":"Users","rps":200},0,0],["app",{"kind":"server","service":"aws.ec2","capacity":300,"latencyMs":20},240,0]],` +
		`"e":[["u","app"]],"r":200}`
	link, _ := lzstring.CompressToEncodedURIComponent(raw)
	d, err := Decode(link)
	if err != nil {
		t.Fatal(err)
	}
	if g := d.Graph(); len(g.Nodes) != 2 || g.Nodes[1].Service != "aws.ec2" {
		t.Fatalf("graph should hold the 2 components with their service: %+v", g.Nodes)
	}
	fixed, skipped := d.Apply([]ai.Change{
		{Op: "set_param", NodeID: "vpc", Field: "capacity", Value: 5}, // groups aren't components
		{Op: "set_param", NodeID: "app", Field: "replicas", Value: 2},
	})
	if skipped != 1 {
		t.Fatalf("skipped %d, want 1", skipped)
	}
	v, _ := fixed.Encode()
	out, _ := lzstring.DecompressFromEncodedURIComponent(v)
	if !strings.Contains(out, `{"kind":"group","label":"VPC","width":400,"height":200}`) || !strings.Contains(out, `"service":"aws.ec2"`) {
		t.Fatalf("group box or service lost on re-encode: %s", out)
	}
}

func TestRequestMixSurvivesSharedLinkAndInsertedComponent(t *testing.T) {
	d, err := Decode(monolith)
	if err != nil {
		t.Fatal(err)
	}
	d.RequestTypes = []engine.RequestType{
		{ID: "read", Label: "GET /catalog", Weight: 80, Routes: []engine.Edge{{From: "app", To: "db"}}},
		{ID: "write", Label: "POST /orders", Weight: 20, QueueableShare: 0.75, QueueRoutes: []engine.Edge{{From: "app", To: "db"}}},
	}
	fixed, skipped := d.Apply([]ai.Change{{Op: "insert_between", Kind: "cache", From: "app", To: "db"}})
	if skipped != 0 || d.RequestTypes[0].Routes[0].To != "db" || d.RequestTypes[1].QueueRoutes[0].To != "db" {
		t.Fatalf("unexpected skipped change or mutation of original design: %+v", d)
	}
	link, err := fixed.Encode()
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := Decode(link)
	if err != nil {
		t.Fatal(err)
	}
	if len(decoded.RequestTypes) != 2 || decoded.RequestTypes[0].Routes[0].To != "cache" || decoded.RequestTypes[1].Weight != 20 ||
		decoded.RequestTypes[1].QueueableShare != 0.75 || decoded.RequestTypes[1].QueueRoutes[0].To != "cache" {
		t.Fatalf("request mix lost during link round trip: %+v", decoded.RequestTypes)
	}
}

func TestEdgeLatencyAndTargetsSurviveConnectorEdits(t *testing.T) {
	d, err := Decode(monolith)
	if err != nil {
		t.Fatal(err)
	}
	d.latencies = []edgeLatency{{From: "app", To: "db", Ms: 80}}
	d.slo = json.RawMessage(`{"p99Ms":300}`)
	d.Nodes[2].Params.HotShare = 0.4
	if g := d.Graph(); g.Edges[1].LatencyMs != 80 {
		t.Fatalf("graph edges %+v", g.Edges)
	}
	fixed, skipped := d.Apply([]ai.Change{
		{Op: "insert_between", Kind: "cache", From: "app", To: "db"},
		{Op: "set_param", NodeID: "db", Field: "readReplicas", Value: 2},
		{Op: "set_param", NodeID: "db", Field: "breakerThreshold", Value: 0.3},
		{Op: "set_param", NodeID: "app", Field: "maxConcurrent", Value: 199.6},
		{Op: "set_param", NodeID: "app", Field: "maxConcurrent", Value: 2e6}, // over the maximum
		{Op: "set_param", NodeID: "db", Field: "shards", Value: 3.6},
		{Op: "set_param", NodeID: "db", Field: "shards", Value: 5000}, // over the maximum
	})
	if skipped != 2 {
		t.Fatalf("skipped %d", skipped)
	}
	link, err := fixed.Encode()
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := Decode(link)
	if err != nil {
		t.Fatal(err)
	}
	want := []edgeLatency{{From: "app", To: "cache", Ms: 80}}
	if !slices.Equal(reopened.latencies, want) || string(reopened.slo) != `{"p99Ms":300}` {
		t.Fatalf("latencies %v, slo %s", reopened.latencies, reopened.slo)
	}
	if p := reopened.Nodes[2].Params; p.ReadReplicas != 2 || p.BreakerThreshold != 0.3 || p.Shards != 4 || p.HotShare != 0.4 {
		t.Fatalf("db params %+v", p)
	}
	if p := reopened.Nodes[1].Params; p.MaxConcurrent != 200 {
		t.Fatalf("app params %+v", p)
	}
}

func TestLinksUseTheAddressVisitorsSee(t *testing.T) {
	body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{
		"name": "apply_fixes", "arguments": map[string]any{"link": monolith, "changes": []ai.Change{{Op: "set_param", NodeID: "app", Field: "replicas", Value: 3}}}}})
	for forwarded, want := range map[string]string{"": "https://service.test/system-design#d=", "headroom.test": "https://headroom.test/system-design#d="} {
		req := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewReader(body))
		req.Host = "service.test"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		if forwarded != "" {
			req.Header.Set("X-Forwarded-Host", forwarded)
		}
		res := httptest.NewRecorder()
		Handler().ServeHTTP(res, req)
		if res.Code != http.StatusOK || !strings.Contains(res.Body.String(), want) {
			t.Errorf("forwarded host %q: got %d %.300s", forwarded, res.Code, res.Body.String())
		}
	}
}
